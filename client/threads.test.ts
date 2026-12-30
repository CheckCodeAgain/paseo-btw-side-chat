import { beforeEach, describe, expect, it, vi } from "vitest";
import { NEW_THREAD, PINNED_KEY } from "../shared/btw";
import { attachToDraft, draftKey, getDraft, updateDraft } from "./drafts";
import { isCreating, selectionOf, submitQuestion, switchModel } from "./threads";

vi.mock("@getpaseo/plugin/client", () => ({ usePaseo: vi.fn() }));

let count = 0;
let agentId = "";
beforeEach(() => {
  agentId = `main-${++count}`;
});

describe("submitQuestion", () => {
  const selected = () => selectionOf(agentId);

  it("连续用 /btw 提问各开一个旁问，选中最后一个", async () => {
    const ask = vi.fn(async ({ question }: { question: string }) => ({ threadId: question }));
    await Promise.all(
      ["一", "二"].map((question) => submitQuestion(ask, { agentId, thread: NEW_THREAD, question })),
    );
    expect(ask.mock.calls.map(([input]) => input)).toMatchObject([
      { thread: NEW_THREAD, question: "一" },
      { thread: NEW_THREAD, question: "二" },
    ]);
    expect(selected()).toEqual({ thread: "二" });
  });

  it("提交失败后停在原来的会话", async () => {
    const ask = vi.fn().mockRejectedValue(new Error("额度不足"));
    await expect(submitQuestion(ask, { agentId, thread: "side", question: "一" })).rejects.toThrow("额度");
    expect(selected()).toEqual({ thread: "side" });
  });

  it("新旁问里原有的未发送内容留在原处", async () => {
    updateDraft(draftKey(agentId, NEW_THREAD), { text: "打算另外问的" });
    const ask = vi.fn().mockResolvedValue({ threadId: "side" });
    await submitQuestion(ask, { agentId, thread: NEW_THREAD, question: "一" });
    expect(getDraft(draftKey(agentId, NEW_THREAD)).text).toBe("打算另外问的");
    expect(getDraft(draftKey(agentId, "side")).text).toBe("");
  });

  /** 手动决定结果的提交，模拟界面在提交期间的输入。 */
  function submit(question: string) {
    let finish = (_result: { threadId: string } | Error) => {};
    const answer = new Promise<{ threadId: string }>((resolve, reject) => {
      finish = (result) => (result instanceof Error ? reject(result) : resolve(result));
    });
    const done = submitQuestion(() => answer, { agentId, thread: NEW_THREAD, question });
    return { done, finish, typeText: (text: string) => updateDraft(selected().draft ?? "", { text }) };
  }
  const textOf = (thread: string) => getDraft(draftKey(agentId, thread)).text;

  it("提交期间输入的内容跟到新建的会话，失败则回到新旁问", async () => {
    const sent = submit("一");
    sent.typeText("接着问");
    sent.finish({ threadId: "side" });
    await sent.done;
    expect(textOf("side")).toBe("接着问");

    const failed = submit("二");
    failed.typeText("再接着问");
    failed.finish(new Error("额度不足"));
    await expect(failed.done).rejects.toThrow("额度");
    expect(textOf(NEW_THREAD)).toBe("再接着问");
  });

  it("新会话的标签先出现并已输入内容时，两份内容都保留", async () => {
    const sent = submit("一");
    sent.typeText("提交期间输入的");
    updateDraft(draftKey(agentId, "side"), { text: "在标签里输入的" });
    sent.finish({ threadId: "side" });
    await sent.done;
    expect(textOf("side")).toBe("提交期间输入的\n在标签里输入的");
  });

  it("创建失败时，等还在读取的附件并入新旁问后才解除限制", async () => {
    updateDraft(draftKey(agentId, NEW_THREAD), { text: "原有的" });
    const failed = submit("一");
    let finishRead = (_data: string) => {};
    const data = () => new Promise<string>((resolve) => (finishRead = resolve));
    const file = { name: "a.pdf", mimeType: "", size: 2, data };
    const attached = attachToDraft(selected().draft ?? "", [file]);
    failed.finish(new Error("额度不足"));
    await vi.waitFor(() => expect(selected()).toEqual({ thread: NEW_THREAD }));
    expect(isCreating(agentId)).toBe(true);
    finishRead("aGk=");
    await Promise.all([attached, expect(failed.done).rejects.toThrow("额度")]);
    expect(isCreating(agentId)).toBe(false);
    const { text, attachments } = getDraft(draftKey(agentId, NEW_THREAD));
    expect([text, attachments.map(({ name }) => name)]).toEqual(["原有的", ["a.pdf"]]);
  });

  it("前一条失败后恢复的内容，不会进入后一条 /btw 的会话", async () => {
    const first = submit("一");
    const second = submit("二");
    first.finish(new Error("额度不足"));
    await expect(first.done).rejects.toThrow("额度");
    updateDraft(draftKey(agentId, NEW_THREAD), { text: "一" });
    second.finish({ threadId: "side" });
    await second.done;
    expect(textOf("side")).toBe("");
    expect(textOf(NEW_THREAD)).toBe("一");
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
