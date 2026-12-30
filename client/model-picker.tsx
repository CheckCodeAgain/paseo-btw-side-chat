import { type PluginSurfaceProps, usePaseo, useTranslation } from "@getpaseo/plugin/client";
import { Icon, Loading, Modal, ProviderIcon } from "@getpaseo/plugin/client/ui";
import { useQuery } from "@tanstack/react-query";
import { useMemo } from "react";
import { Pressable, Text, View } from "react-native";
import { type ModelChoice, SUPPORTED_PROVIDERS } from "../shared/btw";
import { messages } from "./messages";

type Theme = PluginSurfaceProps["theme"];

type Option = { id: string; label: string };
type Model = Option & { thinking: Option[]; defaultThinking?: string; legacy: boolean };
export type ProviderModels = { provider: string; label: string; models: Model[] };

/** 当前主机上可用于旁问的 provider 及其模型；loading 表示还有 provider 没加载完。 */
export function useProviderModels(cwd: string | null | undefined) {
  const paseo = usePaseo();
  const { data, isError } = useQuery({
    queryKey: ["btw", "models", cwd],
    enabled: Boolean(cwd),
    staleTime: 60_000,
    // 目录第一次用到时，模型列表由守护进程在后台加载。
    refetchInterval: ({ state }) => (state.data?.loading ? 1000 : false),
    queryFn: async (): Promise<{ loading: boolean; providers: ProviderModels[] }> => {
      const { entries } = await paseo.providers.snapshot({ cwd: cwd ?? undefined });
      const supported = entries.filter(
        ({ enabled, provider, extends: base }) =>
          enabled && (SUPPORTED_PROVIDERS as readonly string[]).includes(base ?? provider),
      );
      const providers = supported
        .filter(({ status }) => status === "ready")
        .map(({ provider, label, models = [] }) => ({
          provider,
          label: label ?? provider,
          models: models
            .filter((model) => model.isSelectable !== false)
            .map((model) => ({
              id: model.id,
              label: model.label,
              thinking: (model.thinkingOptions ?? []).map(({ id, label: name }) => ({
                id,
                label: name,
              })),
              defaultThinking: model.defaultThinkingOptionId,
              legacy: model.legacy === true,
            }))
            .sort((a, b) => Number(a.legacy) - Number(b.legacy)),
        }))
        .filter(({ models }) => models.length > 0);
      return { loading: supported.some(({ status }) => status === "loading"), providers };
    },
  });
  return { providers: data?.providers, loading: !data || data.loading, failed: isError };
}

export function findModel(
  providers: readonly ProviderModels[] | undefined,
  choice: { provider: string; model: string | null } | undefined,
): Model | undefined {
  return providers
    ?.find(({ provider }) => provider === choice?.provider)
    ?.models.find(({ id }) => id === choice?.model);
}

export function ModelPicker({
  open,
  theme,
  providers,
  loading,
  failed,
  current,
  following,
  threadProvider,
  onClose,
  onChoose,
}: {
  open: boolean;
  theme: Theme;
  providers: ProviderModels[] | undefined;
  loading: boolean;
  failed: boolean;
  current: { provider: string; model: string | null; thinkingOptionId?: string | null } | undefined;
  /** 草稿是否正在跟随主会话；已有会话传 null，此时不提供该选项。 */
  following: boolean | null;
  /** 已有会话的 provider；选其他 provider 会新开会话。 */
  threadProvider?: string;
  onClose(): void;
  onChoose(choice: ModelChoice | undefined): void;
}) {
  const { t } = useTranslation(messages);
  const styles = useMemo(() => createStyles(theme), [theme]);
  const model = findModel(providers, current);
  // 没有指定思考强度时，生效的是模型默认值。
  const thinkingId = current?.thinkingOptionId ?? model?.defaultThinking;
  return (
    <Modal title={t("model.title")} open={open} onOpenChange={(next) => (next ? null : onClose())}>
      <Modal.Content contentContainerStyle={{ padding: 16, gap: 4 }}>
        {failed ? <Text style={styles.muted}>{t("model.failed")}</Text> : null}
        {loading && !failed ? <Loading /> : null}
        {current && model && model.thinking.length > 0 && !following ? (
          <View style={styles.section}>
            <Text style={styles.heading}>{t("model.thinking", { model: model.label })}</Text>
            <View style={styles.chips}>
              {model.thinking.map((option) => {
                const active = option.id === thinkingId;
                return (
                  <Pressable
                    key={option.id}
                    accessibilityRole="button"
                    accessibilityState={{ selected: active }}
                    onPress={() =>
                      onChoose({
                        provider: current.provider,
                        model: model.id,
                        thinkingOptionId: option.id,
                      })
                    }
                    style={[styles.chip, active ? styles.chipActive : null]}
                  >
                    <Text style={styles.label}>{option.label}</Text>
                  </Pressable>
                );
              })}
            </View>
          </View>
        ) : null}
        {following === null ? null : (
          <Row
            label={t("model.follow")}
            selected={following}
            theme={theme}
            onPress={() => onChoose(undefined)}
          />
        )}
        {providers?.map(({ provider, label, models }) => (
          <View key={provider} style={styles.section}>
            <View style={styles.provider}>
              <ProviderIcon provider={provider} size={14} color={theme.colors.foregroundMuted} />
              <Text style={styles.heading}>{label}</Text>
              {threadProvider && threadProvider !== provider ? (
                <Text style={styles.muted}>{t("model.startsNew")}</Text>
              ) : null}
            </View>
            {models.map((option) => (
              <Row
                key={option.id}
                label={option.label}
                selected={
                  !following && current?.provider === provider && current.model === option.id
                }
                theme={theme}
                onPress={() =>
                  onChoose({
                    provider,
                    model: option.id,
                    thinkingOptionId: option.defaultThinking,
                  })
                }
              />
            ))}
          </View>
        ))}
      </Modal.Content>
    </Modal>
  );
}

function Row({
  label,
  selected,
  theme,
  onPress,
}: {
  label: string;
  selected: boolean;
  theme: Theme;
  onPress(): void;
}) {
  const styles = useMemo(() => createStyles(theme), [theme]);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ selected }}
      onPress={onPress}
      style={[styles.row, selected ? styles.rowActive : null]}
    >
      <Text numberOfLines={1} style={[styles.label, { flex: 1 }]}>
        {label}
      </Text>
      {selected ? <Icon name="Check" size={16} color={theme.colors.accent} /> : null}
    </Pressable>
  );
}

function createStyles(theme: Theme) {
  const { colors, fontSize } = theme;
  const small = fontSize?.sm ?? 12;
  return {
    section: { gap: 4, paddingTop: 8 },
    provider: { flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: 8 },
    heading: { color: colors.foregroundMuted, fontSize: small, fontWeight: "600" },
    muted: { color: colors.foregroundMuted, fontSize: small },
    chips: { flexDirection: "row", flexWrap: "wrap", gap: 6, paddingVertical: 4 },
    chip: {
      paddingHorizontal: 12,
      paddingVertical: 6,
      borderRadius: 14,
      borderWidth: 1,
      borderColor: colors.border,
    },
    chipActive: { borderColor: colors.accent, backgroundColor: colors.surface2 },
    row: {
      flexDirection: "row",
      alignItems: "center",
      gap: 8,
      minHeight: 40,
      paddingHorizontal: 8,
      borderRadius: 8,
    },
    rowActive: { backgroundColor: colors.surface2 },
    label: { color: colors.foreground, fontSize: fontSize?.base ?? 14 },
  } as const;
}
