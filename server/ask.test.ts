import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NEW_THREAD, PINNED_KEY, SOURCE_LABEL } from "../shared/btw";
import { ask, onAgentArchived } from "./ask";
import { ownUploadDir } from "./restrictions";

type FakeAgent = {
  id: string;
  provider: string;
  model: string | null;
  workspaceId: string;
  cwd: string;
  background: boolean;
  archivedAt: string | null;
  labels: Record<string, string>;
  metadata: Record<string, unknown>;
  options: Record<string, unknown>;
  currentModeId: string;
  createdAt: string;
  lastUserMessageAt: string | null;
};
type Options = Parameters<typeof ask>[1];
type Item = { type: string; text: string };

/** 被测模块按 ID 记住替代会话，所以 ID 在所有用例间都不能重复。 */
let nextId = 0;

/** 内存里的 Paseo，只实现旁问用到的部分。 */
function fakePaseo() {
  const agents = new Map<string, FakeAgent>();
  const timeline: Item[] = [{ type: "user_message", text: "主会话开头" }];
  const sent: { id: string; text: string; images: unknown[]; attachments: { text?: string }[] }[] = [];
  const created: { config: Record<string, unknown> }[] = [];
  let clock = 0;
  const page = { reset: false, staleCursor: false, gap: false, error: null, hasNewer: false };
  const state = { retirements: [] as unknown[], createErrors: [] as (string | Error)[], onHistory: () => {}, onCreate: () => {}, outcomeUnknown: false, sendError: undefined as Error | undefined };
  const time = () => new Date(Date.UTC(2026, 0, 1) + ++clock * 1000).toISOString();

  const add = (agent: Partial<FakeAgent> & { id: string }) => {
    agents.set(agent.id, {
      provider: "claude",
      model: "sonnet",
      workspaceId: "ws",
      cwd: "/repo",
      background: false,
      archivedAt: null,
      labels: {},
      metadata: {},
      options: {},
      currentModeId: "default",
      createdAt: time(),
      lastUserMessageAt: null,
      ...agent,
    });
  };
  const ref = (id: string) => {
    let seen: FakeAgent | undefined;
    const handle = {
      id,
      refresh: async () => {
        const agent = agents.get(id);
        seen = agent && { ...agent };
        Object.assign(handle, seen);
        return seen ? { agent: seen } : null;
      },
      buildForkContext: async () => {
        state.onHistory();
        const text = timeline.map((item) => item.text).join("\n");
        return { attachment: { type: "text", mimeType: "text/plain", text } };
      },
      timeline: {
        refetch: async ({ direction, cursor }: { direction: string; cursor?: { seq: number } }) => ({
          ...page,
          epoch: "e",
          retirements: state.retirements,
          entries: direction === "after" ? timeline.slice(cursor?.seq).map((item) => ({ item })) : [],
          endCursor: { epoch: "e", seq: timeline.length },
        }),
      },
      send: async (text: string, options: { images: unknown[]; attachments: { text?: string }[] }) => {
        if (state.sendError) throw state.sendError;
        const agent = agents.get(id);
        if (agent) agent.lastUserMessageAt = time();
        sent.push({ id, text, images: options.images, attachments: options.attachments });
      },
      setMetadata: async (patch: Record<string, unknown>) => {
        Object.assign(agents.get(id)?.metadata ?? {}, patch);
      },
      archive: async () => {
        const agent = agents.get(id);
        if (agent) agent.archivedAt = time();
      },
    };
    return handle;
  };
  const paseo = {
    agents: {
      ref,
      list: async ({ filter }: { filter: { labels: Record<string, string> } }) => ({
        entries: [...agents.values()]
          .filter(
            (agent) =>
              !agent.archivedAt &&
              Object.entries(filter.labels).every(([key, value]) => agent.labels[key] === value),
          )
          .map((agent) => ({ agent })),
        pageInfo: { hasMore: false, nextCursor: null },
      }),
    },
    providers: {
      snapshot: async () => ({
        entries: [
          { provider: "antigravity", label: "Antigravity", status: "loading" },
          { provider: "claude", label: "Claude", models: [{ id: "sonnet", isDefault: true }] },
          { provider: "codex", label: "Codex", models: [{ id: "gpt", isDefault: true }] },
          { provider: "work", extends: "codex", label: "Work", models: [{ id: "gpt" }] },
          { provider: "pi", label: "Pi", models: [{ id: "pi" }] },
          { provider: "constructor", label: "Odd", models: [{ id: "odd" }] },
        ],
      }),
      waitForReady: async () => ({
        entries: [
          { provider: "antigravity", label: "Antigravity", models: [{ id: "flash", isDefault: true }] },
        ],
      }),
    },
    workspaces: {
      ref: () => ({
        agents: {
          create: async (options: {
            config: { provider: string; modeId: string; options: Record<string, unknown> };
            labels: Record<string, string>;
            metadata: Record<string, unknown>;
            prompt: string;
            images: unknown[];
            attachments: { text?: string }[];
            onEvent(event: { outcomeUnknown?: boolean }): void;
          }) => {
            state.onCreate();
            const failure = state.createErrors.shift();
            if (failure) options.onEvent({ outcomeUnknown: state.outcomeUnknown });
            if (failure) throw typeof failure === "string" ? new Error(failure) : failure;
            const id = `side-${++nextId}`;
            created.push(options);
            const [provider = "", model = ""] = options.config.provider.split("/");
            add({ id, provider, model, background: true, labels: options.labels, metadata: options.metadata, options: options.config.options, currentModeId: options.config.modeId });
            await ref(id).send(options.prompt, options);
            return ref(id);
          },
        },
      }),
    },
  };
  add({ id: "main" });
  return { paseo: paseo as unknown as Options["paseo"], agents, timeline, sent, created, state, add };
}

let dataDir: string;
let fake: ReturnType<typeof fakePaseo>;
beforeEach(async () => {
  dataDir = await mkdtemp(join(tmpdir(), "btw-"));
  fake = fakePaseo();
});
afterEach(() => rm(dataDir, { recursive: true, force: true }));

const refused = () => new Error("refused");
const connectionLost = () => Object.assign(new Error("LOST"), { name: "DaemonConnectionError" });
const change = (id: string, patch: Partial<FakeAgent>) =>
  Object.assign(fake.agents.get(id) ?? {}, patch);

/** 本用例最近新开的旁问。 */
const latestThread = () =>
  [...fake.agents.values()].findLast(({ background }) => background)?.id ?? NEW_THREAD;

/** 默认续用最近新开的旁问，还没有时新开。 */
const askSide = (input: Partial<Parameters<typeof ask>[0]> = {}) =>
  ask(
    { agentId: "main", thread: latestThread(), question: "问题", ...input },
    { paseo: fake.paseo, dataDir },
  ).then(({ threadId }) => threadId);
const contextOf = (index: number) => fake.sent[index]?.attachments.map(({ text }) => text).join("\n");

describe("会话选择", () => {
  it("NEW_THREAD 总是新开，指定会话则续用它", async () => {
    const ask = () => askSide({ thread: NEW_THREAD });
    const [first, second] = await Promise.all([ask(), ask()]);
    expect(second).not.toBe(first);
    expect(await askSide({ thread: first })).toBe(first);
    expect(fake.created).toHaveLength(2);
  });

  it("会话已关闭时新开，后续仍指向旧会话的提问接到同一个新会话", async () => {
    const old = await askSide();
    await fake.paseo.agents.ref(old).archive();
    const [first, second] = await Promise.all([askSide({ thread: old }), askSide({ thread: old })]);
    expect(first).not.toBe(old);
    expect(second).toBe(first);
    expect(fake.agents.get(old)?.archivedAt).not.toBeNull();
  });

  it("拒绝带有标签的普通 agent 和主会话自身", async () => {
    fake.add({ id: "worker", labels: { [SOURCE_LABEL]: "main" } });
    await expect(askSide({ thread: "worker" })).rejects.toThrow("not found");
    await expect(askSide({ thread: "main" })).rejects.toThrow("not found");
    expect(fake.sent).toHaveLength(0);
  });

  it("主会话已归档时拒绝", async () => {
    await fake.paseo.agents.ref("main").archive();
    await expect(askSide()).rejects.toThrow("no longer available");
  });
});

describe("只读限制", () => {
  it("Claude 只带只读工具，关闭 Hook 和 MCP", async () => {
    await askSide();
    const { config } = fake.created[0] ?? {};
    expect(config).toMatchObject({
      modeId: "default",
      toolPolicy: { unmatched: "deny", preapproved: [] },
      options: { ultracode: false, disallowedTools: ["mcp__*"] },
    });
    const { extraArgs } = (config?.options ?? {}) as { extraArgs: Record<string, string> };
    expect(extraArgs.tools).toBe("Read,Grep,Glob");
    expect(JSON.parse(extraArgs.settings ?? "")).toEqual({ disableAllHooks: true });
  });

  it("Codex 及其派生实例使用只读沙箱", async () => {
    for (const provider of ["codex", "work"]) {
      await askSide({ thread: NEW_THREAD, model: { provider, model: "gpt" } });
      expect(fake.created.at(-1)?.config).toMatchObject({
        provider: `${provider}/gpt`,
        options: { sandbox_mode: "read-only", approval_policy: "never" },
      });
    }
  });

  it("主会话没有指定模型且目录还在加载时，等加载完再用默认模型", async () => {
    Object.assign(fake.agents.get("main") ?? {}, { provider: "antigravity", model: null });
    await askSide({ thread: NEW_THREAD });
    expect(fake.created.at(-1)?.config.provider).toBe("antigravity/flash");
  });

  const noModels = "ACP session does not expose model configuration";
  it.each([
    ["antigravity", noModels, 1],
    ["antigravity", "workspace is gone", 0],
    ["claude", noModels, 0],
  ])("只在 Antigravity 没返回模型列表时重试一次：%s %s", async (provider, message, created) => {
    fake.state.createErrors.push(message);
    const result = askSide({ thread: NEW_THREAD, model: { provider, model: "m" } });
    if (created) await result;
    else await expect(result).rejects.toThrow(message);
    expect(fake.created).toHaveLength(created);
  });

  it.each([
    ["换了 provider", { provider: "codex" }, "switched provider"],
    ["已归档", { archivedAt: "2026-01-01" }, "no longer available"],
  ])("重试前主会话%s，则不再发送", async (_name, change, message) => {
    Object.assign(fake.agents.get("main") ?? {}, { provider: "antigravity", model: "flash" });
    fake.state.createErrors.push(noModels);
    fake.state.onCreate = () => Object.assign(fake.agents.get("main") ?? {}, change);
    await expect(askSide()).rejects.toThrow(message);
    expect(fake.created).toHaveLength(0);
  });

  it.each(["pi", "constructor", "missing"])("拒绝无法保证只读的 provider：%s", async (provider) => {
    await expect(askSide({ model: { provider, model: "x" } })).rejects.toThrow("read-only");
    expect(fake.created).toHaveLength(0);
  });
});

describe("主会话上下文", () => {
  it("首次带完整历史，追问只补发新增内容", async () => {
    await askSide();
    expect(contextOf(0)).toContain("主会话开头");
    fake.timeline.push({ type: "assistant_message", text: "新的决定" });
    await askSide();
    expect(contextOf(1)).toContain("新的决定");
    expect(contextOf(1)).not.toContain("主会话开头");
    await askSide();
    expect(fake.sent[2]?.attachments).toEqual([]);
  });

  it("主会话回退后重发历史并声明替换", async () => {
    await askSide();
    fake.state.retirements = [{ seq: 1, retireFromSeq: 0 }];
    await askSide();
    expect(contextOf(1)).toMatch(/undone[\s\S]*主会话开头/);
  });

  it("新增内容过长时重发历史，不截断丢弃", async () => {
    await askSide();
    fake.timeline.push({ type: "user_message", text: "重要决定" });
    fake.timeline.push({ type: "assistant_message", text: "长".repeat(20_001) });
    await askSide();
    expect(contextOf(1)).toContain("重要决定");
  });

  it("位置保存失败不影响已送达的提问", async () => {
    const thread = await askSide();
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { ref } = fake.paseo.agents;
    fake.paseo.agents.ref = ((id: string) =>
      Object.assign(ref(id), { setMetadata: () => Promise.reject(new Error("offline")) })) as typeof ref;
    await expect(askSide()).resolves.toBe(thread);
  });
});

describe("模型", () => {
  it("默认跟随主会话；主会话换 provider 后新开会话", async () => {
    const first = await askSide();
    expect(fake.created[0]?.config.provider).toBe("claude/sonnet");
    Object.assign(fake.agents.get("main") ?? {}, { provider: "codex", model: "gpt" });
    expect(await askSide({ thread: first })).not.toBe(first);
    expect(fake.created[1]?.config.provider).toBe("codex/gpt");
  });

  it("用户选定模型的会话不受主会话换 provider 影响", async () => {
    const model = { provider: "codex", model: "gpt", thinkingOptionId: "low" };
    const thread = await askSide({ model });
    expect(fake.created[0]?.config).toMatchObject({ provider: "codex/gpt", thinkingOptionId: "low" });
    expect(await askSide({ thread })).toBe(thread);
  });

  it("在面板里换过模型的会话同样不跟随主会话", async () => {
    const thread = await askSide();
    await fake.paseo.agents.ref(thread).setMetadata({ [PINNED_KEY]: true });
    Object.assign(fake.agents.get("main") ?? {}, { provider: "codex", model: "gpt" });
    expect(await askSide({ thread })).toBe(thread);
  });

  it("会话在别处换了 provider 时按新 provider 的只读配置重建，不支持则拒绝", async () => {
    const thread = await askSide({ model: { provider: "claude", model: "sonnet" } });
    Object.assign(fake.agents.get(thread) ?? {}, { provider: "codex", model: "gpt" });
    expect(await askSide({ thread })).not.toBe(thread);
    expect(fake.created.at(-1)?.config).toMatchObject({ options: { sandbox_mode: "read-only" } });

    const other = await askSide({ thread: NEW_THREAD, model: { provider: "claude", model: "sonnet" } });
    Object.assign(fake.agents.get(other) ?? {}, { provider: "pi", model: "pi" });
    const before = fake.sent.length;
    await expect(askSide({ thread: other })).rejects.toThrow("read-only");
    expect(fake.sent).toHaveLength(before);
  });

  it("已有替代会话后，用户重新选定旧会话的模型，仍发给旧会话", async () => {
    const old = await askSide();
    change("main", { provider: "codex", model: "gpt" });
    const replacement = await askSide({ thread: old });
    expect(replacement).not.toBe(old);
    await fake.paseo.agents.ref(old).setMetadata({ [PINNED_KEY]: true });
    expect(await askSide({ thread: old })).toBe(old);
  });

  it("替代会话的模型与用户重新选定的不同时，不用它", async () => {
    const old = await askSide({ model: { provider: "codex", model: "gpt" } });
    change(old, { currentModeId: "full-access" });
    const substitute = await askSide({ thread: old });
    expect(await askSide({ thread: old })).toBe(substitute);
    change(old, { model: "gpt-large" });
    expect(await askSide({ thread: old })).not.toBe(substitute);
    expect(fake.created.at(-1)?.config.provider).toBe("codex/gpt-large");
  });

  it("读取历史期间替代会话换了模型，不发送", async () => {
    const old = await askSide({ model: { provider: "codex", model: "gpt" } });
    change(old, { currentModeId: "full-access" });
    const substitute = await askSide({ thread: old });
    const before = fake.sent.length;
    fake.state.retirements = [{ seq: 1, retireFromSeq: 0 }];
    fake.state.onHistory = () => change(substitute, { model: "gpt-large" });
    await expect(askSide({ thread: old })).rejects.toThrow("just changed");
    expect(fake.sent).toHaveLength(before);
  });

  it("用户给 provider 设的默认选项合并进来后，仍能续用", async () => {
    const thread = await askSide();
    const { options = {} } = fake.agents.get(thread) ?? {};
    const extraArgs = { ...(options.extraArgs as object), verbose: null };
    change(thread, { options: { ...options, extraArgs, disallowedTools: ["mcp__*", "Task"] } });
    expect(await askSide({ thread })).toBe(thread);
    change(thread, { options: { ...options, extraArgs: { ...extraArgs, tools: "default" } } });
    expect(await askSide({ thread })).not.toBe(thread);
  });

  it("读取历史期间旁问失去只读配置，不发送", async () => {
    const thread = await askSide({ model: { provider: "codex", model: "gpt" } });
    const before = fake.sent.length;
    fake.state.retirements = [{ seq: 1, retireFromSeq: 0 }];
    fake.state.onHistory = () => change(thread, { options: {}, currentModeId: "full-access" });
    await expect(askSide({ thread })).rejects.toThrow("just changed");
    expect(fake.sent).toHaveLength(before);
  });

  it.each([
    ["换走再换回来，沙箱配置已丢失", { options: {} }],
    ["改成了可写的模式", { currentModeId: "full-access" }],
  ])("只读配置不在了就不续用：%s", async (_name, patch) => {
    const thread = await askSide({ model: { provider: "codex", model: "gpt" } });
    change(thread, patch);
    expect(await askSide({ thread })).not.toBe(thread);
    expect(fake.created).toHaveLength(2);
    expect(fake.created[1]?.config).toMatchObject({
      modeId: "auto",
      options: { sandbox_mode: "read-only" },
    });
  });

  it("v0.1.0 的会话选定过模型后，也不能换到不支持的 provider", async () => {
    fake.add({
      id: "old-version",
      provider: "pi",
      background: true,
      labels: { [SOURCE_LABEL]: "main" },
      metadata: { [PINNED_KEY]: true },
    });
    await expect(askSide({ thread: "old-version" })).rejects.toThrow("read-only");
    expect(fake.sent).toHaveLength(0);
  });

  it("重建选定过模型的会话时，没有模型名也留在它的 provider", async () => {
    const thread = await askSide({ model: { provider: "claude", model: "sonnet" } });
    change(thread, { provider: "codex", model: null, options: {} });
    await askSide({ thread });
    expect(fake.created.at(-1)?.config.provider).toBe("codex/gpt");
  });

  it("读取历史期间主会话换了 provider，不把内容发给原来的提供方", async () => {
    fake.state.onHistory = () => Object.assign(fake.agents.get("main") ?? {}, { provider: "codex" });
    await expect(askSide()).rejects.toThrow("switched provider");
    expect(fake.sent).toHaveLength(0);
  });
});

describe("附件与文本", () => {
  it("图片和文件随问题发送", async () => {
    const attachments = [
      { name: "a.png", mimeType: "image/png", data: "AAAA" },
      { name: "n.txt", mimeType: "text/plain", data: Buffer.from("笔记").toString("base64") },
    ];
    await askSide({ attachments });
    await askSide({ attachments });
    for (const message of fake.sent) {
      expect(message.images).toEqual([{ data: "AAAA", mimeType: "image/png" }]);
      expect(message.attachments.at(-1)?.text).toContain("笔记");
    }
  });

  it("以 / 开头的问题不会被当成 provider 命令", async () => {
    await askSide({ question: "/rewind" });
    expect(fake.sent[0]?.text.startsWith("/")).toBe(false);
  });
});

describe("附件文件", () => {
  const pdf = { name: "a.pdf", mimeType: "application/pdf", data: "AA==" };
  const saved = async () => {
    const entries = await readdir(dataDir, { recursive: true, withFileTypes: true });
    return entries.filter((entry) => entry.isFile()).length;
  };
  const archived = (id: string) => {
    const agent = fake.agents.get(id);
    if (!agent) throw new Error("没有这个会话");
    return onAgentArchived(agent, { paseo: fake.paseo, dataDir });
  };

  it("每个旁问只能读自己的附件目录", async () => {
    const [first, second] = [
      await askSide({ thread: NEW_THREAD, attachments: [pdf] }),
      await askSide({ thread: NEW_THREAD, attachments: [pdf] }),
    ].map((id) => ownUploadDir(fake.agents.get(id)?.metadata, dataDir));
    expect(first).not.toBe(second);
    expect(fake.created[1]?.config).toMatchObject({ options: { additionalDirectories: [second] } });
  });

  it("确定没有发出去时不留下文件", async () => {
    await expect(askSide({ thread: "gone", attachments: [pdf] })).rejects.toThrow("not found");
    fake.state.createErrors.push(refused());
    await expect(askSide({ thread: NEW_THREAD, attachments: [pdf] })).rejects.toThrow("refused");
    const thread = await askSide({ attachments: [pdf] });
    fake.state.sendError = refused();
    await expect(askSide({ thread, attachments: [pdf] })).rejects.toThrow("refused");
    expect(await saved()).toBe(1);
  });

  it("连接中断或结果未知时问题可能已经收到，保留文件", async () => {
    const thread = await askSide();
    fake.state.sendError = connectionLost();
    await expect(askSide({ thread, attachments: [pdf] })).rejects.toThrow("LOST");
    expect(await saved()).toBe(1);

    fake.state.outcomeUnknown = true;
    fake.state.createErrors.push("prompt failed");
    await expect(askSide({ thread: NEW_THREAD, attachments: [pdf] })).rejects.toThrow("prompt failed");
    expect(await saved()).toBe(2);
  });

  it("v0.1.0 的会话打不开存到本机的文件，明确拒绝", async () => {
    const { options = {} } = fake.agents.get(await askSide()) ?? {};
    const { additionalDirectories: _own, ...legacy } = options;
    fake.add({ id: "legacy", background: true, labels: { [SOURCE_LABEL]: "main" }, options: legacy });
    await expect(askSide({ thread: "legacy", attachments: [pdf] })).rejects.toThrow("earlier version");
    await expect(askSide({ thread: "legacy" })).resolves.toBe("legacy");
  });

  it("关闭旁问只删它自己的文件，主会话归档时全部删除", async () => {
    const first = await askSide({ thread: NEW_THREAD, attachments: [pdf] });
    await askSide({ thread: NEW_THREAD, attachments: [pdf] });
    await archived(first);
    expect(await saved()).toBe(1);
    await archived("main");
    expect(await saved()).toBe(0);
  });

  it("提问途中主会话归档，或归档旁问失败，都不残留文件", async () => {
    fake.state.onHistory = () => void fake.paseo.agents.ref("main").archive();
    const asking = askSide({ attachments: [pdf] });
    await Promise.all([expect(asking).rejects.toThrow("no longer available"), archived("main")]);
    expect(await saved()).toBe(0);

    fake = fakePaseo();
    await askSide({ attachments: [pdf] });
    vi.spyOn(fake.paseo.agents, "list").mockRejectedValue(new Error("offline"));
    await expect(archived("main")).rejects.toThrow("offline");
    expect(await saved()).toBe(0);
  });
});

it("主会话归档时只归档它的旁问", async () => {
  const thread = await askSide();
  fake.add({ id: "worker", labels: { [SOURCE_LABEL]: "main" } });
  await onAgentArchived({ id: "main", metadata: {} }, { paseo: fake.paseo, dataDir });
  expect(fake.agents.get(thread)?.archivedAt).not.toBeNull();
  expect(fake.agents.get("worker")?.archivedAt).toBeNull();
});
