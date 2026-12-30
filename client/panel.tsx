import {
  type PluginWorkspacePanelProps,
  useAgent,
  usePaseo,
  useRpc,
  useTranslation,
  useWorkspaceLayout,
} from "@getpaseo/plugin/client";
import { AgentChat, Icon, Loading, ScrollView, useToast } from "@getpaseo/plugin/client/ui";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  Platform,
  Pressable,
  type ScrollView as NativeScrollView,
  Text,
  View,
} from "react-native";
import {
  askBtw,
  type Attachment,
  type ModelChoice,
  NEW_THREAD,
} from "../shared/btw";
import { AskBox } from "./ask-box";
import { draftKey, moveDraft } from "./drafts";
import { messages } from "./messages";
import { findModel, ModelPicker, useProviderModels } from "./model-picker";
import {
  chooseModel,
  latestThreadId,
  select,
  submitQuestion,
  switchModel,
  type Thread,
  useCreating,
  useModelChoice,
  useSelection,
  useThreads,
} from "./threads";
import { useKeyboardInset } from "./use-keyboard-inset";

type Theme = PluginWorkspacePanelProps["theme"];

const SUGGESTIONS = ["suggestion.progress", "suggestion.decisions", "suggestion.explain"] as const;

/** 面板跟随用户正在看的会话；焦点在文件、终端或面板自身时，停留在上一个会话。 */
function useSourceAgentId(workspaceId: string): string | null {
  const { focused, first } = useWorkspaceLayout(workspaceId, (state) => {
    const chats = state.tabs.filter((tab) => tab.panelId === "paseo/agent");
    const id = (tab: (typeof chats)[number] | undefined) =>
      tab ? String(tab.params.agentId) : null;
    return { focused: id(chats.find((tab) => tab.id === state.focusedTabId)), first: id(chats[0]) };
  });
  const [last, setLast] = useState(focused);
  useEffect(() => {
    if (focused) setLast(focused);
  }, [focused]);
  return focused ?? last ?? first;
}

export function SideChatPanel({ theme, workspaceId }: PluginWorkspacePanelProps) {
  const { t } = useTranslation(messages);
  const styles = useMemo(() => createStyles(theme), [theme]);
  const agentId = useSourceAgentId(workspaceId);
  if (!agentId) {
    return (
      <View style={[styles.root, styles.center]}>
        <Text style={styles.muted}>{t("noAgent")}</Text>
      </View>
    );
  }
  return <SideChat key={agentId} agentId={agentId} theme={theme} />;
}

function SideChat({ agentId, theme }: { agentId: string; theme: Theme }) {
  const { t } = useTranslation(messages);
  const styles = useMemo(() => createStyles(theme), [theme]);
  const paseo = usePaseo();
  const toast = useToast();
  const ask = useRpc(askBtw);
  const root = useRef<View>(null);
  const keyboardInset = useKeyboardInset(root);
  const source = useAgent(agentId, (agent) => ({
    title: agent.title,
    cwd: agent.cwd,
    provider: agent.provider,
    model: agent.model,
  }));
  const { threads, failed, reload } = useThreads(agentId);
  const selection = useSelection(agentId);
  const [sending, setSending] = useState(false);
  const [switchingModel, setSwitchingModel] = useState(false);

  const showError = (error: unknown) =>
    toast.error(error instanceof Error ? error.message : String(error));

  const current = selection.thread ?? (threads ? (latestThreadId(threads) ?? NEW_THREAD) : null);
  const thread = threads?.find(({ id }) => id === current);

  const { providers, ...catalog } = useProviderModels(source?.cwd);
  const choice = useModelChoice(agentId);
  const [choosingModel, setChoosingModel] = useState(false);
  const model = thread ?? choice ?? source ?? undefined;
  const modelLabel = findModel(providers, model)?.label ?? model?.model ?? t("model.title");

  // 会话信息还没加载时，既不知道它用什么模型，也不能判断换模型该原地换还是新开。
  const known = current === NEW_THREAD || thread !== undefined;
  const creating = useCreating(agentId);
  const locked =
    !known || sending || switchingModel || creating || Boolean(selection.pending);

  const onChooseModel = async (next: ModelChoice | undefined) => {
    if (locked) return;
    // 同一 provider 内原地切换并保留对话；其他 provider 读不到这段对话，只能新开会话。
    if (thread && next?.provider === thread.provider) {
      setSwitchingModel(true);
      // 没有明确选中时面板显示最近问过的旁问；先选中它，免得别处提问后跳到另一个。
      select(agentId, { thread: thread.id });
      try {
        const notice = await switchModel(paseo, thread.id, next);
        if (notice) toast.show(notice);
      } catch (error) {
        showError(error);
      } finally {
        setSwitchingModel(false);
      }
      return;
    }
    const moved = !thread || moveDraft(draftKey(agentId, thread.id), draftKey(agentId, NEW_THREAD));
    if (!moved) return toast.error(t("model.unsent"));
    chooseModel(agentId, next);
    if (thread) select(agentId, { thread: NEW_THREAD });
  };

  const onAsk = async (question: string, attachments: Attachment[] = []) => {
    if (!current || locked) return false;
    setSending(true);
    try {
      await submitQuestion(ask, { agentId, thread: current, question, attachments });
      return true;
    } catch (error) {
      showError(error);
      return false;
    } finally {
      setSending(false);
    }
  };
  const onClose = (id: string) => {
    // 归档事件稍后才到，这里直接选中剩余会话，避免短暂跳回刚关闭的那个。
    const rest = (threads ?? []).filter((thread) => thread.id !== id);
    if (id === current) select(agentId, { thread: latestThreadId(rest) ?? NEW_THREAD });
    paseo.agents.ref(id).archive().catch(showError);
  };

  // Android 上 AgentChat 会自己让出键盘，只需移动输入框；iOS 则整体上移。
  const android = Platform.OS === "android";
  const chatId = current === NEW_THREAD ? null : current;
  return (
    <View ref={root} style={[styles.root, android ? null : { paddingBottom: keyboardInset }]}>
      <ThreadTabs
        current={current}
        threads={threads ?? []}
        theme={theme}
        canAdd={!creating}
        onSelect={(thread) => select(agentId, { thread })}
        onClose={onClose}
      />
      <Text numberOfLines={1} style={styles.source}>
        {t("source", { title: source?.title ?? t("untitled") })}
      </Text>
      <View style={[styles.body, android && !chatId ? { paddingBottom: keyboardInset } : null]}>
        {failed ? (
          <View style={styles.failed}>
            <Text style={styles.muted}>{t("loadFailed")}</Text>
            <Pressable accessibilityRole="button" onPress={reload} style={styles.suggestion}>
              <Text style={styles.suggestionText}>{t("retry")}</Text>
            </Pressable>
          </View>
        ) : null}
        {current === null && !failed ? <Loading /> : null}
        {current === NEW_THREAD && selection.pending ? (
          <Pending question={selection.pending} theme={theme} />
        ) : null}
        {current === NEW_THREAD && !selection.pending ? (
          <Empty theme={theme} onAsk={(question) => void onAsk(question)} />
        ) : null}
        {chatId ? <AgentChat key={chatId} agentId={chatId} composer={false} /> : null}
      </View>
      <View style={[styles.composer, android ? { bottom: keyboardInset } : null]}>
        <AskBox
          theme={theme}
          draftKey={selection.draft ?? draftKey(agentId, current ?? "")}
          editable={current !== null}
          running={thread?.running ?? false}
          busy={locked}
          modelButton={
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`${t("model.title")}: ${modelLabel}`}
              disabled={locked}
              hitSlop={8}
              onPress={() => setChoosingModel(true)}
              style={styles.model}
            >
              <Text numberOfLines={1} style={styles.modelText}>
                {modelLabel}
              </Text>
              <Icon name="ChevronDown" size={14} color={theme.colors.foregroundMuted} />
            </Pressable>
          }
          onAsk={onAsk}
          onStop={() => {
            if (current) paseo.agents.ref(current).cancel().catch(showError);
          }}
        />
      </View>
      <ModelPicker
        open={choosingModel}
        theme={theme}
        providers={providers}
        loading={catalog.loading}
        failed={catalog.failed}
        current={model}
        following={thread ? null : !choice}
        threadProvider={thread?.provider}
        onClose={() => setChoosingModel(false)}
        onChoose={(next) => {
          setChoosingModel(false);
          void onChooseModel(next);
        }}
      />
    </View>
  );
}

function ThreadTabs({
  current,
  threads,
  theme,
  canAdd,
  onSelect,
  onClose,
}: {
  current: string | null;
  threads: Thread[];
  theme: Theme;
  canAdd: boolean;
  onSelect(thread: string): void;
  onClose(id: string): void;
}) {
  const { t } = useTranslation(messages);
  const styles = useMemo(() => createStyles(theme), [theme]);
  const scroller = useRef<NativeScrollView>(null);
  const offsets = useRef(new Map<string, number>());
  const reveal = (id: string | null) => {
    const x = id === null ? undefined : offsets.current.get(id);
    if (x !== undefined) scroller.current?.scrollTo({ x: Math.max(0, x - 8), animated: true });
  };
  // 只在切换会话时滚动，用户手动滚动后不抢回。
  useEffect(() => reveal(current), [current]);
  // 新标签和改名会改变位置，布局完成后再对齐一次当前标签。
  const onTabLayout = (id: string, x: number) => {
    offsets.current.set(id, x);
    if (id === current) reveal(id);
  };
  return (
    <View style={styles.header}>
      <ScrollView
        ref={scroller}
        horizontal
        showsHorizontalScrollIndicator={false}
        style={{ flex: 1 }}
        contentContainerStyle={styles.tabs}
      >
        {threads.map((thread) => {
          const active = thread.id === current;
          return (
            <View
              key={thread.id}
              onLayout={(event) => onTabLayout(thread.id, event.nativeEvent.layout.x)}
              style={[styles.tab, active ? styles.tabActive : null]}
            >
              <Pressable
                accessibilityRole="tab"
                accessibilityState={{ selected: active }}
                onPress={() => onSelect(thread.id)}
                style={styles.tabLabel}
              >
                {thread.running ? <View style={styles.dot} /> : null}
                <Text numberOfLines={1} style={active ? styles.tabTextActive : styles.tabText}>
                  {thread.title || t("untitled")}
                </Text>
              </Pressable>
              {active ? (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={t("close")}
                  hitSlop={8}
                  onPress={() => onClose(thread.id)}
                >
                  <Icon name="X" size={13} color={theme.colors.foregroundMuted} />
                </Pressable>
              ) : null}
            </View>
          );
        })}
        {current === NEW_THREAD ? (
          <View
            onLayout={(event) => onTabLayout(NEW_THREAD, event.nativeEvent.layout.x)}
            style={[styles.tab, styles.tabActive]}
          >
            <Text style={styles.tabTextActive}>{t("draft")}</Text>
          </View>
        ) : null}
      </ScrollView>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={t("new")}
        disabled={!canAdd}
        hitSlop={8}
        onPress={() => onSelect(NEW_THREAD)}
        style={[styles.add, canAdd ? null : { opacity: 0.4 }]}
      >
        <Icon name="Plus" size={18} color={theme.colors.foreground} />
      </Pressable>
    </View>
  );
}

function Empty({ theme, onAsk }: { theme: Theme; onAsk(question: string): void }) {
  const { t } = useTranslation(messages);
  const styles = useMemo(() => createStyles(theme), [theme]);
  return (
    <View style={[styles.center, { flex: 1 }]}>
      <Text style={styles.heading}>{t("empty.heading")}</Text>
      <Text style={styles.emptyBody}>{t("empty.body")}</Text>
      <View style={styles.suggestions}>
        {SUGGESTIONS.map((key) => (
          <Pressable
            key={key}
            accessibilityRole="button"
            onPress={() => onAsk(t(key))}
            style={styles.suggestion}
          >
            <Text style={styles.suggestionText}>{t(key)}</Text>
          </Pressable>
        ))}
      </View>
    </View>
  );
}

function Pending({ question, theme }: { question: string; theme: Theme }) {
  const styles = useMemo(() => createStyles(theme), [theme]);
  return (
    <View style={{ flex: 1, padding: 16 }}>
      <Text style={styles.pending}>{question}</Text>
      <Loading />
    </View>
  );
}

function createStyles(theme: Theme) {
  const { colors, fontSize } = theme;
  const small = fontSize?.sm ?? 12;
  const base = fontSize?.base ?? 14;
  return {
    root: { flex: 1, backgroundColor: colors.surface0 },
    center: { alignItems: "center", justifyContent: "center", padding: 24, gap: 8 },
    failed: { alignItems: "center", gap: 8, padding: 16 },
    muted: { color: colors.foregroundMuted, fontSize: base, textAlign: "center" },
    header: {
      flexDirection: "row",
      alignItems: "center",
      borderBottomWidth: 1,
      borderBottomColor: colors.border,
    },
    tabs: { alignItems: "center", gap: 4, paddingHorizontal: 8, paddingVertical: 6 },
    tab: {
      flexDirection: "row",
      alignItems: "center",
      gap: 6,
      maxWidth: 180,
      paddingHorizontal: 10,
      paddingVertical: 5,
      borderRadius: 6,
    },
    tabActive: { backgroundColor: colors.surface2 },
    tabLabel: { flexDirection: "row", alignItems: "center", gap: 6, flexShrink: 1 },
    tabText: { color: colors.foregroundMuted, fontSize: small, flexShrink: 1 },
    tabTextActive: { color: colors.foreground, fontSize: small, flexShrink: 1 },
    dot: { width: 6, height: 6, borderRadius: 3, backgroundColor: colors.accent },
    add: { padding: 10 },
    source: {
      color: colors.foregroundMuted,
      fontSize: small,
      paddingHorizontal: 12,
      paddingTop: 8,
    },
    body: { flex: 1, minHeight: 0 },
    model: { flexDirection: "row", alignItems: "center", gap: 4, flexShrink: 1 },
    modelText: { color: colors.foregroundMuted, fontSize: small, flexShrink: 1 },
    composer: { paddingHorizontal: 12, paddingBottom: 12, paddingTop: 4 },
    heading: { color: colors.foreground, fontSize: fontSize?.lg ?? 16, fontWeight: "600" },
    emptyBody: {
      color: colors.foregroundMuted,
      fontSize: base,
      lineHeight: 20,
      maxWidth: 320,
      textAlign: "center",
    },
    suggestions: { gap: 8, marginTop: 12, alignItems: "center" },
    suggestion: {
      paddingHorizontal: 14,
      paddingVertical: 8,
      borderRadius: 16,
      borderWidth: 1,
      borderColor: colors.border,
    },
    suggestionText: { color: colors.foreground, fontSize: base },
    pending: {
      alignSelf: "flex-end",
      maxWidth: "90%",
      padding: 12,
      borderRadius: 14,
      overflow: "hidden",
      color: colors.foreground,
      backgroundColor: colors.surface2,
      fontSize: base,
    },
  } as const;
}
