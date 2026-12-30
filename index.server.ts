import type { PluginServerContext } from "@getpaseo/plugin/server";
import { archiveThreads, ask } from "./server/ask";
import { askBtw } from "./shared/btw";

export default function contribute(server: PluginServerContext) {
  server.handle(askBtw, (input, { paseo }) => ask(input, paseo));
  server.addHook("agent.archive.after", ({ agent }, { paseo }) => archiveThreads(paseo, agent.id));
  return () => {};
}
