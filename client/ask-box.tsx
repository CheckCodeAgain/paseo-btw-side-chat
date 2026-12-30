import { type PluginSurfaceProps, useTranslation } from "@getpaseo/plugin/client";
import { Icon, TextInput } from "@getpaseo/plugin/client/ui";
import { useMemo, useState } from "react";
import {
  type NativeSyntheticEvent,
  Platform,
  Pressable,
  type TextInputKeyPressEventData,
  View,
} from "react-native";
import { messages } from "./messages";

type Theme = PluginSurfaceProps["theme"];
type WebKeyEvent = { shiftKey?: boolean; isComposing?: boolean; keyCode?: number };

const MIN_HEIGHT = 20;
const MAX_HEIGHT = 140;

export function AskBox({
  theme,
  running,
  busy,
  onAsk,
  onStop,
}: {
  theme: Theme;
  running: boolean;
  busy: boolean;
  /** 返回 false 表示没有发出，保留输入内容。 */
  onAsk(question: string): Promise<boolean>;
  onStop(): void;
}) {
  const { t } = useTranslation(messages);
  const [text, setText] = useState("");
  const [height, setHeight] = useState(MIN_HEIGHT);
  const styles = useMemo(() => createStyles(theme), [theme]);
  const question = text.trim();
  const showStop = running && !question;
  const disabled = !showStop && (!question || busy);

  const submit = async () => {
    if (!question || busy) return;
    setText("");
    setHeight(MIN_HEIGHT);
    if (!(await onAsk(question))) setText((current) => current || text);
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
      <TextInput
        multiline
        value={text}
        onChangeText={setText}
        onKeyPress={onKeyPress}
        onContentSizeChange={(event) =>
          setHeight(Math.min(MAX_HEIGHT, Math.max(MIN_HEIGHT, event.nativeEvent.contentSize.height)))
        }
        placeholder={t("placeholder")}
        placeholderTextColor={theme.colors.foregroundMuted}
        accessibilityLabel={t("placeholder")}
        style={[styles.input, { height }]}
      />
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
  );
}

function createStyles(theme: Theme) {
  return {
    box: {
      flexDirection: "row",
      alignItems: "flex-end",
      gap: 8,
      paddingVertical: 8,
      paddingLeft: 14,
      paddingRight: 8,
      borderRadius: 20,
      borderWidth: 1,
      borderColor: theme.colors.border,
      backgroundColor: theme.colors.surface1,
    },
    input: {
      flex: 1,
      marginVertical: 5,
      padding: 0,
      outlineWidth: 0,
      color: theme.colors.foreground,
      fontSize: theme.fontSize?.base ?? 14,
      lineHeight: 20,
      textAlignVertical: "top",
    },
    button: {
      width: 30,
      height: 30,
      borderRadius: 15,
      alignItems: "center",
      justifyContent: "center",
      backgroundColor: theme.colors.accent,
    },
    disabled: { opacity: 0.4 },
  } as const;
}
