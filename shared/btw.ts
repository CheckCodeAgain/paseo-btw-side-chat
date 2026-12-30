import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

/**
 * 旁问会话就是一个带此标签的后台 agent，值为主会话的 agent ID。
 * 只读限制在创建时写入 agent，之后不再变化：收紧限制时要升级这里的版本号，让旧会话不再被续用。
 */
export const SOURCE_LABEL = "btw-side-chat.v1.source";

/** 会话 metadata：用户为它选定了模型，不再跟随主会话切换 provider。 */
export const PINNED_KEY = "btw.pinned";

/** 新开一个旁问会话。 */
export const NEW_THREAD = "new";
/** 继续最近问过的旁问会话，没有则新开。 */
export const LATEST_THREAD = "latest";

/** 已逐个验证能限制为只读的 provider，也包括用户基于它们派生的实例。 */
export const SUPPORTED_PROVIDERS = ["claude", "codex", "antigravity"] as const;

export const modelChoiceSchema = z.object({
  provider: z.string().min(1),
  model: z.string().min(1),
  thinkingOptionId: z.string().min(1).optional(),
});
export type ModelChoice = z.infer<typeof modelChoiceSchema>;

export const MAX_ATTACHMENTS = 8;
/** base64 后约 13.4 MB；Android 单次发送超过 16 MiB 会断开连接。 */
export const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024;

export const attachmentSchema = z.object({
  name: z.string().min(1).max(255),
  mimeType: z.string(),
  /** 文件内容的 base64。 */
  data: z.string().min(1),
});
export type Attachment = z.infer<typeof attachmentSchema>;

export function attachmentBytes({ data }: Pick<Attachment, "data">): number {
  const padding = data.endsWith("==") ? 2 : data.endsWith("=") ? 1 : 0;
  return Math.floor((data.length * 3) / 4) - padding;
}

export const askBtw = defineRpc({
  name: "btw.ask",
  permissions: ["workspace.write"],
  input: z.object({
    agentId: z.string().min(1),
    /** 旁问会话 ID、NEW_THREAD 或 LATEST_THREAD。 */
    thread: z.string().min(1),
    /** 去掉误带的命令前缀，否则部分 provider 会把整句当成自己的斜杠命令。 */
    question: z
      .string()
      .transform((text) => text.replace(/^(\s*\/btw(-new)?(?=\s|$))+/, "").trim())
      .pipe(z.string().min(1)),
    /** 新开会话时使用的模型，省略则跟随主会话。已有会话的模型由客户端直接切换。 */
    model: modelChoiceSchema.optional(),
    attachments: z
      .array(attachmentSchema)
      .max(MAX_ATTACHMENTS)
      .refine((list) => list.reduce((sum, item) => sum + attachmentBytes(item), 0) <= MAX_ATTACHMENT_BYTES, {
        message: "Attachments are too large",
      })
      .optional(),
  }),
  output: z.object({ threadId: z.string() }),
});
