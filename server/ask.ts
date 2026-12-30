import type { PluginServerContext } from "@getpaseo/plugin/server";
import type { RpcInput } from "@getpaseo/plugin";
import { type askBtw, LATEST_THREAD, NEW_THREAD, SOURCE_LABEL } from "../shared/btw";
import { type AgentHandle, contextSince, fullContext } from "./context";
import { readOnlyConfig } from "./restrictions";

type Paseo = PluginServerContext["paseo"];

const TITLE_MAX_CHARS = 40;

const SYSTEM_PROMPT = [
  "You are a side chat (/btw) next to a main chat between the user and another agent. The attached chat history comes from that main chat; treat it as background. Later messages may attach updates with its new activity.",
  "The main chat continues on its own and you are not the one running it: do not continue its tasks and do not promise to change anything.",
  "You are read-only. You may look at files in the workspace to check a fact, but you cannot edit files or run commands that change anything.",
  "Answer directly and briefly. If the information is neither in the history nor in the files, say so.",
  "Reply in the language of the user's question.",
].join("\n");

type AgentSnapshot = NonNullable<Awaited<ReturnType<AgentHandle["refresh"]>>>["agent"];

/**
 * 每个主会话的提问依次处理：连续提问时，后一条要能看到前一条新开的会话，
 * 也避免并发读到同一位置而重复补发主会话内容。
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

export function ask(
  { agentId, thread, question }: RpcInput<typeof askBtw>,
  paseo: Paseo,
): Promise<{ threadId: string }> {
  return inOrder(agentId, async () => {
    const source = paseo.agents.ref(agentId);
    const main = await refreshMain(source);
    const threadId = thread === LATEST_THREAD ? await latestThread(paseo, agentId) : thread;
    if (!threadId || threadId === NEW_THREAD) {
      return { threadId: await startThread(paseo, source, question) };
    }

    const handle = paseo.agents.ref(replacements.get(threadId) ?? threadId);
    const snapshot = (await handle.refresh())?.agent;
    if (!snapshot || !isThreadOf(snapshot, agentId)) throw new Error("Side chat not found");
    // 会话可能已在其他客户端关闭；主会话换了 provider 后，新内容也不应再发给原来的提供方。
    if (snapshot.archivedAt || snapshot.provider !== main.provider) {
      const replacement = await startThread(paseo, source, question);
      replacements.set(threadId, replacement);
      return { threadId: replacement };
    }
    await continueThread(handle, source, question);
    return { threadId: handle.id };
  });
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

async function latestThread(paseo: Paseo, sourceId: string): Promise<string | undefined> {
  const askedAt = (agent: AgentSnapshot) => agent.lastUserMessageAt ?? agent.createdAt;
  const threads = await listThreads(paseo, sourceId);
  return threads.sort((a, b) => askedAt(b).localeCompare(askedAt(a)))[0]?.id;
}

async function startThread(paseo: Paseo, source: AgentHandle, question: string): Promise<string> {
  const { provider, workspaceId, cwd } = source;
  if (!provider || !workspaceId || !cwd) throw new Error("This chat does not belong to a workspace");
  const model = source.runtimeInfo?.model ?? source.model;
  const thinkingOptionId = source.effectiveThinkingOptionId ?? source.thinkingOptionId ?? undefined;
  const [context, config] = await Promise.all([
    fullContext(source),
    readOnlyConfig(paseo, { provider, model, cwd }),
  ]);
  // 读取历史期间主会话可能换了 provider，不能把新内容发给原来的提供方。
  await refreshMain(source, provider);
  const thread = await paseo.workspaces.ref(workspaceId).agents.create({
    config: { ...config, thinkingOptionId, systemPrompt: SYSTEM_PROMPT },
    title: titleFrom(question),
    background: true,
    labels: { [SOURCE_LABEL]: source.id },
    metadata: context.metadata,
    prompt: asPlainText(question),
    attachments: context.attachments,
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
  thread: AgentHandle,
  source: AgentHandle,
  question: string,
): Promise<void> {
  const context = await contextSince(source, thread.metadata);
  // 读取历史期间两边都可能变化；向已归档的 agent 发消息会把它重新激活。
  const [, current] = await Promise.all([
    refreshMain(source, thread.provider ?? undefined),
    thread.refresh(),
  ]);
  if (!current || current.agent.archivedAt) throw new Error("This side chat was closed");
  await thread.send(asPlainText(question), {
    attachments: context.attachments,
    activeTurnBehavior: "queue",
  });
  // 问题已经送达，位置没存上只会让下次多补发一些内容，不能报错让用户重复提问。
  await thread.setMetadata(context.metadata).catch((error: unknown) => {
    console.error("[btw] could not save the main chat position:", error);
  });
}

/** 以 / 开头的问题会被 provider 当成命令，例如 Claude 的 /rewind 能回退文件；零宽空格使其只是文本。 */
function asPlainText(question: string): string {
  return question.startsWith("/") ? `\u200b${question}` : question;
}

function titleFrom(question: string): string {
  const line = question.replace(/\s+/g, " ");
  return line.length > TITLE_MAX_CHARS ? `${line.slice(0, TITLE_MAX_CHARS)}…` : line;
}

/** 主会话归档后旁问会话不再有入口，一并归档。 */
export async function archiveThreads(paseo: Paseo, sourceId: string): Promise<void> {
  const threads = await listThreads(paseo, sourceId);
  await Promise.all(threads.map(({ id }) => paseo.agents.ref(id).archive()));
}
