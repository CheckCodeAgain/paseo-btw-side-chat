import { randomUUID } from "node:crypto";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import type { Attachment } from "../shared/btw";
import type { AgentHandle } from "./context";

type SendOptions = NonNullable<Parameters<AgentHandle["send"]>[1]>;
export type PromptFiles = {
  images: NonNullable<SendOptions["images"]>;
  attachments: NonNullable<SendOptions["attachments"]>;
};

const IMAGE_TYPES = new Set(["image/png", "image/jpeg", "image/webp", "image/gif"]);
const MAX_INLINE_TEXT_BYTES = 200 * 1024;

/** 主会话的附件目录，其中每个旁问一个子目录，旁问只能读到自己的附件。 */
export function uploadDirFor(dataDir: string, sourceId: string, threadKey?: string): string {
  const parent = join(dataDir, "uploads", safeName(sourceId));
  return threadKey === undefined ? parent : join(parent, safeName(threadKey));
}

/**
 * 图片直接交给模型；较小的文本文件内联，任何 provider 都不必再读文件；
 * 其余（如 PDF）存到本机，由模型用只读工具打开。uploadDir 省略表示该会话打不开存到本机的文件。
 */
export async function preparePromptFiles(
  files: readonly Attachment[],
  uploadDir: string | undefined,
): Promise<PromptFiles> {
  const result: PromptFiles = { images: [], attachments: [] };
  try {
    for (const file of files) await addFile(result, file, uploadDir);
  } catch (error) {
    await discardFiles(result);
    throw error;
  }
  return result;
}

async function addFile(
  result: PromptFiles,
  { name, mimeType, data }: Attachment,
  uploadDir: string | undefined,
): Promise<void> {
  if (IMAGE_TYPES.has(mimeType)) {
    result.images.push({ data, mimeType });
    return;
  }
  const bytes = Buffer.from(data, "base64");
  const text = bytes.length <= MAX_INLINE_TEXT_BYTES ? decodeText(bytes) : null;
  if (text !== null) {
    result.attachments.push({
      type: "text",
      mimeType: "text/plain",
      title: name,
      text: `Attached file: ${name}\n\n${text}`,
    });
    return;
  }
  if (!uploadDir) {
    throw new Error(
      `This side chat was started by an earlier version and cannot open ${name}. Start a new side chat to send it`,
    );
  }
  const id = randomUUID();
  const path = join(uploadDir, `${id}-${safeName(name)}`);
  result.attachments.push({
    type: "uploaded_file",
    id,
    fileName: name,
    mimeType: mimeType || "application/octet-stream",
    size: bytes.length,
    path,
  });
  await mkdir(uploadDir, { recursive: true });
  await writeFile(path, bytes);
}

/** 问题没有发出去时，删除为它保存的文件。 */
export async function discardFiles({ attachments }: PromptFiles): Promise<void> {
  const saved = attachments.flatMap((item) => (item.type === "uploaded_file" ? [item.path] : []));
  await Promise.all(saved.map((path) => rm(path, { force: true })));
}

export async function deleteUploads(uploadDir: string): Promise<void> {
  await rm(uploadDir, { recursive: true, force: true });
}

function decodeText(bytes: Buffer): string | null {
  if (bytes.includes(0)) return null;
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
}

/** 文件名来自客户端，只保留最后一段并替换特殊字符，避免写到目录之外。 */
function safeName(name: string): string {
  const cleaned = basename(name.replaceAll("\\", "/")).replace(/[^\p{L}\p{N}._-]+/gu, "_");
  return cleaned.replace(/^\.+/, "").slice(-120) || "file";
}
