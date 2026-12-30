import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

/**
 * 旁问会话就是一个带此标签的后台 agent，值为主会话的 agent ID。
 * 只读限制在创建时写入 agent，之后不再变化：收紧限制时要升级这里的版本号，让旧会话不再被续用。
 */
export const SOURCE_LABEL = "btw-side-chat.v1.source";

/** 新开一个旁问会话。 */
export const NEW_THREAD = "new";
/** 继续最近问过的旁问会话，没有则新开。 */
export const LATEST_THREAD = "latest";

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
  }),
  output: z.object({ threadId: z.string() }),
});
