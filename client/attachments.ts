import {
  type Attachment,
  attachmentBytes,
  MAX_ATTACHMENT_BYTES,
  MAX_ATTACHMENTS,
} from "../shared/btw";

/** 内容在确认大小之后才读取，避免把超大文件读进内存。 */
export type PickedFile = {
  name: string;
  mimeType: string;
  size: number;
  data(): Promise<string>;
};

export type AttachmentProblem = "tooMany" | "tooLarge" | "empty";

/** 读取要加入现有附件的文件；超出数量或总大小时整批拒绝，不悄悄丢弃一部分。 */
export async function readFiles(
  current: readonly Attachment[],
  picked: readonly PickedFile[],
): Promise<Attachment[] | AttachmentProblem> {
  if (picked.some((file) => file.size === 0)) return "empty";
  const problem = limitProblem([...current.map(attachmentBytes), ...picked.map(({ size }) => size)]);
  if (problem) return problem;
  return Promise.all(
    picked.map(async ({ name, mimeType, data }) => ({
      name: name.slice(-255),
      mimeType,
      data: await data(),
    })),
  );
}

export function limitProblem(sizes: readonly number[]): AttachmentProblem | undefined {
  if (sizes.length > MAX_ATTACHMENTS) return "tooMany";
  if (sizes.reduce((sum, size) => sum + size, 0) > MAX_ATTACHMENT_BYTES) return "tooLarge";
  return undefined;
}

export function isImage({ mimeType }: Pick<Attachment, "mimeType">): boolean {
  return mimeType.startsWith("image/");
}
