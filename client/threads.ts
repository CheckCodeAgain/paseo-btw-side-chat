import { type PluginClientContext, usePaseo } from "@getpaseo/plugin/client";
import { useEffect, useState, useSyncExternalStore } from "react";
import {
  type Attachment,
  type ModelChoice,
  NEW_THREAD,
  PINNED_KEY,
  SOURCE_LABEL,
} from "../shared/btw";
import { draftKey, mergeDraft } from "./drafts";

type Paseo = PluginClientContext["paseo"];
type Agent = Awaited<ReturnType<Paseo["agents"]["list"]>>["entries"][number]["agent"];

export type Thread = {
  id: string;
  title: string;
  running: boolean;
  createdAt: string;
  lastAskedAt: string;
  provider: string;
  model: string | null;
  thinkingOptionId: string | null;
};

function threadFilter(agentId: string) {
  return { labels: { [SOURCE_LABEL]: agentId }, includeBackground: true };
}

/** 与服务端一致：标签可被修改，因此只认后台 agent。 */
function isThread(agent: Agent, agentId: string): boolean {
  return (
    agent.id !== agentId &&
    agent.background === true &&
    !agent.archivedAt &&
    agent.labels[SOURCE_LABEL] === agentId
  );
}

function toThread(agent: Agent): Thread {
  return {
    id: agent.id,
    title: agent.title ?? "",
    running: agent.status === "running" || agent.status === "initializing",
    createdAt: agent.createdAt,
    lastAskedAt: agent.lastUserMessageAt ?? agent.createdAt,
    provider: agent.provider,
    model: agent.model ?? agent.runtimeInfo?.model ?? null,
    thinkingOptionId: agent.effectiveThinkingOptionId ?? agent.thinkingOptionId ?? null,
  };
}

export type ThreadList = {
  /** 按创建时间排列；null 表示尚未加载。 */
  threads: Thread[] | null;
  failed: boolean;
  reload(): void;
};

/** 订阅主会话的旁问会话。 */
export function useThreads(agentId: string | null): ThreadList {
  const paseo = usePaseo();
  const [loaded, setLoaded] = useState<{ agentId: string; threads: Thread[] } | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!agentId) return;
    let released = false;
    let release = () => {};
    const show = (agents: readonly Agent[]) => {
      const threads = agents.filter((agent) => isThread(agent, agentId)).map(toThread);
      setLoaded({ agentId, threads });
      // 断线期间会话可能已在别处关闭。快照也可能只是早于刚新建的会话，所以先核实再清除选择。
      const { thread } = selectionOf(agentId);
      if (!thread || thread === NEW_THREAD || threads.some(({ id }) => id === thread)) return;
      paseo.agents
        .ref(thread)
        .refresh()
        .then((found) => {
          if (!found || found.agent.archivedAt) dropSelection(agentId, thread);
        })
        .catch(() => {});
    };
    const fail = (error: unknown) => {
      console.error("[btw] could not load side chats", error);
      if (!released) setFailed(true);
    };

    setFailed(false);
    paseo.agents
      .list({ filter: threadFilter(agentId), subscribe: {} })
      .then(({ entries, subscription }) => {
        if (released) return void subscription?.release();
        show(entries.map(({ agent }) => agent));
        if (!subscription) return;
        release = () => void subscription.release();
        subscription.subscribe({
          snapshot: (snapshot) => show(snapshot.entries.map(({ agent }) => agent)),
          update(message) {
            if (message.type !== "agent_update") return;
            const { payload } = message;
            const id = payload.kind === "remove" ? payload.agentId : payload.agent.id;
            const next =
              payload.kind === "upsert" && isThread(payload.agent, agentId)
                ? [toThread(payload.agent)]
                : [];
            setLoaded((current) => {
              const threads = current?.agentId === agentId ? current.threads : [];
              return { agentId, threads: [...threads.filter((thread) => thread.id !== id), ...next] };
            });
            if (next.length === 0) dropSelection(agentId, id);
          },
          error: fail,
        });
      })
      .catch(fail);
    return () => {
      released = true;
      release();
    };
  }, [paseo, agentId, attempt]);

  const threads =
    loaded?.agentId === agentId
      ? [...loaded.threads].sort((a, b) => a.createdAt.localeCompare(b.createdAt))
      : null;
  return { threads, failed, reload: () => setAttempt((value) => value + 1) };
}

export function latestThreadId(threads: readonly Thread[]): string | undefined {
  return [...threads].sort((a, b) => b.lastAskedAt.localeCompare(a.lastAskedAt))[0]?.id;
}

/** 每个主会话当前选中的旁问。斜杠命令和面板不在同一棵组件树里，所以放在模块级。 */
export type Selection = {
  /** 会话 ID，NEW_THREAD 为新旁问草稿，未设置时使用最近问过的会话。 */
  thread?: string;
  /** 正在提交的问题。 */
  pending?: string;
  /** 提交期间输入框使用的草稿。 */
  draft?: string;
};

const NO_SELECTION: Selection = {};
const selections = new Map<string, Selection>();
/** 新开旁问时使用的模型，按主会话记住；没有则跟随主会话。 */
const modelChoices = new Map<string, ModelChoice>();
const listeners = new Set<() => void>();

function notify(): void {
  for (const listener of listeners) listener();
}

function listen(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function select(agentId: string, selection: Selection): void {
  selections.set(agentId, selection);
  notify();
}

export function chooseModel(agentId: string, choice: ModelChoice | undefined): void {
  if (choice) modelChoices.set(agentId, choice);
  else modelChoices.delete(agentId);
  notify();
}

export function useModelChoice(agentId: string): ModelChoice | undefined {
  return useSyncExternalStore(listen, () => modelChoices.get(agentId));
}

/** 选中的会话已在别处关闭时清除选择，回到最近问过的会话。 */
function dropSelection(agentId: string, threadId: string): void {
  if (selectionOf(agentId).thread === threadId) select(agentId, NO_SELECTION);
}

export function selectionOf(agentId: string | null): Selection {
  return (agentId && selections.get(agentId)) || NO_SELECTION;
}

export function useSelection(agentId: string | null): Selection {
  return useSyncExternalStore(listen, () => selectionOf(agentId));
}

/** 每个旁问正在进行的模型切换；期间提交的问题要等它完成。 */
const modelSwitches = new Map<string, Promise<unknown>>();

/** 在同一 provider 内换模型，保留对话。返回 provider 关于何时生效的提示。 */
export async function switchModel(
  paseo: Paseo,
  threadId: string,
  { provider, model, thinkingOptionId }: ModelChoice,
): Promise<string | undefined> {
  const handle = paseo.agents.ref(threadId);
  const switching = (async () => {
    // 先固定再切换：无论后一步是否成功，之后的问题都只会发给面板上显示的这家 provider。
    await handle.setMetadata({ [PINNED_KEY]: true });
    // 没有思考档位的模型不传该字段：Antigravity 不接受清空。
    return handle.applyConfig({ model, thinkingOptionId }, { expectedProvider: provider });
  })();
  modelSwitches.set(threadId, switching);
  try {
    return (await switching).notice?.message;
  } finally {
    if (modelSwitches.get(threadId) === switching) modelSwitches.delete(threadId);
  }
}

type Question = {
  agentId: string;
  thread: string;
  question: string;
  attachments?: Attachment[];
};
type Ask = (input: Question & { model?: ModelChoice }) => Promise<{ threadId: string }>;

let submissionCount = 0;
/** 各主会话正在新建的旁问数量。 */
const creating = new Map<string, number>();

/**
 * 是否正在新建旁问。这几秒内面板不能发送、换模型或再开新旁问：
 * 失败时内容要放回新旁问，不能碰上另一份打算发给别家模型的草稿。
 */
export function useCreating(agentId: string): boolean {
  return useSyncExternalStore(listen, () => isCreating(agentId));
}

export function isCreating(agentId: string): boolean {
  return (creating.get(agentId) ?? 0) > 0;
}

function countCreating(agentId: string, change: 1 | -1): void {
  creating.set(agentId, (creating.get(agentId) ?? 0) + change);
  notify();
}

/** 提交问题并选中对应会话。提交期间用户切换了会话，则保留用户的选择。 */
export async function submitQuestion(
  ask: Ask,
  { agentId, thread, question, attachments }: Question,
): Promise<void> {
  const isNew = thread === NEW_THREAD;
  // 新会话建好之前输入的内容属于它。单独存放，才不会与新旁问里别的未发送内容混在一起。
  const draft = draftKey(agentId, isNew ? `pending-${++submissionCount}` : thread);
  const submitted: Selection = { thread, pending: question, draft };
  const model = modelChoices.get(agentId);
  select(agentId, submitted);
  if (isNew) countCreating(agentId, 1);
  const settle = (threadId: string) => {
    if (selectionOf(agentId) === submitted) select(agentId, { thread: threadId });
  };
  try {
    await modelSwitches.get(thread);
    const { threadId } = await ask({ agentId, thread, question, attachments, model });
    // 先开始合并再切换显示，之后不会再有内容写进这份草稿；合并完成后才解除 creating 限制。
    const merged = threadId === thread ? undefined : mergeDraft(draft, draftKey(agentId, threadId));
    settle(threadId);
    await merged;
  } catch (error) {
    const merged = isNew ? mergeDraft(draft, draftKey(agentId, NEW_THREAD)) : undefined;
    settle(thread);
    await merged;
    throw error;
  } finally {
    if (isNew) countCreating(agentId, -1);
  }
}
