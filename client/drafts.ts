import { useSyncExternalStore } from "react";
import type { Attachment } from "../shared/btw";
import { type AttachmentProblem, type PickedFile, readFiles } from "./attachments";

/** 还没发送的内容，每个旁问各存一份，切换会话时不会串到别的会话里。 */
export type Draft = { text: string; attachments: Attachment[]; reading: boolean };

const EMPTY: Draft = { text: "", attachments: [], reading: false };
/**
 * 一份草稿。移动时整份换位置，正在读取的文件随它一起走；原位置之后的输入属于新的一份。
 * reads 使同一草稿的文件逐批读取，后一批按前一批加入后的数量和大小检查上限。
 */
type Holder = { draft: Draft; reads: Promise<unknown> };

const holders = new Map<string, Holder>();
const listeners = new Set<() => void>();

function notify(): void {
  for (const listener of listeners) listener();
}

function listen(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function holderOf(key: string): Holder {
  const existing = holders.get(key);
  if (existing) return existing;
  const created: Holder = { draft: EMPTY, reads: Promise.resolve() };
  holders.set(key, created);
  return created;
}

function change(holder: Holder, patch: Partial<Draft>): void {
  holder.draft = { ...holder.draft, ...patch };
  notify();
}

export function draftKey(agentId: string, thread: string): string {
  return `${agentId}/${thread}`;
}

export function getDraft(key: string): Draft {
  return holders.get(key)?.draft ?? EMPTY;
}

export function isEmpty({ text, attachments, reading }: Draft): boolean {
  return !text && attachments.length === 0 && !reading;
}

export function useDraft(key: string): Draft {
  return useSyncExternalStore(listen, () => getDraft(key));
}

export function updateDraft(key: string, patch: Partial<Omit<Draft, "reading">>): void {
  change(holderOf(key), patch);
}

/** 取出内容准备发送。 */
export function takeDraft(key: string): Draft {
  const draft = getDraft(key);
  holders.delete(key);
  notify();
  return draft;
}

/** 没发出去的内容放回原来的草稿。期间又输入了新内容时两者都保留。 */
export function restoreDraft(key: string, { text, attachments }: Draft): void {
  const current = getDraft(key);
  updateDraft(key, {
    text: [text, current.text].filter(Boolean).join("\n"),
    attachments: [...attachments, ...current.attachments],
  });
}

/** 目标处已有未发送的内容时不移动，也不合并：两份内容可能打算发给不同的模型。 */
export function moveDraft(from: string, to: string): boolean {
  if (!isEmpty(getDraft(to))) return false;
  const holder = holders.get(from);
  if (!holder) return true;
  holders.set(to, holder);
  holders.delete(from);
  notify();
  return true;
}

/** 移动草稿；目标处已有内容时并到一起。只用于两份内容会发给同一个模型的情况。 */
export async function mergeDraft(from: string, to: string): Promise<void> {
  if (moveDraft(from, to)) return;
  // 等正在读取的文件加入后再合并，否则它们会丢失。
  await holders.get(from)?.reads;
  restoreDraft(to, takeDraft(from));
}

/** 读取文件并加入草稿；读取期间草稿标记为 reading，不能发送。 */
export function attachToDraft(
  key: string,
  files: PickedFile[] | Promise<PickedFile[]>,
): Promise<AttachmentProblem | undefined> {
  const holder = holderOf(key);
  change(holder, { reading: true });
  const result = holder.reads.then(async () => {
    const added = await readFiles(holder.draft.attachments, await files);
    if (typeof added === "string") return added;
    // 读取期间用户可能移除了附件，要以最新的列表为准。
    change(holder, { attachments: [...holder.draft.attachments, ...added] });
    return undefined;
  });
  const settled = result
    .catch(() => undefined)
    .then(() => {
      if (holder.reads === settled) change(holder, { reading: false });
    });
  holder.reads = settled;
  return result;
}
