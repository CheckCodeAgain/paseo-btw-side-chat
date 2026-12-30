import { beforeEach, describe, expect, it } from "vitest";
import type { PickedFile } from "./attachments";
import { attachToDraft, getDraft, mergeDraft, moveDraft, restoreDraft, takeDraft, updateDraft } from "./drafts";

let count = 0;
let key = "";
beforeEach(() => {
  key = `main/${++count}`;
});

/** 内容由测试决定何时读完的文件。 */
function slowFile(name: string) {
  let finish = (_data: string) => {};
  const content = new Promise<string>((resolve) => {
    finish = resolve;
  });
  const file: PickedFile = { name, mimeType: "", size: 2, data: () => content };
  return { file, finish: () => finish("aGk=") };
}
const names = (of = key) => getDraft(of).attachments.map(({ name }) => name);

describe("草稿", () => {
  it("读取文件期间不能发送，读完才加入", async () => {
    const { file, finish } = slowFile("a");
    const attached = attachToDraft(key, [file]);
    expect(getDraft(key).reading).toBe(true);
    finish();
    await attached;
    await Promise.resolve();
    expect(names()).toEqual(["a"]);
    await expect.poll(() => getDraft(key).reading).toBe(false);
  });

  it("连续添加互不覆盖，读取期间移除的附件不会回来", async () => {
    const [old, first, second] = [slowFile("old"), slowFile("first"), slowFile("second")];
    old.finish();
    await attachToDraft(key, [old.file]);
    const both = [attachToDraft(key, [first.file]), attachToDraft(key, [second.file])];
    updateDraft(key, { attachments: [] });
    second.finish();
    first.finish();
    await Promise.all(both);
    expect(names()).toEqual(["first", "second"]);
  });

  it("读取失败后恢复可发送", async () => {
    await expect(attachToDraft(key, Promise.reject(new Error("坏文件")))).rejects.toThrow("坏文件");
    await expect.poll(() => getDraft(key).reading).toBe(false);
  });

  it("发送失败时文字和附件一起恢复，保留期间新输入的内容", () => {
    updateDraft(key, { text: "旧", attachments: [{ name: "a", mimeType: "", data: "aGk=" }] });
    const draft = takeDraft(key);
    expect(getDraft(key).text).toBe("");
    updateDraft(key, { text: "新" });
    restoreDraft(key, draft);
    expect(getDraft(key).text).toBe("旧\n新");
    expect(names()).toEqual(["a"]);
  });

  it("整份移动：读取中的文件跟过去且仍不能发送，原位置之后的输入留在原处", async () => {
    const target = `${key}-target`;
    const { file, finish } = slowFile("a");
    updateDraft(key, { text: "问题" });
    const attached = attachToDraft(key, [file]);
    expect(moveDraft(key, target)).toBe(true);
    expect(getDraft(target)).toMatchObject({ text: "问题", reading: true });
    updateDraft(key, { text: "后来输入的" });
    finish();
    await attached;
    expect(names(target)).toEqual(["a"]);
    expect(getDraft(key)).toMatchObject({ text: "后来输入的", attachments: [], reading: false });
  });

  it("合并时等正在读取的文件加入，不丢失", async () => {
    const target = `${key}-target`;
    const { file, finish } = slowFile("a");
    updateDraft(key, { text: "一" });
    const attached = attachToDraft(key, [file]);
    updateDraft(target, { text: "二" });
    const merged = mergeDraft(key, target);
    finish();
    await Promise.all([attached, merged]);
    expect(names(target)).toEqual(["a"]);
    expect(getDraft(target).text).toBe("一\n二");
    expect(getDraft(key).text).toBe("");
  });

  it("目标已有未发送的内容时不移动也不合并", () => {
    const target = `${key}-target`;
    updateDraft(key, { text: "一" });
    updateDraft(target, { text: "二" });
    expect(moveDraft(key, target)).toBe(false);
    expect([getDraft(key).text, getDraft(target).text]).toEqual(["一", "二"]);
  });
});
