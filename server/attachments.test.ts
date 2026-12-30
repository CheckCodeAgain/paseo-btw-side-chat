import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { deleteUploads, preparePromptFiles, uploadDirFor } from "./attachments";

const base64 = (value: string | Uint8Array) => Buffer.from(value).toString("base64");
let dataDir: string;
let uploads: string;
beforeEach(async () => {
  dataDir = await mkdtemp(join(tmpdir(), "btw-"));
  uploads = uploadDirFor(dataDir, "main");
});
afterEach(() => rm(dataDir, { recursive: true, force: true }));

describe("preparePromptFiles", () => {
  it("图片直接交给模型，不落盘", async () => {
    const image = { name: "a.png", mimeType: "image/png", data: base64("png") };
    const result = await preparePromptFiles([image], uploads);
    expect(result).toEqual({ images: [{ data: image.data, mimeType: "image/png" }], attachments: [] });
    expect(await readdir(dataDir)).toEqual([]);
  });

  it("文本内联，与声明的类型无关", async () => {
    const result = await preparePromptFiles(
      [{ name: "说明.ts", mimeType: "", data: base64("const 端口 = 1;") }],
      uploads,
    );
    expect(result.attachments).toMatchObject([
      { type: "text", title: "说明.ts", text: expect.stringContaining("const 端口 = 1;") },
    ]);
    expect(await readdir(dataDir)).toEqual([]);
  });

  it.each([
    ["二进制", Uint8Array.of(1, 0, 2)],
    ["非 UTF-8", Uint8Array.of(0xff, 0xfe, 0x41)],
    ["过大的文本", "a".repeat(200 * 1024 + 1)],
  ])("%s文件存到本机", async (_name, content) => {
    const file = { name: "x.pdf", mimeType: "application/pdf", data: base64(content) };
    const { attachments } = await preparePromptFiles([file], uploads);
    const [saved] = attachments;
    if (saved?.type !== "uploaded_file") throw new Error("应当落盘");
    expect(await readFile(saved.path)).toEqual(Buffer.from(content));
    await deleteUploads(uploads);
    await expect(readFile(saved.path)).rejects.toThrow();
  });

  it("会话打不开存到本机的文件时拒绝，并清掉同一批里已存的文件", async () => {
    const pdf = { name: "x.pdf", mimeType: "", data: base64(Uint8Array.of(0)) };
    await expect(preparePromptFiles([pdf], undefined)).rejects.toThrow("x.pdf");
    const broken = { ...pdf, get data(): string { throw new Error("坏文件"); } };
    await expect(preparePromptFiles([pdf, broken], uploads)).rejects.toThrow("坏文件");
    expect(await readdir(uploads)).toEqual([]);
  });

  it.each(["../../evil.bin", "..\\..\\evil.bin", "/etc/passwd", "..", ".ssh"])(
    "文件名不能逃出附件目录：%s",
    async (name) => {
      const file = { name, mimeType: "", data: base64(Uint8Array.of(0)) };
      const { attachments } = await preparePromptFiles([file], uploads);
      const [saved] = attachments;
      if (saved?.type !== "uploaded_file") throw new Error("应当落盘");
      expect(dirname(saved.path)).toBe(uploads);
    },
  );
});
