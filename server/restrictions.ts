import type { PluginServerContext } from "@getpaseo/plugin/server";

type Paseo = PluginServerContext["paseo"];

/**
 * 旁问只读：能查看工作区文件来核实答案，不能修改文件或执行有副作用的命令。
 * toolPolicy 只能拒绝 provider 主动询问的操作，约束不住它自行放行的工具，
 * 所以只支持已逐个验证过的 provider，其余一律拒绝。
 */
const READ_ONLY: Record<string, { modeId: string; options?: Record<string, unknown> }> = {
  claude: {
    modeId: "default",
    options: {
      // 明确设为 false 才会让 Paseo 合并下面的 settings，而不是被 provider 默认配置里的 settings 覆盖。
      ultracode: false,
      extraArgs: {
        tools: "Read,Grep,Glob",
        "strict-mcp-config": null,
        // 用户的 Hook 能执行任意命令，旁问不应触发。
        settings: JSON.stringify({ disableAllHooks: true }),
      },
      // Paseo 和其他插件注入的 MCP 不受 strict-mcp-config 限制。
      disallowedTools: ["mcp__*"],
    },
  },
  // sandbox_mode 会覆盖 auto 模式自带的工作区写权限。
  codex: {
    modeId: "auto",
    options: { approval_policy: "never", sandbox_mode: "read-only", web_search: "disabled" },
  },
  antigravity: { modeId: "default" },
};

/** provider 可以是用户基于内置 provider 派生的实例，限制按其基础实现选取。 */
export async function readOnlyConfig(
  paseo: Paseo,
  { provider, model, cwd }: { provider: string; model: string | null; cwd: string },
) {
  const { entries } = await paseo.providers.snapshot({ cwd });
  const entry = entries.find((candidate) => candidate.provider === provider);
  const base = entry?.extends ?? provider;
  const readOnly = Object.hasOwn(READ_ONLY, base) ? READ_ONLY[base] : undefined;
  if (!entry || !readOnly) {
    throw new Error(
      `Side chats need a read-only agent, which is not supported for ${entry?.label ?? provider}`,
    );
  }
  const modelId = model ?? entry.models?.find((candidate) => candidate.isDefault)?.id;
  if (!modelId) throw new Error(`Choose a model for ${entry.label ?? provider} first`);
  return {
    provider: `${provider}/${modelId}`,
    ...readOnly,
    toolPolicy: {
      preapproved: [],
      unmatched: "deny" as const,
      denyMessage:
        "This is a read-only side chat, so this tool is unavailable. Answer from the conversation context and the files you can already read.",
    },
  };
}
