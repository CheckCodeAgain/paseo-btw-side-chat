import { type PluginSurfaceProps, useTranslation } from "@getpaseo/plugin/client";
import { Icon, ScrollView, TextInput, useToast } from "@getpaseo/plugin/client/ui";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import {
  Image,
  type TextInput as NativeTextInput,
  type NativeSyntheticEvent,
  Platform,
  Pressable,
  Text,
  type TextInputKeyPressEventData,
  View,
} from "react-native";
import { type Attachment, attachmentBytes } from "../shared/btw";
import { isImage, limitProblem, type PickedFile } from "./attachments";
import { attachToDraft, restoreDraft, takeDraft, updateDraft, useDraft } from "./drafts";
import { messages } from "./messages";
import { NativeFilePicker } from "./native-file-picker";
import { listenForPastedFiles, pickWebFiles } from "./web";

type Theme = PluginSurfaceProps["theme"];
type WebKeyEvent = { shiftKey?: boolean; isComposing?: boolean; keyCode?: number };

const MIN_HEIGHT = 20;
const MAX_HEIGHT = 140;

export function AskBox({
  theme,
  draftKey,
  editable,
  running,
  busy,
  modelButton,
  onAsk,
  onStop,
}: {
  theme: Theme;
  /** 切换旁问时换成对应的草稿；输入框本身不重建，以保留焦点和键盘。 */
  draftKey: string;
  /** 选中的旁问还没确定时不能输入。 */
  editable: boolean;
  running: boolean;
  busy: boolean;
  modelButton: ReactNode;
  /** 返回 false 表示没有发出，保留输入内容。 */
  onAsk(question: string, attachments: Attachment[]): Promise<boolean>;
  onStop(): void;
}) {
  const { t } = useTranslation(messages);
  const toast = useToast();
  const { text, attachments, reading } = useDraft(draftKey);
  /** 手机上打开文件选择器时的草稿；选完时面板可能已经换到别的旁问。 */
  const [pickingFor, setPickingFor] = useState<string | null>(null);
  const [height, setHeight] = useState(MIN_HEIGHT);
  const input = useRef<NativeTextInput>(null);
  const styles = useMemo(() => createStyles(theme), [theme]);
  const question = text.trim();
  const showStop = running && !question && attachments.length === 0;
  const disabled = !showStop && (!question || busy || reading);

  const attach = async (files: PickedFile[] | Promise<PickedFile[]>, target = draftKey) => {
    try {
      const problem = await attachToDraft(target, files);
      if (problem) toast.error(t(`attach.${problem}`));
    } catch {
      toast.error(t("attach.failed"));
    }
  };
  // 监听只注册一次，回调始终对应当前草稿。
  const latestAttach = useRef(attach);
  latestAttach.current = attach;
  useEffect(() => {
    if (Platform.OS !== "web" || !input.current) return;
    return listenForPastedFiles(input.current, (files) => void latestAttach.current(files));
  }, []);

  const submit = async () => {
    if (!question || busy || reading) return;
    const problem = limitProblem(attachments.map(attachmentBytes));
    if (problem) return toast.error(t(`attach.${problem}`));
    const draft = takeDraft(draftKey);
    if (!(await onAsk(question, attachments))) restoreDraft(draftKey, draft);
  };

  const onKeyPress = (event: NativeSyntheticEvent<TextInputKeyPressEventData>) => {
    if (Platform.OS !== "web" || event.nativeEvent.key !== "Enter") return;
    const { shiftKey, isComposing, keyCode } = event.nativeEvent as WebKeyEvent;
    // 输入法选词时的回车不能当作发送；部分浏览器只用 keyCode 229 表示。
    if (shiftKey || isComposing || keyCode === 229) return;
    event.preventDefault();
    void submit();
  };

  return (
    <View style={styles.box}>
      {attachments.length > 0 ? (
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          style={{ flexGrow: 0 }}
          contentContainerStyle={{ gap: 8 }}
        >
          {attachments.map((attachment, index) => (
            <AttachmentChip
              // 附件没有稳定标识，同名文件可以重复添加。
              key={`${index}-${attachment.name}`}
              attachment={attachment}
              theme={theme}
              onRemove={() =>
                updateDraft(draftKey, {
                  attachments: attachments.filter((_, other) => other !== index),
                })
              }
            />
          ))}
        </ScrollView>
      ) : null}
      <TextInput
        ref={input}
        multiline
        editable={editable}
        value={text}
        onChangeText={(value) => updateDraft(draftKey, { text: value })}
        onKeyPress={onKeyPress}
        onContentSizeChange={(event) =>
          setHeight(Math.min(MAX_HEIGHT, Math.max(MIN_HEIGHT, event.nativeEvent.contentSize.height)))
        }
        placeholder={t("placeholder")}
        placeholderTextColor={theme.colors.foregroundMuted}
        accessibilityLabel={t("placeholder")}
        style={[styles.input, { height: text ? height : MIN_HEIGHT }]}
      />
      <View style={styles.actions}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t("attach.title")}
          // 提交期间草稿会换位置，此时打开的选择器选完后找不到它。
          disabled={!editable || busy}
          hitSlop={8}
          onPress={() => {
            if (Platform.OS === "web") pickWebFiles((files) => void attach(files));
            else setPickingFor(draftKey);
          }}
        >
          <Icon name="Paperclip" size={18} color={theme.colors.foregroundMuted} />
        </Pressable>
        <View style={{ flex: 1, flexDirection: "row" }}>{modelButton}</View>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={showStop ? t("stop") : t("send")}
          disabled={disabled}
          hitSlop={6}
          onPress={showStop ? onStop : () => void submit()}
          style={[styles.button, disabled ? styles.disabled : null]}
        >
          <Icon
            name={showStop ? "Square" : "ArrowUp"}
            size={showStop ? 12 : 16}
            color={theme.colors.accentForeground}
          />
        </Pressable>
      </View>
      {Platform.OS === "web" ? null : (
        <NativeFilePicker
          open={pickingFor !== null}
          theme={theme}
          onClose={() => setPickingFor(null)}
          onPick={(files) => {
            setPickingFor(null);
            if (pickingFor !== null) void attach(files, pickingFor);
          }}
        />
      )}
    </View>
  );
}

function AttachmentChip({
  attachment,
  theme,
  onRemove,
}: {
  attachment: Attachment;
  theme: Theme;
  onRemove(): void;
}) {
  const { t } = useTranslation(messages);
  const styles = useMemo(() => createStyles(theme), [theme]);
  return (
    <View style={styles.chip}>
      {isImage(attachment) ? (
        <Image
          accessibilityLabel={attachment.name}
          source={{ uri: `data:${attachment.mimeType};base64,${attachment.data}` }}
          style={styles.thumbnail}
        />
      ) : (
        <Icon name="FileText" size={16} color={theme.colors.foregroundMuted} />
      )}
      <Text numberOfLines={1} style={styles.chipText}>
        {attachment.name}
      </Text>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={t("attach.remove", { name: attachment.name })}
        hitSlop={8}
        onPress={onRemove}
      >
        <Icon name="X" size={13} color={theme.colors.foregroundMuted} />
      </Pressable>
    </View>
  );
}

function createStyles(theme: Theme) {
  return {
    box: {
      gap: 8,
      padding: 10,
      borderRadius: 16,
      borderWidth: 1,
      borderColor: theme.colors.border,
      backgroundColor: theme.colors.surface1,
    },
    input: {
      marginTop: 2,
      marginHorizontal: 4,
      padding: 0,
      outlineWidth: 0,
      color: theme.colors.foreground,
      fontSize: theme.fontSize?.base ?? 14,
      lineHeight: 20,
      textAlignVertical: "top",
    },
    actions: { flexDirection: "row", alignItems: "center", gap: 10, paddingLeft: 4 },
    button: {
      width: 30,
      height: 30,
      borderRadius: 15,
      alignItems: "center",
      justifyContent: "center",
      backgroundColor: theme.colors.accent,
    },
    disabled: { opacity: 0.4 },
    chip: {
      flexDirection: "row",
      alignItems: "center",
      gap: 6,
      maxWidth: 180,
      padding: 6,
      borderRadius: 8,
      backgroundColor: theme.colors.surface2,
    },
    chipText: {
      flexShrink: 1,
      color: theme.colors.foreground,
      fontSize: theme.fontSize?.sm ?? 12,
    },
    thumbnail: { width: 32, height: 32, borderRadius: 4 },
  } as const;
}
