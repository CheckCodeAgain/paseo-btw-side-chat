import type { PluginServerContext } from "@getpaseo/plugin/server";
import { z } from "zod";

type Paseo = PluginServerContext["paseo"];
export type AgentHandle = ReturnType<Paseo["agents"]["ref"]>;
type TimelinePage = Awaited<ReturnType<AgentHandle["timeline"]["refetch"]>>;
type TimelineItem = TimelinePage["entries"][number]["item"];

const MAX_UPDATE_CHARS = 20_000;

const cursorSchema = z.object({ epoch: z.string(), seq: z.number() });
type Cursor = z.infer<typeof cursorSchema>;

/** 记录旁问会话已经看到主会话的哪个位置，续问时只补发之后的新内容。 */
const CURSOR_KEY = "btw.cursor";

export type MainChatContext = {
  attachments: NonNullable<NonNullable<Parameters<AgentHandle["send"]>[1]>["attachments"]>;
  metadata: Record<string, Cursor>;
};

const RESEND_NOTES = {
  undone:
    "Part of the main chat was undone. This is its current history and replaces all main chat history sent earlier.",
  long: "A lot has happened in the main chat since your last answer. This is its recent history; where it conflicts with what was sent earlier, this version is right.",
};

export async function fullContext(
  source: AgentHandle,
  resent?: keyof typeof RESEND_NOTES,
): Promise<MainChatContext> {
  // 先取位置再取历史：期间新增的内容最多重复一次，不会遗漏。
  const { endCursor } = await source.timeline.refetch({ direction: "tail", limit: 1 });
  const { attachment } = await source.buildForkContext();
  const metadata: MainChatContext["metadata"] = endCursor ? { [CURSOR_KEY]: toCursor(endCursor) } : {};
  if (!attachment) return { attachments: [], metadata };
  if (!resent || attachment.type !== "text") return { attachments: [attachment], metadata };
  const text = `${RESEND_NOTES[resent]}\n\n${attachment.text}`;
  return { attachments: [{ ...attachment, text }], metadata };
}

/** 主会话自上次提问以来的新内容；无法可靠增量时改发完整历史。 */
export async function contextSince(
  source: AgentHandle,
  threadMetadata: Record<string, unknown> | null,
): Promise<MainChatContext> {
  const cursor = cursorSchema.safeParse(threadMetadata?.[CURSOR_KEY]);
  if (!cursor.success) return fullContext(source, "long");
  let page: TimelinePage;
  try {
    page = await source.timeline.refetch({ direction: "after", cursor: cursor.data, limit: 200 });
  } catch {
    return fullContext(source, "undone");
  }
  const invalidated =
    page.epoch !== cursor.data.epoch ||
    page.reset ||
    page.staleCursor ||
    page.gap ||
    page.error !== null ||
    // 回退不改变 epoch，只通过 retirements 告知。
    (page.retirements?.length ?? 0) > 0;
  if (invalidated) return fullContext(source, "undone");
  const text = page.entries
    .map(({ item }) => describe(item))
    .filter((line) => line !== null)
    .join("\n\n");
  if (page.hasNewer || text.length > MAX_UPDATE_CHARS) return fullContext(source, "long");

  return {
    attachments: text
      ? [
          {
            type: "text",
            mimeType: "text/plain",
            contextKind: "chat_history",
            title: "Main chat update",
            text: `<main-chat-update>\nNew activity in the main chat since your last answer:\n\n${text}\n</main-chat-update>`,
          },
        ]
      : [],
    metadata: page.endCursor ? { [CURSOR_KEY]: toCursor(page.endCursor) } : {},
  };
}

function toCursor({ epoch, seq }: Cursor): Cursor {
  return { epoch, seq };
}

function describe(item: TimelineItem): string | null {
  switch (item.type) {
    case "user_message":
      return `User: ${item.text}`;
    case "assistant_message":
      return `Assistant: ${item.text}`;
    case "tool_call":
      return `[tool ${item.name}: ${item.status}] ${JSON.stringify(item.detail).slice(0, 400)}`;
    case "error":
      return `[error] ${item.message}`;
    default:
      return null;
  }
}
