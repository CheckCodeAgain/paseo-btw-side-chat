import { beforeEach, describe, expect, it, vi } from "vitest";
import { LATEST_THREAD, NEW_THREAD, PINNED_KEY } from "../shared/btw";
import { draftKey, getDraft, updateDraft } from "./drafts";
import { currentThread, select, submitQuestion, switchModel } from "./threads";

vi.mock("@getpaseo/plugin/client", () => ({ usePaseo: vi.fn() }));

let count = 0;
let agentId = "";
beforeEach(() => {
  agentId = `main-${++count}`;
});

describe("submitQuestion", () => {
  /** 选中旧会话后新开一个，第一条还没建好就用 /btw 继续问。 */
  function askTwice(first: Promise<{ threadId: string }>) {
    select(agentId, { thread: NEW_THREAD });
    const ask = vi.fn().mockReturnValueOnce(first).mockResolvedValue({ threadId: "side" });
    const one = submitQuestion(ask, { agentId, thread: NEW_THREAD, question: "一" });
    const two = submitQuestion(ask, { agentId, thread: currentThread(agentId), question: "二" });
    return { ask, one, two };
  }

  it("新会话还没建好时，追问接到它里面", async () => {
    const { ask, one, two } = askTwice(Promise.resolve({ threadId: "side" }));
    await Promise.all([one, two]);
    expect(ask.mock.calls.map(([input]) => input.thread)).toEqual([NEW_THREAD, "side"]);
    expect(currentThread(agentId)).toBe("side");
  });

  it("新会话创建失败时，追问也不发，不落到旧会话", async () => {
    const { ask, one, two } = askTwice(Promise.reject(new Error("额度不足")));
    await Promise.all([expect(one).rejects.toThrow("额度"), expect(two).rejects.toThrow("额度")]);
    expect(ask).toHaveBeenCalledTimes(1);
  });

  it("没有选中会话时由服务端决定续用哪个", async () => {
    const ask = vi.fn().mockResolvedValue({ threadId: "side" });
    await submitQuestion(ask, { agentId, thread: currentThread(agentId), question: "一" });
    expect(ask.mock.calls[0]?.[0].thread).toBe(LATEST_THREAD);
  });

  it("提交期间输入的内容跟到新建的会话", async () => {
    const asking = submitQuestion(vi.fn().mockResolvedValue({ threadId: "side" }), {
      agentId,
      thread: NEW_THREAD,
      question: "一",
    });
    updateDraft(draftKey(agentId, NEW_THREAD), { text: "接着问" });
    await asking;
    expect(getDraft(draftKey(agentId, "side")).text).toBe("接着问");
  });
});

describe("switchModel", () => {
  function fakeHandle(applyConfig: () => Promise<unknown>) {
    const calls: string[] = [];
    const handle = {
      setMetadata: async (patch: object) => void calls.push(`固定 ${Object.keys(patch)}`),
      applyConfig: async () => {
        calls.push("切换");
        return applyConfig();
      },
    };
    const paseo = { agents: { ref: () => handle } } as unknown as Parameters<typeof switchModel>[0];
    return { calls, paseo };
  }
  const opus = { provider: "claude", model: "opus" };

  it("先固定再切换，期间的提问等切换完成", async () => {
    let finish = (_result: unknown) => {};
    const { calls, paseo } = fakeHandle(() => new Promise((resolve) => (finish = resolve)));
    select(agentId, { thread: "side" });
    const switching = switchModel(paseo, "side", opus);
    const ask = vi.fn().mockResolvedValue({ threadId: "side" });
    const asking = submitQuestion(ask, { agentId, thread: "side", question: "问" });
    await vi.waitFor(() => expect(calls).toEqual([`固定 ${PINNED_KEY}`, "切换"]));
    expect(ask).not.toHaveBeenCalled();
    finish({ notice: null });
    await Promise.all([switching, asking]);
    expect(ask).toHaveBeenCalledTimes(1);
  });

  it("切换失败时，期间的提问不发送", async () => {
    const { paseo } = fakeHandle(() => Promise.reject(new Error("额度不足")));
    const switching = switchModel(paseo, "side", opus);
    const ask = vi.fn();
    const asking = submitQuestion(ask, { agentId, thread: "side", question: "问" });
    await Promise.all([expect(switching).rejects.toThrow("额度"), expect(asking).rejects.toThrow("额度")]);
    expect(ask).not.toHaveBeenCalled();
  });
});
