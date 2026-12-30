import type { PluginServerContext } from "@getpaseo/plugin/server";
import { ask, onAgentArchived } from "./server/ask";
import { decidePermission } from "./server/restrictions";
import { askBtw } from "./shared/btw";

export default function contribute(server: PluginServerContext) {
  const { dataDir } = server;
  server.handle(askBtw, (input, { paseo }) => ask(input, { paseo, dataDir }));
  server.addHook("agent.archive.after", ({ agent }, { paseo }) =>
    onAgentArchived(agent, { paseo, dataDir }),
  );
  server.addHook("agent.permission.before", async ({ agent, request }) =>
    decidePermission(agent.metadata, request, dataDir),
  );
  return () => {};
}
