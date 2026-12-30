// 在已连接的安卓手机或模拟器上，用真实 App 验证旁问面板，会消耗少量额度。
//   npm run test:android                 三家模型都测
//   npm run test:android -- codex        只测指定的 provider
// 前提：手机装有 Paseo 且连着这台电脑的守护进程（模拟器经 adb reverse 访问 localhost:6767）。
// 环境变量：ANDROID_SERIAL（多台设备时指定）、ANDROID_HOME、BTW_PLUGIN_ID、BTW_MODEL_CLAUDE 等、
// BTW_SCREENSHOTS（截图目录，不设则不截图）。
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { messages } from "../client/messages.ts";
import { answer, cleanUp, connect, files, onInterrupt, pluginId, sideChats } from "./lib.mjs";

const MODES = { claude: "default", codex: "auto", antigravity: "default" };
const only = process.argv.slice(2);
const providers = Object.keys(MODES).filter((name) => only.length === 0 || only.includes(name));
const APP = "sh.paseo";
// 目录名和文件名都带随机串，不会碰到、也不会误选用户手机里的文件。
const RUN = randomBytes(4).toString("hex");
const PHONE_DIR = `/sdcard/Download/btw-test-${RUN}`;
const uploads = [files.image, files.pdf].map((file) => ({ ...file, name: `${RUN}-${file.name}` }));
const screenshots = process.env.BTW_SCREENSHOTS;

const sdk = process.env.ANDROID_HOME ?? join(homedir(), "Library/Android/sdk");
const bundled = join(sdk, "platform-tools/adb");
const adbPath = existsSync(bundled) ? bundled : "adb";
const adb = (...args) => execFileSync(adbPath, args, { encoding: "utf8", maxBuffer: 64 << 20 });
const shell = (...args) => adb("shell", ...args);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

let failures = 0;
function check(name, passed, detail = "") {
  if (!passed) failures += 1;
  console.log(`${passed ? "✓" : "✗"} ${name}${passed ? "" : `\n    ${detail}`}`);
}

// —— 界面操作：按文字或无障碍标签找控件 ——

const escape = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** 匹配插件文案，App 用英文或中文都可以。 */
function label(path, { prefix = false, ...values } = {}) {
  const texts = Object.values(messages.resources).map((language) => {
    const text = path.split(".").reduce((node, key) => node[key], language);
    return escape(text.replace(/\{\{(\w+)\}\}/g, (_, key) => values[key]));
  });
  return new RegExp(`^(?:${texts.join("|")})${prefix ? "" : "$"}`);
}

function readScreen() {
  const decode = (text) =>
    text
      .replace(/&#(\d+);/g, (_, code) => String.fromCodePoint(Number(code)))
      .replaceAll("&quot;", '"')
      .replaceAll("&apos;", "'")
      .replaceAll("&lt;", "<")
      .replaceAll("&gt;", ">")
      .replaceAll("&amp;", "&");
  let xml = "";
  try {
    // 界面有动画时会失败，由调用方重试。
    shell("uiautomator", "dump", "/data/local/tmp/btw-ui.xml");
    xml = adb("exec-out", "cat", "/data/local/tmp/btw-ui.xml");
  } catch {}
  return [...xml.matchAll(/<node [^>]*>/g)].map(([node]) => {
    const attribute = (name) => decode(node.match(new RegExp(` ${name}="([^"]*)"`))?.[1] ?? "");
    const [left, top, right, bottom] = attribute("bounds").match(/\d+/g).map(Number);
    return { text: attribute("text"), description: attribute("content-desc"), left, top, right, bottom };
  });
}

const matches = (pattern) => (node) => pattern.test(node.text) || pattern.test(node.description);
/** 弹层排在最前，侧边面板排在最后；主会话夹在中间，可能有同名控件。 */
const inSheet = (screen, pattern) => screen.find(matches(pattern));
const inPanel = (screen, pattern) => screen.findLast(matches(pattern));

/** 读一次界面要几秒，所以返回整屏，供调用方接着取其他控件。 */
async function waitFor(pattern, timeoutMs = 25_000) {
  const deadline = Date.now() + timeoutMs;
  do {
    const screen = readScreen();
    if (screen.some(matches(pattern))) return screen;
  } while (Date.now() < deadline);
  screenshot("not-found");
  throw new Error(`界面上没有 ${pattern}`);
}

function press({ left, top, right, bottom }, holdMs = 0) {
  const [x, y] = [(left + right) >> 1, (top + bottom) >> 1].map(String);
  if (holdMs) shell("input", "swipe", x, y, x, y, String(holdMs));
  else shell("input", "tap", x, y);
}

/** 在弹层里向下滚动到目标再点；连续两次读到同一位置才点，避免点到还在惯性滚动的列表。 */
async function pickInSheet(pattern) {
  const [width, height] = shell("wm", "size").match(/(\d+)x(\d+)/).slice(1).map(Number);
  const x = String(width >> 1);
  let previous;
  for (let attempt = 0; attempt < 16; attempt++) {
    const node = inSheet(readScreen(), pattern);
    if (node && node.bottom < height * 0.96) {
      if (node.top === previous?.top) return press(node);
      previous = node;
      continue;
    }
    previous = undefined;
    shell("input", "swipe", x, String(Math.round(height * 0.88)), x, String(Math.round(height * 0.55)), "600");
  }
  throw new Error(`滚动后仍找不到 ${pattern}`);
}

const keyboardShown = () => /mInputShown=true/.test(shell("dumpsys", "input_method"));

function screenshot(name) {
  if (!screenshots) return;
  mkdirSync(screenshots, { recursive: true });
  const png = execFileSync(adbPath, ["exec-out", "screencap", "-p"], { maxBuffer: 64 << 20 });
  writeFileSync(join(screenshots, `${name}.png`), png);
}

// —— 测试步骤 ——

/** 处理 App 的插件确认：只允许被测插件，其他插件的确认关掉、留给用户自己决定。 */
async function answerPluginPrompts(screen) {
  const close = /^(Close|关闭)$/;
  while (screen.some(matches(/^Allow (changed )?plugin/))) {
    const ours = screen.some(({ text }) => text.endsWith(`(${pluginId})`));
    press(inSheet(screen, ours ? /^Allow$/ : close));
    await sleep(1000);
    screen = readScreen();
  }
  return screen;
}

/** 确认面板属于本次测试的主会话，避免把手机上正在看的真实会话发给模型。 */
const TITLE = `btw android ${RUN}`;
const isOurs = (screen) => screen.some(matches(label("source", { title: TITLE })));

/** 打开面板，返回空白面板的界面；其中按钮的位置在草稿没有附件时不变。 */
async function openPanel(serverId, agentId) {
  const link = `paseo://h/${serverId}/agent/${agentId}`;
  shell("am", "start", "-W", "-a", "android.intent.action.VIEW", "-d", link, APP);
  await sleep(2000);
  const screen = await answerPluginPrompts(readScreen());
  if (isOurs(screen)) return screen;
  // 面板已打开但还停在别的会话上，等它跟过来；一直没有就停止测试。
  if (screen.some(matches(label("placeholder")))) return waitFor(label("source", { title: TITLE }));
  const button = matches(label("command.open"));
  press((screen.find(button) ? screen : await waitFor(label("command.open"))).find(button));
  return waitFor(label("source", { title: TITLE }));
}

async function chooseModel(panel, name) {
  press(inPanel(panel, label("model.title", { prefix: true })));
  await sleep(700);
  await waitFor(label("model.follow"));
  await pickInSheet(new RegExp(`^${escape(name)}$`));
  await sleep(700);
}

async function attachFiles(panel, names) {
  press(inPanel(panel, label("attach.title")));
  await sleep(700);
  press(inSheet(await waitFor(label("attach.choose")), label("attach.choose")));
  // 系统文件选择器：长按第一个进入多选。
  const exactly = (name) => new RegExp(`^${escape(name)}$`);
  const picker = await waitFor(exactly(names[0]));
  for (const [index, name] of names.entries()) {
    press(inSheet(picker, exactly(name)), index === 0 ? 900 : 0);
    await sleep(500);
  }
  const done = /^(Select|Open|选择|打开)$/i;
  press(inSheet(await waitFor(done), done));
  return waitFor(label("attach.remove", { name: names.at(-1) }));
}

/** 在手机上选模型、选附件并提问，返回新建的旁问会话。 */
async function askOnPhone(provider, { paseo, main, model, panel }) {
  press(inPanel(panel, label("new")));
  await sleep(500);
  await chooseModel(panel, model.label);
  const draft = await attachFiles(panel, uploads.map(({ name }) => name));
  press(inPanel(draft, label("placeholder")));
  await sleep(800);
  const question = "What two colors are in the image, and what is the code word in the PDF?";
  shell("input", "text", `'${question.replaceAll(" ", "%s")}'`);
  const known = new Set((await sideChats(paseo, main.id)).map(({ id }) => id));
  const ready = await waitFor(label("send"));
  if (!isOurs(ready)) throw new Error("面板已经换到别的会话，停止发送");
  screenshot(`${provider}-draft`);
  press(inPanel(ready, label("send")));
  for (let attempt = 0; attempt < 60; attempt++) {
    await sleep(500);
    const created = (await sideChats(paseo, main.id)).find(({ id }) => !known.has(id));
    if (!created) continue;
    // 收起键盘，下一轮的按钮回到原位。
    if (keyboardShown()) shell("input", "keyevent", "4");
    return created;
  }
  throw new Error("没有建立旁问会话");
}

async function checkAnswer(provider, model, paseo, thread) {
  const actual = `${thread.provider}/${thread.model}`;
  check(`${provider}: 使用所选模型`, actual === `${provider}/${model.id}`, actual);
  const reply = await answer(paseo, thread.id);
  check(
    `${provider}: 看懂手机上选的图片和 PDF`,
    /red/i.test(reply) && /blue/i.test(reply) && /PAPAYA-77/.test(reply),
    reply,
  );
}

async function testKeyboard(panel) {
  press(inPanel(panel, label("placeholder")));
  await sleep(1000);
  const screen = await waitFor(label("send"));
  const bottom = Math.max(...screen.map((node) => node.bottom));
  const box = inPanel(screen, label("placeholder"));
  const suggestion = inPanel(screen, label("suggestion.explain"));
  // 键盘占屏幕下半部分，输入框应整体上移，示例按钮不能被它盖住。
  check("键盘弹起时输入框可见", keyboardShown() && box.bottom < bottom * 0.7, JSON.stringify(box));
  check("键盘弹起时示例按钮不被遮挡", suggestion?.bottom <= box.top, JSON.stringify(suggestion));
  screenshot("keyboard");
  shell("input", "keyevent", "4");
  await sleep(500);
}

const { paseo, daemon } = await connect();
const serverId = daemon.getLastServerInfoMessage().serverId;
const cwd = mkdtempSync(join(tmpdir(), "btw-android-"));
const mains = [];
let phoneDirCreated = false;
async function tidy() {
  if (phoneDirCreated) shell("rm", "-r", PHONE_DIR);
  phoneDirCreated = false;
  await cleanUp(paseo, mains.splice(0));
  rmSync(cwd, { recursive: true, force: true });
}
onInterrupt(tidy);
try {
  adb("reverse", "tcp:6767", "tcp:6767");
  shell("mkdir", PHONE_DIR);
  phoneDirCreated = true;
  for (const file of uploads) {
    writeFileSync(join(cwd, file.name), Buffer.from(file.data, "base64"));
    execFileSync(adbPath, ["push", join(cwd, file.name), `${PHONE_DIR}/${file.name}`], { stdio: "ignore" });
  }
  shell("content", "call", "--method", "scan_volume", "--uri", "content://media", "--arg", "external_primary");

  const { entries } = await paseo.providers.waitForReady({ cwd });
  const modelOf = (provider) => {
    const { models = [] } = entries.find((entry) => entry.provider === provider) ?? {};
    const preferred = process.env[`BTW_MODEL_${provider.toUpperCase()}`];
    return models.find(({ id }) => id === preferred) ?? models.find((model) => model.isDefault) ?? models[0];
  };
  const main = await paseo.agents.create({
    cwd,
    title: TITLE,
    config: { provider: `${providers[0]}/${modelOf(providers[0]).id}`, modeId: MODES[providers[0]] },
  });
  mains.push(main);
  await main.run("Reply only with: ok", { timeoutMs: 90_000 });
  const panel = await openPanel(serverId, main.id);
  await testKeyboard(panel);
  // 手机上逐个提问，回答同时进行。
  const answers = [];
  for (const provider of providers) {
    const model = modelOf(provider);
    const failed = (error) => check(`${provider}: 执行`, false, error.message);
    try {
      const thread = await askOnPhone(provider, { paseo, main, model, panel });
      answers.push(checkAnswer(provider, model, paseo, thread).catch(failed));
    } catch (error) {
      failed(error);
    }
  }
  await Promise.all(answers);
  const shown = await waitFor(/PAPAYA-77/).then(() => true, () => false);
  check("回答显示在面板里", shown);
  screenshot("answer");
} finally {
  await tidy();
}
console.log(failures === 0 ? "\n全部通过" : `\n${failures} 项失败`);
process.exit(failures === 0 ? 0 : 1);
