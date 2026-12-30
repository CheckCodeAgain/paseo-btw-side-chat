import { isAbsolute, relative } from "node:path";
import type { AgentPermissionRequest } from "@getpaseo/plugin";
import type { PluginAgentPermissionDecision, PluginServerContext } from "@getpaseo/plugin/server";
import type { SUPPORTED_PROVIDERS } from "../shared/btw";
import { uploadDirFor } from "./attachments";

type Paseo = PluginServerContext["paseo"];

/**
 * 旁问只读：能查看工作区文件来核实答案，不能修改文件或执行有副作用的命令。
 * toolPolicy 只能拒绝 provider 主动询问的操作，约束不住它自行放行的工具，
 * 所以只支持已逐个验证过的 provider，其余一律拒绝。
 */
type ReadOnly = { modeId: string; options?: Record<string, unknown>; asksPlugin?: boolean };

/** 记录旁问属于哪个主会话、附件存在哪个子目录，供权限钩子识别；钩子拿不到 labels。 */
export const SOURCE_KEY = "btw.source";
export const UPLOADS_KEY = "btw.uploads";

const DENY_MESSAGE =
  "This is a read-only side chat, so this tool is unavailable. Answer from the conversation context and the files you can already read.";

const READ_ONLY: Record<(typeof SUPPORTED_PROVIDERS)[number], ReadOnly> = {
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
  // 读工作区外的附件要申请权限，toolPolicy 无法按路径放行，改由 decidePermission 答复。
  antigravity: { modeId: "default", asksPlugin: true },
};

function isSupported(provider: string): provider is keyof typeof READ_ONLY {
  return Object.hasOwn(READ_ONLY, provider);
}

/** 该 provider 的目录信息和只读限制；派生实例按其基础实现选取，不支持时没有 readOnly。 */
async function lookUp(paseo: Paseo, provider: string, cwd: string, needsModels = false) {
  const find = ({ entries }: Awaited<ReturnType<typeof paseo.providers.snapshot>>) =>
    entries.find((candidate) => candidate.provider === provider);
  let entry = find(await paseo.providers.snapshot({ cwd }));
  // 目录第一次用到时，模型列表还在后台加载；只有需要默认模型时才值得等。
  if (needsModels && entry?.status === "loading") {
    entry = find(await paseo.providers.waitForReady({ cwd }));
  }
  const base = entry?.extends ?? provider;
  return { entry, base, readOnly: entry && isSupported(base) ? READ_ONLY[base] : undefined };
}

type Restricted = {
  provider: string;
  currentModeId?: string | null;
  options?: Record<string, unknown> | null;
};

/**
 * 返回一个检查：会话创建时的只读配置是否还在。在 Paseo 其他入口切换 provider 或模式会丢掉它，
 * 切回原来的 provider 也不会恢复，所以要核对配置本身。
 * 查目录是异步的，检查本身是同步的，发送前可以对刚取得的状态立即核对。
 */
export async function readOnlyCheck(
  paseo: Paseo,
  provider: string,
  cwd: string,
): Promise<(agent: Restricted) => boolean> {
  const { readOnly } = await lookUp(paseo, provider, cwd);
  return (agent) =>
    readOnly !== undefined &&
    agent.provider === provider &&
    (agent.currentModeId ?? readOnly.modeId) === readOnly.modeId &&
    includes(agent.options ?? {}, readOnly.options ?? {});
}

/** 实际选项里还合并了用户给 provider 设的默认值，所以只要求包含我们设置的每一项。 */
function includes(actual: unknown, required: unknown): boolean {
  if (Array.isArray(required)) {
    return Array.isArray(actual) && required.every((item) => actual.includes(item));
  }
  if (typeof required !== "object" || required === null) return actual === required;
  if (typeof actual !== "object" || actual === null) return false;
  const values = actual as Record<string, unknown>;
  return Object.entries(required).every(
    ([key, value]) => key in values && includes(values[key], value),
  );
}

/** 新建旁问的配置；model 为空时用该 provider 的默认模型。 */
export async function readOnlyConfig(
  paseo: Paseo,
  {
    provider,
    model,
    cwd,
    uploadDir,
  }: { provider: string; model: string | null; cwd: string; uploadDir: string },
) {
  const { entry, base, readOnly } = await lookUp(paseo, provider, cwd, !model);
  if (!entry || !readOnly) {
    throw new Error(
      `Side chats need a read-only agent, which is not supported for ${entry?.label ?? provider}`,
    );
  }
  const modelId = model ?? entry.models?.find((candidate) => candidate.isDefault)?.id;
  if (!modelId) throw new Error(`Choose a model for ${entry.label ?? provider} first`);
  const config = {
    provider: `${provider}/${modelId}`,
    modeId: readOnly.modeId,
    options: {
      ...readOnly.options,
      // Claude 只能读工作区内的文件，附件存放目录要单独放行。
      ...(base === "claude" ? { additionalDirectories: [uploadDir] } : {}),
    },
    toolPolicy: {
      preapproved: [],
      unmatched: readOnly.asksPlugin ? ("ask" as const) : ("deny" as const),
      denyMessage: DENY_MESSAGE,
    },
  };
  return { base, config };
}

/**
 * 答复旁问的权限请求：只允许读取它自己的附件，其余全部拒绝。
 * 插件停用或出错时请求会停下来等用户决定，不会自动放行。
 */
export function decidePermission(
  metadata: Record<string, unknown>,
  { kind, mcp, detail }: AgentPermissionRequest,
  dataDir: string,
): PluginAgentPermissionDecision {
  const uploadDir = ownUploadDir(metadata, dataDir);
  if (!uploadDir) return undefined;
  const readsFile = kind === "tool" && !mcp && detail?.type === "read";
  if (readsFile && isInside(uploadDir, detail.filePath)) return { type: "allow" };
  return { type: "deny", message: DENY_MESSAGE };
}

/** 旁问自己的附件目录；普通 agent 和 v0.1.0 创建的旁问没有。 */
export function ownUploadDir(
  metadata: Record<string, unknown> | null | undefined,
  dataDir: string,
): string | undefined {
  const sourceId = metadata?.[SOURCE_KEY];
  const threadKey = metadata?.[UPLOADS_KEY];
  if (typeof sourceId !== "string" || typeof threadKey !== "string") return undefined;
  return uploadDirFor(dataDir, sourceId, threadKey);
}

function isInside(directory: string, path: string): boolean {
  const rest = relative(directory, path);
  return isAbsolute(path) && rest !== "" && !rest.startsWith("..") && !isAbsolute(rest);
}
