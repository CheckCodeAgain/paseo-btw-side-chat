import { describe, expect, it, vi } from "vitest";
import { MAX_ATTACHMENT_BYTES, MAX_ATTACHMENTS } from "../shared/btw";
import { readFiles, type PickedFile } from "./attachments";

const picked = (size: number): PickedFile & { data: ReturnType<typeof vi.fn> } => ({
  name: "a.txt",
  mimeType: "text/plain",
  size,
  data: vi.fn(async () => "aGk="),
});

describe("readFiles", () => {
  it("返回新读取的文件", async () => {
    expect(await readFiles([], [picked(2)])).toEqual([
      { name: "a.txt", mimeType: "text/plain", data: "aGk=" },
    ]);
  });

  it("上限包含已有的附件", async () => {
    const existing = { name: "old", mimeType: "", data: "aGk=" };
    expect(await readFiles([existing], [picked(MAX_ATTACHMENT_BYTES - 2)])).toHaveLength(1);
    expect(await readFiles([existing], [picked(MAX_ATTACHMENT_BYTES - 1)])).toBe("tooLarge");
  });

  it.each([
    ["empty", [picked(0)]],
    ["tooLarge", [picked(MAX_ATTACHMENT_BYTES + 1)]],
    ["tooMany", Array.from({ length: MAX_ATTACHMENTS + 1 }, () => picked(1))],
  ])("整批拒绝且不读取内容：%s", async (problem, files) => {
    expect(await readFiles([], files)).toBe(problem);
    for (const file of files) expect(file.data).not.toHaveBeenCalled();
  });
});
