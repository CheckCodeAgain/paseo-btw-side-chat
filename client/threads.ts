import { type PluginClientContext, usePaseo } from "@getpaseo/plugin/client";
import { useEffect, useState, useSyncExternalStore } from "react";
import { LATEST_THREAD, NEW_THREAD, SOURCE_LABEL } from "../shared/btw";

type Paseo = PluginClientContext["paseo"];
type Agent = Awaited<ReturnType<Paseo["agents"]["list"]>>["entries"][number]["agent"];

export type Thread = { id: string; title: string; running: boolean; createdAt: string; lastAskedAt: string };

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
const listeners = new Set<() => void>();

export function select(agentId: string, selection: Selection): void {
  selections.set(agentId, selection);
  for (const listener of listeners) listener();
}

/** 选中的会话已在别处关闭时清除选择，回到最近问过的会话。 */
function dropSelection(agentId: string, threadId: string): void {
  if (selectionOf(agentId).thread === threadId) select(agentId, NO_SELECTION);
}

function selectionOf(agentId: string | null): Selection {
  return (agentId && selections.get(agentId)) || NO_SELECTION;
}

export function useSelection(agentId: string | null): Selection {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => selectionOf(agentId),
  );
}

type Ask = (input: { agentId: string; thread: string; question: string }) => Promise<{
  threadId: string;
}>;

/** 提交问题并选中对应会话。提交期间用户切换了会话，则保留用户的选择。 */
export async function submitQuestion(
  ask: Ask,
  { agentId, thread, question }: { agentId: string; thread: string; question: string },
): Promise<void> {
  const selected = thread === LATEST_THREAD ? selectionOf(agentId).thread : thread;
  const submitted: Selection = { thread: selected, pending: question };
  select(agentId, submitted);
  const settle = (threadId: string | undefined) => {
    if (selectionOf(agentId) === submitted) select(agentId, { thread: threadId });
  };
  try {
    settle((await ask({ agentId, thread, question })).threadId);
  } catch (error) {
    settle(selected);
    throw error;
  }
}

/** `/btw` 续聊的目标。草稿已提交但还没建好时用最近会话：服务端依次处理，届时它就是最近的。 */
export function currentThread(agentId: string): string {
  const { thread, pending } = selectionOf(agentId);
  if (!thread || (thread === NEW_THREAD && pending)) return LATEST_THREAD;
  return thread;
}
