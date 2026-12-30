import {
  type PluginComposerPillItemProps,
  type PluginWorkspaceLayout,
  useTranslation,
  useWorkspaceLayout,
} from "@getpaseo/plugin/client";
import { ComposerPill } from "@getpaseo/plugin/client/ui";
import { messages } from "./messages";
import { useThreads } from "./threads";

export const PANEL_ID = "side-chat";
export const PANEL_ICON = "MessageCircleQuestionMark";

/** 宽屏显示在右侧栏，手机上右侧栏会覆盖全屏。 */
export function openSideChat(layout: PluginWorkspaceLayout): void {
  layout.open({ panelId: PANEL_ID }, { placement: { type: "explorer" } });
}

export function SideChatPill({ workspaceId, agentId }: PluginComposerPillItemProps) {
  const { t } = useTranslation(messages);
  const layout = useWorkspaceLayout(workspaceId);
  const answering = useThreads(agentId).threads?.some((thread) => thread.running) ?? false;
  return (
    <ComposerPill
      icon={PANEL_ICON}
      label={answering ? `${t("title")} · ${t("pill.answering")}` : t("title")}
      title={t("command.open")}
      onPress={() => openSideChat(layout)}
    />
  );
}
