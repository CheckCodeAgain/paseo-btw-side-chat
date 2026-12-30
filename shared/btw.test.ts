import { describe, expect, it } from "vitest";
import { askBtw, MAX_ATTACHMENT_BYTES, MAX_ATTACHMENTS } from "./btw";

const base = { agentId: "main", thread: "new" };
const file = { name: "a.txt", mimeType: "text/plain", data: "aGk=" };

describe("askBtw 输入", () => {
  it.each([
    ["/btw 为什么", "为什么"],
    ["/btw /btw-new  why", "why"],
    ["  直接提问 ", "直接提问"],
    ["/btwx 不是前缀", "/btwx 不是前缀"],
    ["/tmp 是什么", "/tmp 是什么"],
  ])("去掉误带的命令前缀：%s", (question, expected) => {
    expect(askBtw.input.parse({ ...base, question }).question).toBe(expected);
  });

  it("拒绝只有命令前缀的空问题", () => {
    expect(askBtw.input.safeParse({ ...base, question: "/btw " }).success).toBe(false);
  });

  it("限制附件数量和总大小", () => {
    const parse = (attachments: unknown[]) =>
      askBtw.input.safeParse({ ...base, question: "q", attachments }).success;
    expect(parse(Array(MAX_ATTACHMENTS).fill(file))).toBe(true);
    expect(parse(Array(MAX_ATTACHMENTS + 1).fill(file))).toBe(false);
    const exact = (bytes: number) => ({ ...file, data: Buffer.alloc(bytes).toString("base64") });
    expect(parse([exact(MAX_ATTACHMENT_BYTES)])).toBe(true);
    expect(parse([exact(MAX_ATTACHMENT_BYTES - 1), exact(1)])).toBe(true);
    expect(parse([exact(MAX_ATTACHMENT_BYTES + 1)])).toBe(false);
    const half = { ...file, data: "A".repeat(Math.ceil((MAX_ATTACHMENT_BYTES * 4) / 3 / 2) + 8) };
    expect(parse([half])).toBe(true);
    expect(parse([half, half])).toBe(false);
  });
});
