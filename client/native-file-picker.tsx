import { type PluginSurfaceProps, useTranslation } from "@getpaseo/plugin/client";
import { HtmlFrame, Modal } from "@getpaseo/plugin/client/ui";
import { useMemo, useRef } from "react";
import { z } from "zod";
import { MAX_ATTACHMENT_BYTES } from "../shared/btw";
import type { PickedFile } from "./attachments";
import { messages } from "./messages";

type Theme = PluginSurfaceProps["theme"];

const messageSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("start"), count: z.number() }),
  z.object({
    type: z.literal("chunk"),
    file: z.number(),
    name: z.string(),
    mimeType: z.string(),
    size: z.number(),
    data: z.string(),
    last: z.boolean(),
  }),
]);

type Incoming = { name: string; mimeType: string; size: number; parts: string[]; done: boolean };

/**
 * 插件接口没有原生的文件选择。手机上借内嵌网页的文件输入框调起系统的相册和文件选择器，
 * 内容分块传回，因为单条消息上限 4 MB。
 */
export function NativeFilePicker({
  open,
  theme,
  onClose,
  onPick,
}: {
  open: boolean;
  theme: Theme;
  onClose(): void;
  onPick(files: PickedFile[]): void;
}) {
  const { t } = useTranslation(messages);
  const incoming = useRef<{ count: number; files: Map<number, Incoming> }>(undefined);
  const label = t("attach.choose");
  const reading = t("attach.reading");
  const html = useMemo(() => pickerPage(theme, label, reading), [theme, label, reading]);

  const onMessage = (value: unknown) => {
    const parsed = messageSchema.safeParse(value);
    if (!parsed.success) return;
    const message = parsed.data;
    if (message.type === "start") {
      incoming.current = { count: message.count, files: new Map() };
      return;
    }
    const batch = incoming.current;
    if (!batch) return;
    const { name, mimeType, size } = message;
    const file = batch.files.get(message.file) ?? { name, mimeType, size, parts: [], done: false };
    file.parts.push(message.data);
    file.done = message.last;
    batch.files.set(message.file, file);
    const files = [...batch.files.values()];
    if (files.length < batch.count || files.some(({ done }) => !done)) return;
    incoming.current = undefined;
    onPick(files.map(({ parts, ...rest }) => ({ ...rest, data: async () => parts.join("") })));
  };

  return (
    <Modal title={t("attach.title")} open={open} onOpenChange={(next) => (next ? null : onClose())}>
      <Modal.Content>
        <HtmlFrame html={html} height={120} autoHeight={false} onMessage={onMessage} />
      </Modal.Content>
    </Modal>
  );
}

/** 超过上限的文件只报告大小、不读内容，由调用方提示。每块长度是 3 的倍数，base64 可直接拼接。 */
function pickerPage(theme: Theme, label: string, reading: string): string {
  const { colors } = theme;
  return `<style>
  body { margin: 0; background: transparent; font: 16px system-ui; }
  label { display: flex; align-items: center; justify-content: center; height: 56px; border-radius: 12px;
    background: ${colors.accent}; color: ${colors.accentForeground}; font-weight: 600; }
  input { position: absolute; opacity: 0; width: 1px; height: 1px; }
</style>
<label><span id="text">${label}</span><input id="file" type="file" multiple aria-label="${label}"></label>
<script>
  const CHUNK = 1572864, LIMIT = ${MAX_ATTACHMENT_BYTES};
  const send = (message) => window.parent.postMessage(message, "*");
  const input = document.getElementById("file");
  const base64 = (blob) => new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(",")[1] || "");
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
  input.addEventListener("change", async () => {
    const files = [...input.files];
    if (!files.length) return;
    document.getElementById("text").textContent = ${JSON.stringify(reading)};
    const skip = files.reduce((sum, file) => sum + file.size, 0) > LIMIT;
    send({ type: "start", count: files.length });
    for (const [index, file] of files.entries()) {
      const info = { type: "chunk", file: index, name: file.name, mimeType: file.type, size: file.size };
      if (skip || file.size === 0) { send({ ...info, data: "", last: true }); continue; }
      for (let start = 0; start < file.size; start += CHUNK) {
        const data = await base64(file.slice(start, start + CHUNK));
        send({ ...info, data, last: start + CHUNK >= file.size });
      }
    }
    document.getElementById("text").textContent = ${JSON.stringify(label)};
    input.value = "";
  });
</script>`;
}
