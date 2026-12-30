import { type PluginClientContext, usePaseo } from "@getpaseo/plugin/client";
import { useEffect, useState, useSyncExternalStore } from "react";
import {
  type Attachment,
  LATEST_THREAD,
  type ModelChoice,
  NEW_THREAD,
  PINNED_KEY,
  SOURCE_LABEL,
} from "../shared/btw";
import { draftKey, moveDraft } from "./drafts";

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

function selectionOf(agentId: string | null): Selection {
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

/** 每个主会话最近一次提交，完成后得到它所在的旁问会话。 */
const submissions = new Map<string, Promise<string>>();

/** 提交问题并选中对应会话。提交期间用户切换了会话，则保留用户的选择。 */
export async function submitQuestion(
  ask: Ask,
  { agentId, thread, question, attachments }: Question,
): Promise<void> {
  const before = selectionOf(agentId);
  let selected = thread === LATEST_THREAD ? before.thread : thread;
  const submitted: Selection = { thread: selected, pending: question };
  // 前一条还没发完时，“继续”指的就是它所在的会话；它失败则这一条也不发，不能落到更早的会话里。
  const previous = thread === LATEST_THREAD && before.pending ? submissions.get(agentId) : undefined;
  const model = modelChoices.get(agentId);
  const submission = (async () => {
    if (previous) selected = await previous;
    const target = previous && selected ? selected : thread;
    await modelSwitches.get(target);
    return (await ask({ agentId, thread: target, question, attachments, model })).threadId;
  })();
  submissions.set(agentId, submission);
  select(agentId, submitted);
  const settle = (threadId: string | undefined) => {
    if (submissions.get(agentId) === submission) submissions.delete(agentId);
    if (selectionOf(agentId) !== submitted) return;
    // 提交期间又输入的内容跟到新建的会话里。
    const { thread: from } = submitted;
    if (from && threadId && from !== threadId) {
      moveDraft(draftKey(agentId, from), draftKey(agentId, threadId));
    }
    select(agentId, { thread: threadId });
  };
  try {
    settle(await submission);
  } catch (error) {
    settle(selected);
    throw error;
  }
}

/** `/btw` 续聊的目标；草稿正在提交时由 submitQuestion 接到它建好的会话。 */
export function currentThread(agentId: string): string {
  const { thread, pending } = selectionOf(agentId);
  if (!thread || (thread === NEW_THREAD && pending)) return LATEST_THREAD;
  return thread;
}
