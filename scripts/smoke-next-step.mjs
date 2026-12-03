#!/usr/bin/env node
// @ts-check
// 用法：pnpm smoke:next-step
//       SMOKE_DEBUG=1 pnpm smoke:next-step      —— 打印浏览器脚本的完整输出
//       SMOKE_KEEP=1 pnpm smoke:next-step       —— 保留临时 DSH_HOME（排障用）
//       SMOKE_NO_MODEL=1 pnpm smoke:next-step   —— 强制按「没有模型凭据」跑（只验宿主/页面/插件加载）
//
// 端到端冒烟：临时 DSH_HOME 里启动**真实宿主**，装当前源码打出的包，再用 ego-browser
// 在真实页面里点一遍 next-step 的六条主链路：
//   1. 回答完成后，回合尾部出现决策卡；
//   2. 卡片有 1–2 粒胶囊（stance 互斥、label 2–20 字且含具体对象）；
//   3. 点击胶囊发出**一条真实用户消息**（DOM + 会话日志双重断言）；
//   4. 点击后胶囊消失、卡片仍在并进入只读态；
//   5. 刷新页面后状态仍在（来自会话投影，不是客户端内存）；
//   6. 把开关写成 `{"enabled":false}` 后，新一轮不再产生新卡。
//
// 前置：本机有 `dsh` 与 `ego-browser`；缺任意一个打印 SKIP（退出码 0）。
// 模型：卡片由宿主一次真实模型调用生成。没有模型凭据时（既没有 DEEPSEEK_API_KEY /
// ZHINAO_API_KEY，临时 home 里也没有 .credentials.yaml）只跑「宿主启动 + 插件激活 +
// 页面可用」三项，其余六项打印 SKIP 并说明原因（退出码 0，不伪装成通过）。
//
// 隔离：会话、工作区、设置全部落在 `mkdtemp` 出来的临时目录里；临时工作区也是空目录，
// 模型即便写了文件也落不到真实工作区。跑完删掉整个临时目录（SMOKE_KEEP=1 除外）。
import { execFile, spawn } from "node:child_process";
import { createWriteStream, existsSync } from "node:fs";
import {
  cp,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { gunzipSync, zstdDecompressSync } from "node:zlib";
import { sleep } from "./lib/async-utils.mjs";
import { parseBootUrl } from "./lib/host-boot.mjs";
import {
  reclaimTimedOutTaskSpace,
  reportBrowserFailureHint,
  reportFailureScene,
} from "./lib/smoke-failure.mjs";
import { prepareSmokeProfile } from "./lib/smoke-profile.mjs";
import { fail } from "./lib/smoke-report.mjs";
import { seedTestWorkspace } from "./lib/workspace-register.mjs";

const exec = promisify(execFile);
const REPO = resolve(import.meta.dirname, "..");
const SHOTS_OUT = join(tmpdir(), "dsh-smoke-next-step-shots");
const PKG_DIR = join(REPO, "packages", "next-step");
const PACKAGE = "@kangyishuai/dsh-next-step";
const PROFILE = "nxt";
/** 临时工作区标题：侧栏里只出现这一个工作区，脚本不会碰到真实项目。 */
const WORKSPACE_TITLE = "next-step-smoke";
/** 临时工作区 id（固定值，方便断言与排障）。 */
const WORKSPACE_ID = "11111111-2222-4333-8444-555555555555";

/** @param {string} message */
/** @param {string} cmd @param {string[]} args @param {import("node:child_process").SpawnOptions} [opts] */
async function run(cmd, args, opts = {}) {
  const { stdout, stderr } = await exec(cmd, args, { maxBuffer: 16 * 1024 * 1024, ...opts });
  return { stdout: String(stdout), stderr: String(stderr) };
}

/** @param {string} cmd */
async function hasCommand(cmd) {
  try {
    await run("which", [cmd]);
    return true;
  } catch {
    return false;
  }
}

/** @param {number} ms */

/** @param {string} file @returns {Promise<string>} */
async function readIfExists(file) {
  try {
    return await readFile(file, "utf8");
  } catch {
    return "";
  }
}

/**
 * 轮询启动日志，等 URL 与「是否激活失败」。
 * @param {string} logPath
 * @param {number} timeoutMs
 */
async function waitForBoot(logPath, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const text = await readIfExists(logPath);
    const boot = parseBootUrl(text);
    if (boot) {
      const activationFailures = (text.match(/did not activate/gu) ?? []).length;
      return { port: boot.port, token: boot.token, activationFailures, text };
    }
    if (/error:/u.test(text)) break;
    await sleep(500);
  }
  throw new Error(
    `宿主没有在超时时间内打印访问地址：\n${(await readIfExists(logPath)).slice(-2000)}`,
  );
}

import { renderNextStepBrowserScript } from "./lib/smoke-next-step-browser-script.mjs";

/**
 * 生成 next-step 冒烟的 browser.mjs（模板本体在 `scripts/lib/smoke-next-step-browser-script.mjs`；
 * 这里保留同名顶层函数，语法守卫 `toRenderModule` 靠它渲染）。
 * @param {string} url 带 token 的宿主地址
 * @param {string} shots 截图目录
 * @param {string} home 临时 DSH_HOME（写设置文件用）
 * @param {boolean} canModel 是否有模型凭据
 * @returns {string}
 */
function browserScript(url, shots, home, canModel) {
  return renderNextStepBrowserScript({
    url,
    shots,
    home,
    canModel,
    workspaceTitle: WORKSPACE_TITLE,
  });
}

/**
 * Node 的 zstdDecompressSync 只解第一帧；DSH 的 JSONL 日志是「一帧头 + 每批事件一帧」。
 * 按 zstd 魔数切帧后逐帧解压（与 smoke-session-rewind 同一实现）。
 * @param {Buffer} buffer
 * @returns {string}
 */
function decodeZstdFrames(buffer) {
  const magic = Buffer.from([0x28, 0xb5, 0x2f, 0xfd]);
  /** @type {number[]} */
  const starts = [];
  let cursor = 0;
  while (cursor < buffer.length) {
    const index = buffer.indexOf(magic, cursor);
    if (index < 0) break;
    starts.push(index);
    cursor = index + magic.length;
  }
  if (starts.length === 0) return zstdDecompressSync(buffer).toString("utf8");
  let text = "";
  for (let k = 0; k < starts.length; k += 1) {
    const start = starts[k];
    const end = k + 1 < starts.length ? starts[k + 1] : buffer.length;
    try {
      text += zstdDecompressSync(buffer.subarray(start, end)).toString("utf8");
    } catch (_error) {
      /* 撕裂的尾帧忽略 */
    }
  }
  return text;
}

/**
 * 读临时 DSH_HOME 里某个会话的 JSONL 事件。
 *
 * 会话目录名不保证等于 `data-conversation-session` 给的 id：真实 home 里同一 workspace 下
 * 既有 `<uuid>` 也有 `session-<uuid>` 形式，前端可能还套了一层包装。所以：① 三种匹配都接受
 * （全等 / 去 `session-` 前缀后全等 / endsWith）；② **发现阶段也重试**（宿主刚退出时目录可能
 * 还没落盘）；③ 都匹配不到就兜底取最新的会话目录（临时 home 里只有本次会话），并让调用方
 * 在断言里标出 fallback，避免「悄悄读到别的会话」还当成通过。
 * @param {string} home
 * @param {string} sessionId
 * @returns {Promise<{ missing: boolean, logName: string, logPath?: string, dirName: string, candidates: string[], fallback: boolean, events: any[] }>}
 */
async function readSessionEvents(home, sessionId) {
  const sessionsRoot = join(home, "sessions");
  const normalize = (/** @type {string} */ name) => String(name).replace(/^session-/u, "");
  const wanted = normalize(sessionId);
  /** @type {{ logPath: string | null, dirName: string, candidates: string[], fallback: boolean }} */
  let located = { logPath: null, dirName: "", candidates: [], fallback: false };

  // 发现阶段也要重试：宿主刚退出时 session 目录/日志可能还没落盘。
  for (let attempt = 0; attempt < 20 && located.logPath === null; attempt += 1) {
    if (attempt > 0) await sleep(500);
    const workspaceDirs = await readdir(sessionsRoot, { withFileTypes: true }).catch(() => []);
    /** @type {{ name: string, dir: string, mtime: number }[]} */
    const sessionDirs = [];
    for (const entry of workspaceDirs) {
      if (!entry.isDirectory()) continue;
      const workspaceDir = join(sessionsRoot, entry.name);
      const inner = await readdir(workspaceDir, { withFileTypes: true }).catch(() => []);
      for (const item of inner) {
        if (!item.isDirectory()) continue;
        const dir = join(workspaceDir, item.name);
        const info = await stat(dir).catch(() => null);
        sessionDirs.push({ name: item.name, dir, mtime: info?.mtimeMs ?? 0 });
      }
    }
    located.candidates = sessionDirs.map((item) => item.name).slice(0, 20);
    if (sessionDirs.length === 0) {
      located.dirName = "";
      continue;
    }
    // 目录名可能是 `<uuid>` 或 `session-<uuid>`，也可能带前端包装；三种匹配都接受。
    const preferred =
      sessionDirs.find((item) => item.name === sessionId) ??
      sessionDirs.find((item) => normalize(item.name) === wanted) ??
      sessionDirs.find((item) => item.name.endsWith(sessionId) || sessionId.endsWith(item.name)) ??
      sessionDirs.find((item) => wanted !== "" && item.name.includes(wanted));
    // 兜底：临时 home 里只有本次会话，取最新的那个（并把 fallback=true 写进 detail）。
    const chosen = preferred ?? [...sessionDirs].sort((a, b) => b.mtime - a.mtime)[0];
    const files = await readdir(chosen.dir).catch(() => []);
    const hits = files
      .filter((name) => /^session\.v\d+\.jsonl(\.(zst|zstd|gz))?$/u.test(name))
      .sort();
    if (hits.length === 0) {
      located = {
        logPath: null,
        dirName: chosen.name,
        candidates: located.candidates,
        fallback: preferred === undefined,
      };
      continue;
    }
    located = {
      logPath: join(chosen.dir, hits[hits.length - 1]),
      dirName: chosen.name,
      candidates: located.candidates,
      fallback: preferred === undefined,
    };
  }

  if (located.logPath === null) {
    return {
      missing: true,
      logName: "",
      dirName: located.dirName,
      candidates: located.candidates,
      fallback: located.fallback,
      events: [],
    };
  }

  const logPath = located.logPath;
  /** @type {any[]} */
  let events = [];
  for (let attempt = 0; attempt < 10; attempt += 1) {
    try {
      const buffer = await readFile(logPath);
      const text =
        logPath.endsWith(".zstd") || logPath.endsWith(".zst")
          ? decodeZstdFrames(buffer)
          : logPath.endsWith(".gz")
            ? gunzipSync(buffer).toString("utf8")
            : buffer.toString("utf8");
      events = text
        .split("\n")
        .filter((line) => line.trim() !== "")
        .flatMap((line) => {
          try {
            return [JSON.parse(line)];
          } catch {
            return [];
          }
        });
      if (events.length > 0) break;
    } catch (_error) {
      /* 继续重试 */
    }
    await sleep(500);
  }
  return {
    missing: false,
    logName: logPath.split("/").pop() ?? "",
    logPath,
    dirName: located.dirName,
    candidates: located.candidates,
    fallback: located.fallback,
    events,
  };
}

/**
 * 从会话事件里捞出某种插件记录（信封形状随宿主版本变化，这里按「任意嵌套里出现
 * `{ type: <记录类型>, data: {...} }`」递归找，不写死外层事件类型）。
 * @param {any[]} events
 * @param {string} recordType
 * @returns {{ data: any, seq: number | null }[]}
 */
function collectPluginRecords(events, recordType) {
  /** @type {{ data: any, seq: number | null }[]} */
  const out = [];
  for (const event of events) {
    /** @param {any} node @param {number} depth */
    const visit = (node, depth) => {
      if (node === null || typeof node !== "object" || depth > 8) return;
      if (Array.isArray(node)) {
        for (const item of node) visit(item, depth + 1);
        return;
      }
      if (node.type === recordType && node.data !== null && typeof node.data === "object") {
        out.push({ data: node.data, seq: typeof event?.seq === "number" ? event.seq : null });
      }
      for (const value of Object.values(node)) visit(value, depth + 1);
    };
    visit(event, 0);
  }
  // 同一记录可能在信封里出现两次（事件本体 + 冗余字段），按 seq+turn 去重。
  const seen = new Set();
  return out.filter((record) => {
    const key = `${String(record.seq)}:${String(record.data?.turn)}:${String(record.data?.phase ?? "")}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/**
 * 读会话日志验证「点击 = 真的发出一条用户消息」以及「关闭开关后没有 card 记录」。
 * @param {string} home
 * @param {{ sessionId?: string, canModel?: boolean, cardTurn?: number, clickedIndex?: number, cardsBeforeDisable?: number }} state
 * @returns {Promise<{ name: string, ok: boolean, detail: string, skip?: boolean }[]>}
 */
async function verifySessionLog(home, state) {
  /** @type {{ name: string, ok: boolean, detail: string, skip?: boolean }[]} */
  const checks = [];
  /** @param {string} name @param {boolean} ok @param {string} [detail] */
  const push = (name, ok, detail = "") => checks.push({ name, ok, detail });
  /** @param {string} name @param {string} reason */
  const skip = (name, reason) => checks.push({ name, ok: true, detail: reason, skip: true });
  const sessionId = typeof state.sessionId === "string" ? state.sessionId : "";
  if (sessionId === "") {
    push("读会话日志：拿到 sessionId", false, "SMOKE_STATE 缺失");
    return checks;
  }
  const log = await readSessionEvents(home, sessionId);
  if (log.missing === true) {
    push(
      "读会话日志：找到当前格式的日志文件",
      false,
      `sessions/ 下没找到该会话的 session.v<N>.jsonl[.zstd|.gz]：sessionId=${JSON.stringify(sessionId)} 命中的目录=${JSON.stringify(log.dirName)} 候选目录=${JSON.stringify(log.candidates)} home=${home}`,
    );
    return checks;
  }
  // 目录名兜底（<uuid> / session-<uuid> / 包装层）命中时把证据写进 detail，避免「悄悄读到别的会话」。
  push(
    "读会话日志：会话目录与 sessionId 对得上",
    log.fallback !== true,
    log.fallback === true
      ? `sessionId=${JSON.stringify(sessionId)} 没能直接匹配，已兜底取最新的会话目录 ${JSON.stringify(log.dirName)}（候选=${JSON.stringify(log.candidates)}）；临时 home 里通常只有本次会话，但请留意`
      : `目录=${JSON.stringify(log.dirName)} 日志=${JSON.stringify(log.logName)}`,
  );
  if (state.canModel !== true) {
    skip("读会话日志：卡片/决策记录", "没有模型凭据，本轮不产生卡片记录");
    return checks;
  }
  const allCardRecords = collectPluginRecords(log.events, "plugin:next-step/card");
  const revealRecords = collectPluginRecords(log.events, "plugin:next-step/reveal");
  const revealedTurns = new Set(revealRecords.map((record) => record.data?.turn));
  // v0.4 起「被档位抑制的候选」也落一条 card 记录（shown:false）。用户真正看到过的卡 =
  // shown !== false 的，或之后被 reveal 过的（记录里的 shown 是写卡时冻结的，不会翻）。
  // 不过滤的话，「关闭后没有新卡」会被未显示的候选误判成失败。
  const cardRecords = allCardRecords.filter(
    (record) => record.data?.shown !== false || revealedTurns.has(record.data?.turn),
  );
  const decisionRecords = collectPluginRecords(log.events, "plugin:next-step/decision");
  push(
    "日志里有卡片记录（可跨重启重建）",
    cardRecords.length >= 1,
    `期望>=1 实际=${cardRecords.length}（日志=${log.logName}）`,
  );
  const targetTurn = typeof state.cardTurn === "number" ? state.cardTurn : null;
  const card = cardRecords.find((record) => record.data?.turn === targetTurn) ?? cardRecords[0];
  if (card === undefined) return checks;
  push(
    "卡片记录：turn 是整数、options 1–2 条、stance 互斥",
    Number.isSafeInteger(card.data?.turn) &&
      Array.isArray(card.data?.options) &&
      card.data.options.length >= 1 &&
      card.data.options.length <= 2 &&
      (card.data.options.length === 1 ||
        card.data.options[0]?.stance !== card.data.options[1]?.stance),
    JSON.stringify({
      turn: card.data?.turn,
      options: card.data?.options?.map((/** @type {any} */ o) => ({
        stance: o?.stance,
        label: o?.label,
      })),
    }),
  );
  push(
    "卡片记录带 nextPrompt（幽灵提示的取数来源）",
    typeof card.data?.nextPrompt === "string" && card.data.nextPrompt.trim() !== "",
    JSON.stringify({ nextPrompt: String(card.data?.nextPrompt ?? "").slice(0, 80) }),
  );
  push(
    "卡片记录：summary/question 非空、nextPrompt 长度 ≤ 120",
    typeof card.data?.summary === "string" &&
      card.data.summary.trim() !== "" &&
      typeof card.data?.question === "string" &&
      card.data.question.trim() !== "" &&
      (card.data?.nextPrompt === undefined || String(card.data.nextPrompt).length <= 120),
    JSON.stringify({
      summary: String(card.data?.summary ?? "").slice(0, 40),
      nextPromptLength: String(card.data?.nextPrompt ?? "").length,
    }),
  );
  if (targetTurn === null) {
    skip(
      "读会话日志：决策记录与「点击=发消息」",
      "DOM 没出现卡片（浏览器侧断言已失败），日志侧不再级联断言",
    );
    return checks;
  }
  const decision = decisionRecords.find((record) => record.data?.turn === card.data?.turn);
  const clickedIndex = typeof state.clickedIndex === "number" ? state.clickedIndex : 0;
  push(
    "日志里有 sent 决策记录（phase=sent、index 与点击一致）",
    decision !== undefined &&
      decision.data?.phase === "sent" &&
      decision.data?.index === clickedIndex,
    `${JSON.stringify(decision?.data ?? null)} 期望 index=${clickedIndex}`,
  );
  // 核心：点击后原样发出的那条文本（v0.2 起 = 按钮文本 label）必须作为**真人 user/message**
  // 出现在决策记录之后。
  const sentText =
    Array.isArray(card.data?.options) && card.data.options[clickedIndex] !== undefined
      ? String(card.data.options[clickedIndex].label ?? "")
      : "";
  const decisionSeq = decision?.seq ?? -1;
  /** @type {{ seq: number, text: string }[]} */
  const humanMessages = [];
  for (const event of log.events) {
    if (event?.type !== "user/message") continue;
    if (event?.data?.source?.kind !== "user") continue;
    const content = Array.isArray(event.data.content) ? event.data.content : [];
    const text = content
      .filter(
        (/** @type {any} */ block) => block?.type === "text" && typeof block.text === "string",
      )
      .map((/** @type {any} */ block) => block.text)
      .join("");
    if (typeof event.seq === "number") humanMessages.push({ seq: event.seq, text });
  }
  push(
    "点击的胶囊文本作为真人用户消息发出（且晚于决策记录）",
    sentText !== "" &&
      humanMessages.some((message) => message.text === sentText && message.seq > decisionSeq),
    JSON.stringify({
      sentText: sentText.slice(0, 80),
      decisionSeq,
      matches: humanMessages
        .filter((message) => message.text === sentText)
        .map((message) => message.seq),
      humanCount: humanMessages.length,
    }),
  );
  // 硬约束（v0.2）：发出去的就是按钮文本，记录里不再有隐藏的 option.text。
  // 注意取「决策记录之后的第一条真人消息」——冒烟后面还会再发几条提示词，不能用最后一条。
  const clickedHuman = humanMessages.find((message) => message.seq > decisionSeq);
  push(
    "点击后第一条用户消息文本 === 按钮文本（WYSIWYG）",
    clickedHuman !== undefined && clickedHuman.text === sentText,
    JSON.stringify({
      expectedText: sentText.slice(0, 80),
      actualClickedHuman: (clickedHuman?.text ?? "").slice(0, 80),
    }),
  );
  push(
    "卡片记录里的 option 不再携带隐藏 text 字段",
    Array.isArray(card.data?.options) &&
      card.data.options.every((/** @type {any} */ option) => option?.text === undefined),
    JSON.stringify({
      options: Array.isArray(card.data?.options)
        ? card.data.options.map((/** @type {any} */ option) => Object.keys(option ?? {}).sort())
        : null,
    }),
  );
  push(
    "关闭开关后没有新的 card 记录（日志层面同样成立）",
    typeof state.cardsBeforeDisable === "number" && cardRecords.length === state.cardsBeforeDisable,
    `关闭前卡片数=${state.cardsBeforeDisable} 日志 card 记录数=${cardRecords.length}（全部记录含未显示=${allCardRecords.length}）`,
  );
  return checks;
}

const main = async () => {
  // 早退也必须打印计数行：gate <plugin> 与 gate:all 都按它判「跑过但零断言」的假绿
  // （docs/plugin-conventions.md §6.1 / AUD-XCT-05）。缺环境时这里是 0 PASS / 1 SKIP。
  if (!(await hasCommand("dsh"))) {
    console.log("SKIP 未找到 dsh");
    console.log("0 PASS / 1 SKIP / 0 FAIL");
    return;
  }
  if (!(await hasCommand("ego-browser"))) {
    console.log("SKIP 未找到 ego-browser（GUI 冒烟需要本机浏览器环境）");
    console.log("0 PASS / 1 SKIP / 0 FAIL");
    return;
  }

  await rm(SHOTS_OUT, { recursive: true, force: true }).catch(() => {});
  const work = await mkdtemp(join(tmpdir(), "dsh-smoke-next-step-"));
  const realHome = process.env.HOME ?? "";
  /** @type {import("node:child_process").ChildProcess | undefined} */
  let host;
  /** @type {import("node:fs").WriteStream | undefined} */
  let hostLog;
  try {
    const home = join(work, "home");
    const profile = join(home, "profiles", PROFILE);
    // macOS 的 /var 是 /private/var 的软链：宿主按 realpath 校验工作区归属，
    // 把没解析符号链接的路径写进 workspace.json 会让新会话 attach 失败
    // （错误：its cwd resolves to '/private/var/...'）。
    const workspaceDirRaw = join(work, "workspace");
    await mkdir(workspaceDirRaw, { recursive: true });
    const workspaceDir = await realpath(workspaceDirRaw);
    // 「删 node_modules/lockfile、只留 @deepseek-ai/* bundle」这两步的**原因**见
    // scripts/lib/smoke-profile.mjs 的模块注释（写在这里容易漏，抄写更容易漏）。
    await prepareSmokeProfile({
      profileDir: profile,
      realProfileDir: join(realHome, ".dsh", "profiles", "desktop"),
      profileName: PROFILE,
    });
    // 用户的 desktop profile 里可能已经装了正式版 next-step（例如 0.1.1）：
    // 复制过来后必须**彻底摘掉**再装待测 tgz，否则同一个包会以两种来源同时存在于组合里，
    // 宿主启动时组合失败、页面直接返回 HTTP 错误（表现为 page.goto ERR_HTTP_RESPONSE_CODE_FAILURE）。
    {
      const pkgPath = join(profile, "package.json");
      const pkg = JSON.parse(await readFile(pkgPath, "utf8"));
      if (pkg.dependencies && Object.hasOwn(pkg.dependencies, PACKAGE)) {
        delete pkg.dependencies[PACKAGE];
      }
      const bundles = pkg.dsh?.profile?.bundles;
      if (Array.isArray(bundles)) {
        pkg.dsh.profile.bundles = bundles.filter((entry) => entry !== PACKAGE);
      }
      await writeFile(pkgPath, `${JSON.stringify(pkg, null, 2)}\n`);
      await rm(join(profile, "node_modules", "@kangyishuai", "dsh-next-step"), {
        recursive: true,
        force: true,
      });
      // 让 pnpm 下次 add 时重新解析，不复用旧 lockfile 里那条 file: 依赖。
      await rm(join(profile, "pnpm-lock.yaml"), { force: true });
    }

    // 只放**一个**工作区，指向临时目录：脚本绝不碰用户真实项目。
    await seedTestWorkspace({
      home,
      workspaceId: WORKSPACE_ID,
      workspacePath: workspaceDir,
      workspaceTitle: WORKSPACE_TITLE,
      realHome,
    });

    // 模型凭据：有环境变量或真实 .credentials.yaml 才跑卡片断言。
    const envKeys = ["DEEPSEEK_API_KEY", "ZHINAO_API_KEY"].filter(
      (name) => typeof process.env[name] === "string" && process.env[name] !== "",
    );
    const credentialsSource = join(realHome, ".dsh", ".credentials.yaml");
    const credentialsCopied = existsSync(credentialsSource);
    if (credentialsCopied) {
      await cp(credentialsSource, join(home, ".credentials.yaml")).catch(() => {});
    }
    const canModel =
      process.env.SMOKE_NO_MODEL === "1" ? false : envKeys.length > 0 || credentialsCopied;
    console.log(
      canModel
        ? `模型凭据：${envKeys.length > 0 ? envKeys.join("+") : ""}${envKeys.length > 0 && credentialsCopied ? " + " : ""}${credentialsCopied ? "~/.dsh/.credentials.yaml" : ""}`
        : "模型凭据：无（卡片 6 项将 SKIP）",
    );

    // 打当前源码的包，装进临时 profile
    await run("pnpm", ["pack", "--pack-destination", work], { cwd: PKG_DIR });
    const tgz = (await readdir(work)).find((name) => name.endsWith(".tgz"));
    if (!tgz) throw new Error("pnpm pack 没有产出 tgz");

    const env = { ...process.env, DSH_HOME: home };
    await run("dsh", ["plugin", "--profile", PROFILE, "install"], { env }).catch(() => {});
    await run("dsh", ["plugin", "--profile", PROFILE, "remove", PACKAGE], { env }).catch(() => {});
    const added = await run("dsh", ["plugin", "--profile", PROFILE, "add", join(work, tgz)], {
      env,
    });
    if (/error|incompatible/u.test(added.stderr) && !/already/u.test(added.stderr)) {
      console.warn(`安装插件时宿主打印了告警：\n${added.stderr.slice(-800)}`);
    }

    const logPath = join(work, "host.log");
    host = spawn("dsh", ["--profile", PROFILE, "--port", "0", "--no-open"], {
      env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    /** @type {string[]} */
    const chunks = [];
    // 常驻写盘：启动后的告警（卡片生成失败 / 解析不符 / 投影异常）也要留下证据，
    // 否则排障时 host.log 只有一行启动地址。
    hostLog = createWriteStream(logPath, { flags: "w" });
    host.stdout?.on("data", (/** @type {any} */ c) => {
      chunks.push(String(c));
      hostLog?.write(String(c));
    });
    host.stderr?.on("data", (/** @type {any} */ c) => {
      chunks.push(String(c));
      hostLog?.write(String(c));
    });

    /** @type {{ port: number, token: string, activationFailures: number, text: string }} */
    let boot;
    boot = await waitForBoot(logPath, 90_000);
    if (boot.activationFailures > 0) {
      fail(`宿主报告 ${boot.activationFailures} 个插件未激活`);
      console.error(boot.text.slice(-3000));
      return;
    }
    console.log(`宿主已启动：http://127.0.0.1:${boot.port}`);

    const url = `http://127.0.0.1:${boot.port}/?token=${boot.token}`;
    const shotsDir = join(work, "shots");
    await mkdir(shotsDir, { recursive: true });
    const browserFile = join(work, "browser.mjs");
    const browserSource = browserScript(url, shotsDir, home, canModel);
    await writeFile(browserFile, browserSource);
    await writeFile(join(shotsDir, "browser.mjs"), browserSource);

    // 外部超时标记：ego-browser 被 kill 时浏览器脚本没机会跑 finally，需要 Node 侧兜底回收。
    let timedOut = false;
    const result = await new Promise((resolvePromise) => {
      const child = spawn("ego-browser", ["nodejs"], { stdio: ["pipe", "pipe", "pipe"] });
      let out = "";
      // 三轮模型调用 + 卡片生成，给足余量；超时直接 SIGTERM 并由下面的解析判失败。
      const timer = setTimeout(() => {
        timedOut = true;
        child.kill("SIGTERM");
      }, 600_000);
      child.stdout.on("data", (c) => {
        out += String(c);
      });
      child.stderr.on("data", (c) => {
        out += String(c);
      });
      child.on("close", () => {
        clearTimeout(timer);
        resolvePromise(out);
      });
      void readFile(browserFile).then((buffer) => child.stdin.end(buffer));
    });
    if (timedOut) await reclaimTimedOutTaskSpace("dsh smoke: next-step");

    if (process.env.SMOKE_DEBUG) console.log(String(result).slice(-12000));
    const match = String(result).match(/SMOKE_RESULT (\{.*\})/u);
    if (!match) {
      fail("浏览器脚本没有返回结果（页面/浏览器层没就绪）");
      console.error(String(result).slice(-5000));
      reportBrowserFailureHint();
      return;
    }
    const parsed = JSON.parse(match[1]);
    /** @type {{ name: string, ok: boolean, detail: string, skip?: boolean }[]} */
    const browserChecks = parsed.checks ?? [];
    // fatal 不能只设 exitCode 就继续算 PASS：把它记成一条失败断言，计数行才诚实。
    if (parsed.fatal) {
      reportBrowserFailureHint();
      browserChecks.push({
        name: "浏览器脚本异常（未预期）",
        ok: false,
        detail: String(parsed.fatal).slice(0, 1200),
      });
    }
    const stateMatch = String(result).match(/SMOKE_STATE (\{.*\})/u);
    /** @type {any} */
    const state = stateMatch ? JSON.parse(stateMatch[1]) : {};

    // 停宿主，等日志 flush 落盘，再直接读会话日志做「点击真的发了消息」的独立验证。
    host.kill("SIGTERM");
    await sleep(1500);
    host = undefined;
    const logChecks = await verifySessionLog(home, state);

    let failed = 0;
    let skipped = 0;
    for (const item of [...browserChecks, ...logChecks]) {
      const tag = item.skip === true ? "SKIP " : item.ok ? "PASS " : "FAIL ";
      console.log(tag + item.name + (item.skip === true || !item.ok ? ` :: ${item.detail}` : ""));
      if (item.skip === true) skipped += 1;
      else if (!item.ok) failed += 1;
    }
    const total = browserChecks.length + logChecks.length;
    // 门禁靠这一行判定「跑过但零断言」的假绿（见 docs/plugin-conventions.md §6.1）。
    console.log(`${total - skipped - failed} PASS / ${skipped} SKIP / ${failed} FAIL`);
    console.log(`截图目录：${SHOTS_OUT}`);
    if (failed > 0) {
      // 把插件自己报的原因一起打出来，省掉「再去翻截图/临时目录」这一步。
      if (typeof state.retryError === "string" && state.retryError !== "") {
        console.log(`      插件报错（没出卡时）：${state.retryError}`);
      }
      fail(`${failed} 项断言失败（共 ${total} 项，SKIP ${skipped} 项）`);
      return;
    }
    if (skipped > 0) {
      console.log(`PASS 其余 ${total - skipped} 项冒烟断言通过；SKIP ${skipped} 项（原因见上）`);
      return;
    }
    console.log(`PASS 全部 ${total} 项冒烟断言通过`);
  } catch (error) {
    fail(error instanceof Error ? error.message : String(error));
  } finally {
    host?.kill("SIGTERM");
    await sleep(500);
    hostLog?.end();
    // 先搬截图，再删临时目录（顺序反了会把证据一起删掉）。
    await mkdir(SHOTS_OUT, { recursive: true }).catch(() => {});
    await cp(join(work, "shots"), SHOTS_OUT, { recursive: true }).catch(() => {});
    // 失败时自动保留临时 DSH_HOME：临时目录里有宿主日志、profile 与插件设置，
    // 是排查「卡片为什么没出来」的唯一现场。以前只有 SMOKE_KEEP=1 才保留，
    // 结果 2026-11-14 那次失败把现场一起删了。
    // process.exitCode 初始值是 undefined（不是 0）：直接 !== 0 会把成功也判成失败，
    // 每次跑完都留着临时目录并打印「因为断言失败」（冒烟实测踩到）。
    const failedRun = process.exitCode !== undefined && process.exitCode !== 0;
    if (failedRun) await reportFailureScene(join(work, "host.log"));
    if (process.env.SMOKE_KEEP === "1" || failedRun) {
      console.log(`临时目录已保留：${work}`);
      if (process.env.SMOKE_KEEP !== "1") {
        console.log(
          "       （因为这次有断言失败，临时 DSH_HOME 自动保留；删掉或设 SMOKE_KEEP=0 不再保留）",
        );
      }
    } else {
      await rm(work, { recursive: true, force: true });
    }
    console.log(`截图目录：${SHOTS_OUT}`);
  }
};

await main();
