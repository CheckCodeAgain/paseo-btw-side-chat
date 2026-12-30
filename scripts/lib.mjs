import { createPaseoClient } from "@getpaseo/client";
import { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import { deflateSync } from "node:zlib";

const url = process.env.PASEO_URL ?? "ws://127.0.0.1:6767/ws";
export const pluginId = process.env.BTW_PLUGIN_ID ?? "btw-side-chat";
export const SOURCE_LABEL = "btw-side-chat.v1.source";

export async function connect() {
  const paseo = createPaseoClient({ url });
  const daemon = new DaemonClient({ url, clientId: "btw-e2e", clientType: "cli" });
  await Promise.all([paseo.connect(), daemon.connect()]);
  const ask = async (input) => {
    const reply = await daemon.invokePluginRpc(pluginId, "btw.ask", { thread: "new", ...input });
    return (reply.output ?? reply.result ?? reply).threadId;
  };
  return { paseo, ask, daemon };
}

/** 等当前回答结束，返回最后一条回复。 */
export async function answer(paseo, threadId) {
  await new Promise((resolve) => setTimeout(resolve, 400));
  const result = await paseo.agents.ref(threadId).waitForFinish(90_000);
  if (result.status !== "idle") throw new Error(`${result.status}: ${result.error ?? ""}`);
  return result.lastMessage ?? "";
}

export async function sideChats(paseo, agentId) {
  const { entries } = await paseo.agents.list({
    filter: { labels: { [SOURCE_LABEL]: agentId }, includeBackground: true, includeArchived: true },
  });
  return entries.map(({ agent }) => agent);
}

/** 删除测试建立的会话、它们的旁问和工作区。先归档主会话，由插件归档旁问并删除附件。 */
export async function cleanUp(paseo, agents) {
  await Promise.all(
    agents.map(async (agent) => {
      // 删除后句柄里就没有工作区 ID 了。
      const { workspaceId } = agent;
      await agent.archive();
      let threads = await sideChats(paseo, agent.id);
      for (let attempt = 0; attempt < 20 && threads.some((thread) => !thread.archivedAt); attempt++) {
        await new Promise((resolve) => setTimeout(resolve, 250));
        threads = await sideChats(paseo, agent.id);
      }
      for (const { id } of threads) await paseo.agents.ref(id).delete();
      await agent.delete();
      if (workspaceId) await paseo.workspaces.ref(workspaceId).archive();
    }),
  );
}

/** 中途按 Ctrl+C 或超时被终止时也执行清理。 */
export function onInterrupt(task) {
  for (const signal of ["SIGINT", "SIGTERM"]) {
    process.once(signal, () => void task().finally(() => process.exit(1)));
  }
}

const base64 = (value) => Buffer.from(value).toString("base64");

/** 左半边 left 色、右半边 right 色的 PNG。 */
export function twoColorPng(left, right, size = 128) {
  const crc = (bytes) => {
    let value = ~0;
    for (const byte of bytes) {
      value ^= byte;
      for (let bit = 0; bit < 8; bit++) value = (value >>> 1) ^ (value & 1 ? 0xedb88320 : 0);
    }
    return ~value >>> 0;
  };
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const length = Buffer.alloc(4);
    length.writeUInt32BE(data.length);
    const check = Buffer.alloc(4);
    check.writeUInt32BE(crc(body));
    return Buffer.concat([length, body, check]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(size, 0);
  header.writeUInt32BE(size, 4);
  header.set([8, 2, 0, 0, 0], 8);
  const row = [0, ...Array.from({ length: size }, (_, x) => (x < size / 2 ? left : right)).flat()];
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(Buffer.from(Array(size).fill(row).flat()))),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

/** 只有一行英文的 PDF；末尾的零字节保证它走“存到本机”的路径。 */
export function onePagePdf(text) {
  const stream = `BT /F1 24 Tf 40 100 Td (${text}) Tj ET`;
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 420 200] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  let body = "%PDF-1.4\n";
  const offsets = objects.map((object, index) => {
    const offset = body.length;
    body += `${index + 1} 0 obj\n${object}\nendobj\n`;
    return offset;
  });
  const start = body.length;
  body += `xref\n0 6\n0000000000 65535 f \n${offsets.map((offset) => `${String(offset).padStart(10, "0")} 00000 n \n`).join("")}`;
  body += `trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${start}\n%%EOF\n`;
  return Buffer.concat([Buffer.from(body, "latin1"), Buffer.from([0])]);
}

export const files = {
  image: { name: "colors.png", mimeType: "image/png", data: base64(twoColorPng([230, 30, 30], [30, 60, 230])) },
  text: { name: "note.txt", mimeType: "text/plain", data: base64("The code word in this note is KIWI-31.") },
  pdf: { name: "report.pdf", mimeType: "application/pdf", data: base64(onePagePdf("Code word PAPAYA-77")) },
};
