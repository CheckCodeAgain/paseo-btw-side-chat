import type { AgentPermissionRequest } from "@getpaseo/plugin";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { uploadDirFor } from "./attachments";
import { decidePermission, SOURCE_KEY, UPLOADS_KEY } from "./restrictions";

const DATA_DIR = "/data";
const uploads = uploadDirFor(DATA_DIR, "main", "mine");

function decide(detail: AgentPermissionRequest["detail"], metadata = { [SOURCE_KEY]: "main", [UPLOADS_KEY]: "mine" }) {
  const request = { id: "1", provider: "antigravity", name: "read", kind: "tool", detail } as const;
  return decidePermission(metadata, request, DATA_DIR);
}

describe("decidePermission", () => {
  it("允许读取自己的附件", () => {
    expect(decide({ type: "read", filePath: join(uploads, "a.pdf") })).toEqual({ type: "allow" });
  });

  it.each([
    "/etc/passwd",
    uploads,
    // 同一主会话里另一个旁问的附件
    `${uploads}/../other/a.pdf`,
    `${uploads}-other/a.pdf`,
    "a.pdf",
  ])("拒绝读取其他路径：%s", (filePath) => {
    expect(decide({ type: "read", filePath })).toMatchObject({ type: "deny" });
  });

  it("拒绝写附件目录、执行命令和内容不明的请求", () => {
    const filePath = join(uploads, "a.pdf");
    expect(decide({ type: "write", filePath })).toMatchObject({ type: "deny" });
    expect(decide({ type: "shell", command: `cat ${filePath}` })).toMatchObject({ type: "deny" });
    expect(decide(undefined)).toMatchObject({ type: "deny" });
  });

  it("拒绝自称读取的 MCP 工具", () => {
    const detail = { type: "read", filePath: join(uploads, "a.pdf") } as const;
    const request = { id: "1", provider: "p", name: "read", kind: "tool", detail } as const;
    const metadata = { [SOURCE_KEY]: "main", [UPLOADS_KEY]: "mine" };
    const mcp = { server: "files", tool: "read" };
    expect(decidePermission(metadata, { ...request, mcp }, DATA_DIR)).toMatchObject({ type: "deny" });
  });

  it("不干预普通 agent 的权限请求", () => {
    expect(decidePermission({}, { id: "1", provider: "claude", name: "Bash", kind: "tool" }, DATA_DIR)).toBeUndefined();
  });
});
