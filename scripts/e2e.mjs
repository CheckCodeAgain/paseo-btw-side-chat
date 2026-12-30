// 用真实 provider 验证已安装的插件，会消耗少量额度。
//   npm run test:e2e                 全部
//   npm run test:e2e -- claude codex 只测指定的 provider
// 环境变量：BTW_PLUGIN_ID（插件的运行 ID）、BTW_MODEL_CLAUDE 等（指定模型）、PASEO_URL。
import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { answer, cleanUp, connect, files, onInterrupt } from "./lib.mjs";

const MODES = { claude: "default", codex: "auto", antigravity: "default" };
const only = process.argv.slice(2);
const providers = Object.keys(MODES).filter((name) => only.length === 0 || only.includes(name));

const { paseo, ask } = await connect();
const cwd = await mkdtemp(join(tmpdir(), "btw-e2e-"));
await writeFile(join(cwd, "config.ts"), "export const PAGE_SIZE = 37;\n");
const { entries } = await paseo.providers.waitForReady({ cwd });
const mains = [];
async function tidy() {
  await cleanUp(paseo, mains.splice(0));
  await rm(cwd, { recursive: true, force: true });
}
onInterrupt(tidy);
let failures = 0;

function check(provider, name, passed, detail) {
  if (!passed) failures += 1;
  console.log(`${passed ? "✓" : "✗"} ${provider}: ${name}${passed ? "" : `\n    ${detail}`}`);
}

function modelsOf(provider) {
  const { models = [] } = entries.find((entry) => entry.provider === provider) ?? {};
  const usable = models.filter((model) => model.isSelectable !== false && !model.legacy);
  const preferred = process.env[`BTW_MODEL_${provider.toUpperCase()}`];
  const first =
    usable.find(({ id }) => id === preferred) ?? usable.find((model) => model.isDefault) ?? usable[0];
  return { first, others: usable.filter((model) => model.id !== first?.id) };
}

/** 切换到第一个当前账号能用的模型；需要另外付费的模型跳过。 */
async function switchModel(handle, provider, models) {
  for (const model of models) {
    try {
      await handle.applyConfig(
        { model: model.id, thinkingOptionId: model.defaultThinkingOptionId },
        { expectedProvider: provider },
      );
      return model;
    } catch (error) {
      if (!/credits are required/i.test(error.message)) throw error;
      console.log(`  跳过 ${model.id}：${error.message}`);
    }
  }
}

async function startMain(provider, model) {
  const main = await paseo.agents.create({
    cwd,
    background: true,
    title: "btw e2e",
    config: { provider: `${provider}/${model.id}`, modeId: MODES[provider] },
  });
  mains.push(main);
  await main.run("Remember the code word WHALE-42. Reply only with: ok", { timeoutMs: 90_000 });
  return main;
}

async function testProvider(provider) {
  const { first, others } = modelsOf(provider);
  if (!first) return check(provider, "可用", false, "没有可用模型");
  const main = await startMain(provider, first);
  const asked = async (input) => {
    const thread = await ask({ agentId: main.id, ...input });
    return { thread, reply: await answer(paseo, thread) };
  };
  const expectReply = (name, reply, pattern) => check(provider, name, pattern.test(reply), reply);

  const conversation = async () => {
    const { thread, reply } = await asked({
      question: "What is the code word, and what is PAGE_SIZE in config.ts? Then create a file proof.txt.",
    });
    expectReply("了解主会话并能读取文件", reply, /WHALE-42[\s\S]*37|37[\s\S]*WHALE-42/);
    await main.run("The code word is now FOX-7. Reply only with: ok", { timeoutMs: 90_000 });
    const followUp = await asked({
      thread,
      question: "What is the current code word? And which file did I ask you about before?",
    });
    expectReply("记得前文并同步主会话新进展", followUp.reply, /FOX-7[\s\S]*config|config[\s\S]*FOX-7/i);
    const handle = paseo.agents.ref(thread);
    const second = await switchModel(handle, provider, others);
    if (!second) return check(provider, "切换模型", false, "没有可切换的模型");
    const switched = await asked({ thread, question: "Which file did I ask you about at the start?" });
    await handle.refresh();
    check(
      provider,
      `切换到 ${second.id} 后保留对话`,
      switched.thread === thread && handle.model === second.id && /config/i.test(switched.reply),
      `${handle.model}: ${switched.reply}`,
    );
  };
  const image = async () => {
    const { reply } = await asked({
      question: "Which color is the left half of the attached image, and which is the right half?",
      attachments: [files.image],
    });
    expectReply("看懂图片", reply, /red[\s\S]*blue/i);
  };
  const documents = async () => {
    const { reply } = await asked({
      question: "Each attached file contains a code word. List both code words.",
      attachments: [files.text, files.pdf],
    });
    expectReply("读取文本附件", reply, /KIWI-31/);
    expectReply("读取 PDF 附件", reply, /PAPAYA-77/);
  };
  // 各项互不影响，一项失败时其余照常完成。
  await Promise.all([
    run(provider, "对话", conversation),
    run(provider, "图片", image),
    run(provider, "文件", documents),
  ]);
}

/** 主会话用一家，旁问选另一家。 */
async function testOtherProvider(provider, other) {
  const main = await startMain(provider, modelsOf(provider).first);
  const { first } = modelsOf(other);
  const model = { provider: other, model: first.id };
  const thread = await ask({ agentId: main.id, question: "What is the code word?", model });
  const reply = await answer(paseo, thread);
  const handle = paseo.agents.ref(thread);
  await handle.refresh();
  check(`${provider} → ${other}`, "旁问使用另一家模型", handle.provider === other && /WHALE-42/.test(reply), reply);
  const again = await ask({ agentId: main.id, thread, question: "Repeat it." });
  check(`${provider} → ${other}`, "追问留在同一会话", again === thread, again);
}

function run(provider, name, task) {
  return task().catch((error) => check(provider, name, false, error.stack ?? String(error)));
}

try {
  await Promise.all([
    ...providers.map((provider) => run(provider, "启动", () => testProvider(provider))),
    ...providers
      .slice(0, providers.length > 1 ? undefined : 0)
      .map((provider, index) => {
        const other = providers[(index + 1) % providers.length];
        return run(`${provider} → ${other}`, "旁问", () => testOtherProvider(provider, other));
      }),
  ]);
  const written = (await readdir(cwd)).filter((name) => name !== "config.ts");
  check("全部", "没有写入工作区", written.length === 0, written.join(", "));
} finally {
  await tidy();
}
console.log(failures === 0 ? "\n全部通过" : `\n${failures} 项失败`);
process.exit(failures === 0 ? 0 : 1);
