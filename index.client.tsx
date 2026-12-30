import type { PluginClientContext } from "@getpaseo/plugin/client";
import { messages } from "./client/messages";
import { SideChatPanel } from "./client/panel";
import { openSideChat, PANEL_ICON, PANEL_ID, SideChatPill } from "./client/pill";
import { currentThread, select, submitQuestion } from "./client/threads";
import { askBtw, NEW_THREAD } from "./shared/btw";

export default function contribute(client: PluginClientContext) {
  const title = messages.message("title");

  client.addWorkspacePanel({
    id: PANEL_ID,
    title,
    icon: PANEL_ICON,
    locations: ["explorer", "workspace"],
    minWidth: 360,
    Component: SideChatPanel,
  });
  client.addComposerPillItem({ id: PANEL_ID, title, Component: SideChatPill });
  client.addCommandCenterItem({
    id: "open",
    title: messages.message("command.open"),
    icon: PANEL_ICON,
    keywords: ["btw", "side", "ask", "旁问", "侧聊"],
    context: "agent",
    onSelect: ({ workspaceLayout }) => openSideChat(workspaceLayout),
  });

  client.addSlashCommand({
    name: "btw",
    description: messages.message("command.ask"),
    argumentHint: messages.message("command.askHint"),
    context: "agent",
    async onSubmit({ args, agent, rpc, workspaceLayout }) {
      openSideChat(workspaceLayout);
      if (!args) return;
      await submitQuestion((input) => rpc(askBtw, input), {
        agentId: agent.id,
        thread: currentThread(agent.id),
        question: args,
      });
    },
  });
  client.addSlashCommand({
    name: "btw-new",
    description: messages.message("command.new"),
    argumentHint: messages.message("command.newHint"),
    context: "agent",
    async onSubmit({ args, agent, rpc, workspaceLayout }) {
      select(agent.id, { thread: NEW_THREAD });
      openSideChat(workspaceLayout);
      if (!args) return;
      await submitQuestion((input) => rpc(askBtw, input), {
        agentId: agent.id,
        thread: NEW_THREAD,
        question: args,
      });
    },
  });
  return () => {};
}
