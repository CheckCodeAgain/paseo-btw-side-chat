import { randomUUID } from "node:crypto";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import type { RpcInput } from "@getpaseo/plugin";
import {
  type Attachment,
  type askBtw,
  type ModelChoice,
  NEW_THREAD,
  PINNED_KEY,
  SOURCE_LABEL,
} from "../shared/btw";
import {
  deleteUploads,
  discardFiles,
  type PromptFiles,
  preparePromptFiles,
  uploadDirFor,
} from "./attachments";
import { type AgentHandle, contextSince, fullContext } from "./context";
import { ownUploadDir, readOnlyCheck, readOnlyConfig, SOURCE_KEY, UPLOADS_KEY } from "./restrictions";

type Paseo = PluginServerContext["paseo"];

const TITLE_MAX_CHARS = 40;

const SYSTEM_PROMPT = [
  "You are a side chat (/btw) next to a main chat between the user and another agent. The attached chat history comes from that main chat; treat it as background. Later messages may attach updates with its new activity.",
  "The main chat continues on its own and you are not the one running it: do not continue its tasks and do not promise to change anything.",
  "You are read-only. You may look at files in the workspace and at attached files to check a fact, but not at files elsewhere, and you cannot edit files or run commands that change anything.",
  "Answer directly and briefly. If the information is neither in the history nor in the files, say so.",
  "Reply in the language of the user's question.",
].join("\n");

type AgentSnapshot = NonNullable<Awaited<ReturnType<AgentHandle["refresh"]>>>["agent"];

/**
 * 每个主会话的提问依次处理：避免并发读到同一位置而重复补发主会话内容，
 * 也让仍指向旧会话的后一条提问能看到前一条建好的替代会话。
 */
const queues = new Map<string, Promise<unknown>>();

function inOrder<Result>(agentId: string, task: () => Promise<Result>): Promise<Result> {
  const result = (queues.get(agentId) ?? Promise.resolve()).then(task, task);
  queues.set(agentId, result);
  const forget = () => {
    if (queues.get(agentId) === result) queues.delete(agentId);
  };
  result.then(forget, forget);
  return result;
}

/** 不能续用的会话 → 替代它的新会话，让仍指向旧会话的后续提问接到同一个新会话。 */
const replacements = new Map<string, string>();

/** 创建时的 provider；会话在别处换了 provider 后不能续用。 */
const PROVIDER_KEY = "btw.provider";

/** model 为空表示使用该 provider 的默认模型。 */
type Choice = Omit<ModelChoice, "model"> & { model: string | null };

type Question = { text: string; attachments: readonly Attachment[] };
type Context = { paseo: Paseo; dataDir: string };

export function ask(
  { agentId, thread, question, model, attachments = [] }: RpcInput<typeof askBtw>,
  context: Context,
): Promise<{ threadId: string }> {
  const { paseo } = context;
  return inOrder(agentId, async () => {
    const source = paseo.agents.ref(agentId);
    const main = await refreshMain(source);
    const asked: Question = { text: asPlainText(question), attachments };
    if (thread === NEW_THREAD) {
      return { threadId: await startThread(context, source, asked, model) };
    }

    const requested = await findThread(paseo, thread, agentId);
    if (!requested) throw new Error("Side chat not found");
    // 用户可能回到旧会话重新选定了模型，所以先看它本身能否续用，再看替代它的会话。
    const replacedBy = replacements.get(thread);
    const substitute = replacedBy && (await findThread(paseo, replacedBy, agentId));
    for (const found of [requested, substitute]) {
      if (!found) continue;
      const isReadOnly = await readOnlyCheck(paseo, found.provider, found.cwd);
      const fits = (agent: AgentSnapshot, latestMain: AgentSnapshot) =>
        isReusable(agent, latestMain) &&
        isReadOnly(agent) &&
        (agent.id === requested.id || replaces(agent, requested, latestMain));
      if (!fits(found, main)) continue;
      await continueThread(context, paseo.agents.ref(found.id), source, asked, fits);
      return { threadId: found.id };
    }
    const replacement = await startThread(
      context,
      source,
      asked,
      isPinned(requested) ? currentModel(requested) : undefined,
    );
    replacements.set(thread, replacement);
    return { threadId: replacement };
  });
}

async function findThread(
  paseo: Paseo,
  id: string,
  sourceId: string,
): Promise<AgentSnapshot | undefined> {
  const thread = (await paseo.agents.ref(id).refresh())?.agent;
  return thread && isThreadOf(thread, sourceId) ? thread : undefined;
}

function isPinned({ metadata }: AgentSnapshot): boolean {
  return metadata?.[PINNED_KEY] === true;
}

/** 替代会话是否仍符合用户对原会话的选择：选定过模型的用同样的模型，否则跟随主会话。 */
function replaces(substitute: AgentSnapshot, original: AgentSnapshot, main: AgentSnapshot): boolean {
  if (!isPinned(original)) return substitute.provider === main.provider;
  const wanted = currentModel(original);
  const actual = currentModel(substitute);
  return (
    actual.provider === wanted.provider &&
    (wanted.model === null || actual.model === wanted.model) &&
    (!wanted.thinkingOptionId || actual.thinkingOptionId === wanted.thinkingOptionId)
  );
}

/**
 * 会话可能已在其他客户端关闭，或在别处换了 provider；
 * 跟随主会话的旁问，在主会话换了 provider 后也不应再把新内容发给原来的提供方。
 */
function isReusable(thread: AgentSnapshot, main: AgentSnapshot): boolean {
  // v0.1.0 创建的会话没有记录 provider。
  const created = thread.metadata?.[PROVIDER_KEY] ?? thread.provider;
  return (
    !thread.archivedAt &&
    thread.provider === created &&
    (isPinned(thread) || thread.provider === main.provider)
  );
}

async function refreshMain(source: AgentHandle, provider?: string): Promise<AgentSnapshot> {
  const main = (await source.refresh())?.agent;
  if (!main || main.archivedAt) throw new Error("This chat is no longer available");
  if (provider && main.provider !== provider) {
    throw new Error("The main chat switched provider. Ask again");
  }
  return main;
}

/** 标签可由用户修改，再核对后台属性，避免把普通 agent 当成旁问来发消息或归档。 */
function isThreadOf(agent: AgentSnapshot, sourceId: string): boolean {
  return (
    agent.id !== sourceId && agent.background === true && agent.labels[SOURCE_LABEL] === sourceId
  );
}

async function listThreads(paseo: Paseo, sourceId: string): Promise<AgentSnapshot[]> {
  const threads: AgentSnapshot[] = [];
  let cursor: string | null | undefined;
  do {
    const page = await paseo.agents.list({
      filter: { labels: { [SOURCE_LABEL]: sourceId }, includeBackground: true },
      page: { limit: 200, ...(cursor ? { cursor } : {}) },
    });
    threads.push(
      ...page.entries.map(({ agent }) => agent).filter((agent) => isThreadOf(agent, sourceId)),
    );
    cursor = page.pageInfo.hasMore ? page.pageInfo.nextCursor : null;
  } while (cursor);
  return threads;
}

function currentModel(agent: AgentSnapshot): Choice {
  const model = agent.runtimeInfo?.model ?? agent.model ?? null;
  const thinkingOptionId = agent.effectiveThinkingOptionId ?? agent.thinkingOptionId ?? undefined;
  return { provider: agent.provider, model, thinkingOptionId };
}

/** choice 省略时跟随主会话的模型。 */
async function startThread(
  { paseo, dataDir }: Context,
  source: AgentHandle,
  question: Question,
  choice?: Choice,
): Promise<string> {
  const { provider: mainProvider, workspaceId, cwd } = source;
  if (!mainProvider || !workspaceId || !cwd) {
    throw new Error("This chat does not belong to a workspace");
  }
  const provider = choice?.provider ?? mainProvider;
  const model = choice ? choice.model : (source.runtimeInfo?.model ?? source.model);
  const thinkingOptionId = choice
    ? choice.thinkingOptionId
    : (source.effectiveThinkingOptionId ?? source.thinkingOptionId ?? undefined);
  const threadKey = randomUUID();
  const uploadDir = uploadDirFor(dataDir, source.id, threadKey);
  const [context, { base, config }] = await Promise.all([
    fullContext(source),
    readOnlyConfig(paseo, { provider, model, cwd, uploadDir }),
  ]);
  const files = await preparePromptFiles(question.attachments, uploadDir);
  let outcomeUnknown = false;
  const create = async () => {
    // 读取历史或重试期间主会话可能归档或换了 provider；跟随它的旁问不能把新内容发给原来的提供方。
    await refreshMain(source, choice ? undefined : mainProvider);
    return paseo.workspaces.ref(workspaceId).agents.create({
      config: { ...config, thinkingOptionId, systemPrompt: SYSTEM_PROMPT },
      title: titleFrom(question.text),
      background: true,
      labels: { [SOURCE_LABEL]: source.id },
      metadata: {
        ...context.metadata,
        [SOURCE_KEY]: source.id,
        [UPLOADS_KEY]: threadKey,
        [PROVIDER_KEY]: provider,
        ...(choice ? { [PINNED_KEY]: true } : {}),
      },
      prompt: question.text,
      images: files.images,
      attachments: [...context.attachments, ...files.attachments],
      onEvent: (event) => {
        outcomeUnknown = event.outcomeUnknown === true;
      },
    });
  };
  const thread = await create()
    .catch((error: unknown) => {
      // Antigravity 启动时偶尔不返回模型列表。守护进程在登记会话之前就失败了，问题没有发出，可以重试一次。
      const missingModels = String(error).includes("does not expose model configuration");
      if (base !== "antigravity" || !missingModels || outcomeUnknown) throw error;
      return create();
    })
    .catch((error: unknown) => {
      if (outcomeUnknown) throw error;
      return discardUnsent(files, error);
    });
  // 创建期间主会话可能已归档，那时归档联动还看不到这个旁问。
  // 问题已经提交，核对本身失败时不能报错，否则用户会重复提问。
  const main = await source.refresh().catch(() => undefined);
  if (main === null || main?.agent.archivedAt) {
    await thread.archive();
    throw new Error("This chat is no longer available");
  }
  return thread.id;
}

async function continueThread(
  { dataDir }: Context,
  thread: AgentHandle,
  source: AgentHandle,
  question: Question,
  fits: (thread: AgentSnapshot, main: AgentSnapshot) => boolean,
): Promise<void> {
  await thread.refresh();
  const context = await contextSince(source, thread.metadata);
  const files = await preparePromptFiles(
    question.attachments,
    ownUploadDir(thread.metadata, dataDir),
  );
  try {
    // 读取历史期间两边都可能变化；向已归档的 agent 发消息会把它重新激活。取得最新状态后立即核对并发送。
    const [main, current] = await Promise.all([refreshMain(source), thread.refresh()]);
    if (!current || !fits(current.agent, main)) {
      throw new Error("This side chat just changed. Ask again");
    }
    await thread.send(question.text, {
      images: files.images,
      attachments: [...context.attachments, ...files.attachments],
      activeTurnBehavior: "queue",
    });
  } catch (error) {
    await discardUnsent(files, error);
  }
  // 问题已经送达，位置没存上只会让下次多补发一些内容，不能报错让用户重复提问。
  await thread.setMetadata(context.metadata).catch((error: unknown) => {
    console.error("[btw] could not save the main chat position:", error);
  });
}

/**
 * 问题没有发出时删除为它保存的文件。连接中断或超时不能说明守护进程没有收到，
 * 此时保留文件，等关闭旁问或归档主会话时再删。
 */
async function discardUnsent(files: PromptFiles, error: unknown): Promise<never> {
  const unknown =
    error instanceof Error &&
    (error.name === "DaemonConnectionError" || error.message.startsWith("Daemon client"));
  if (!unknown) await discardFiles(files);
  throw error;
}

/** 以 / 开头的问题会被 provider 当成命令，例如 Claude 的 /rewind 能回退文件；零宽空格使其只是文本。 */
function asPlainText(question: string): string {
  return question.startsWith("/") ? `\u200b${question}` : question;
}

function titleFrom(question: string): string {
  const line = question.replace("\u200b", "").replace(/\s+/g, " ");
  return line.length > TITLE_MAX_CHARS ? `${line.slice(0, TITLE_MAX_CHARS)}…` : line;
}

/**
 * 主会话归档后旁问会话不再有入口，一并归档，并删除它们的附件；单独关闭的旁问只删自己的附件。
 * 与提问排在同一队列，避免正在提交的问题在清理之后又写入文件。
 */
export function onAgentArchived(
  { id, metadata }: { id: string; metadata: Record<string, unknown> },
  { paseo, dataDir }: Context,
): Promise<void> {
  const ownDir = ownUploadDir(metadata, dataDir);
  if (ownDir) return inOrder(String(metadata[SOURCE_KEY]), () => deleteUploads(ownDir));
  return inOrder(id, async () => {
    try {
      const threads = await listThreads(paseo, id);
      await Promise.all(threads.map((thread) => paseo.agents.ref(thread.id).archive()));
    } finally {
      await deleteUploads(uploadDirFor(dataDir, id));
    }
  });
}
