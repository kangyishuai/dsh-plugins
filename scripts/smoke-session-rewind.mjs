#!/usr/bin/env node
// @ts-check
// 用法：pnpm smoke:session-rewind
//       SMOKE_DEBUG=1 pnpm smoke:session-rewind   —— 打印浏览器脚本的完整输出
// 端到端冒烟：临时 DSH_HOME 启动真实宿主，装当前源码打出的包，再用 ego-browser
// 点一遍「回溯」的两条主链路：
//   1. 用户消息操作行里的 ↶ 按钮 → 确认框 → 对话截断 + 输入框回填；
//   2. Esc Esc → 候选对话框 → 选一条 → 同样的效果；
//   3. 页面重载后，被撤回的行仍然隐藏（cuts 兜底路径）。
// 需要本机有 dsh 与 ego-browser；缺任意一个就跳过（退出码 0，打印 SKIP）。
import { execFile, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { cp, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { gunzipSync, zstdDecompressSync } from "node:zlib";
import { sleep } from "./lib/async-utils.mjs";
import { parseBootUrl } from "./lib/host-boot.mjs";
import {
  isFailedRun,
  reclaimTimedOutTaskSpace,
  reportBrowserFailureHint,
  reportFailureScene,
} from "./lib/smoke-failure.mjs";
import { fail } from "./lib/smoke-report.mjs";

const exec = promisify(execFile);
const REPO = resolve(import.meta.dirname, "..");
const SHOTS_OUT = join(tmpdir(), "dsh-smoke-rewind-shots");
const PKG_DIR = join(REPO, "packages", "session-rewind");
const PACKAGE = "@kangyishuai/dsh-session-rewind";

/** @param {string} message */
/** @param {string} cmd @param {string[]} args @param {import("node:child_process").SpawnOptions} [opts] */
async function run(cmd, args, opts = {}) {
  const { stdout, stderr } = await exec(cmd, args, { maxBuffer: 8 * 1024 * 1024, ...opts });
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

import { renderSessionRewindBrowserScript } from "./lib/smoke-session-rewind-browser-script.mjs";

/**
 * 生成 session-rewind 冒烟的 browser.mjs（模板本体在
 * `scripts/lib/smoke-session-rewind-browser-script.mjs`；这里保留同名顶层函数，语法守卫靠它渲染）。
 * @param {string} url
 * @param {string} shots
 * @param {string} home 临时 DSH_HOME（召回断言从这里读会话日志）
 * @returns {string}
 */
function browserScript(url, shots, home) {
  return renderSessionRewindBrowserScript({
    url,
    shots,
    home,
    decodeZstdFrames,
    readSessionDigest,
  });
}

/**
 * Node 的 zstdDecompressSync 只解第一帧；DSH 的 JSONL 日志是「一帧头 + 每批事件一帧」。
 * 按 zstd 魔数切帧后逐帧解压（真实日志实测 482/482 帧可解）。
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
 * 直接读会话日志，得到「输入框召回历史」的期望值。
 *
 * 为什么读日志而不是读 DOM：召回要还原文案（多行、markdown 原样），DOM 里是渲染后的文本；
 * 而且会话日志是唯一能同时给出「未回滚的真人消息」与「user/message 事件计数」的来源。
 * 同一份实现要跑在 Node 与浏览器脚本（ego-browser 的 nodejs 运行时）两处，用 toString()
 * 内联进浏览器脚本，所以只能依赖 deps 里传进来的能力，不能引用模块级变量。
 * @param {{ home?: string, sessionId?: string }} args
 * @param {{ readFile: any, readdir: any, join: any, gunzipSync: any, decodeZstdFrames: any }} deps
 * @returns {Promise<null | { logName: string, eventCount: number, maxSeq: number, humanSeqs: number[], userMessageSeqs: number[], visibleTexts: string[], visibleHumanSeqs: number[], markerCount: number, cutCount: number, rawText: string }>}
 */
async function readSessionDigest(args, deps) {
  const home = args && typeof args.home === "string" ? args.home : "";
  const sessionId = args && typeof args.sessionId === "string" ? args.sessionId : "";
  if (home === "" || sessionId === "") return null;
  const readFile = deps.readFile;
  const readdir = deps.readdir;
  const join = deps.join;
  const gunzipSync = deps.gunzipSync;
  const decodeZstdFrames = deps.decodeZstdFrames;
  let roots = [];
  try {
    roots = await readdir(join(home, "sessions"), { withFileTypes: true });
  } catch (_error) {
    return null;
  }
  let logPath = null;
  for (let i = 0; i < roots.length && logPath === null; i += 1) {
    const entry = roots[i];
    if (!entry || typeof entry.isDirectory !== "function" || !entry.isDirectory()) continue;
    const dir = join(home, "sessions", entry.name, sessionId);
    let files = [];
    try {
      files = await readdir(dir);
    } catch (_error) {
      files = [];
    }
    for (let j = 0; j < files.length; j += 1) {
      if (/^session\.v\d+\.jsonl(\.(zst|zstd|gz))?$/u.test(files[j])) {
        logPath = join(dir, files[j]);
        break;
      }
    }
  }
  if (logPath === null) return null;
  let buffer;
  try {
    buffer = await readFile(logPath);
  } catch (_error) {
    return null;
  }
  let text = "";
  try {
    if (/\.(zst|zstd)$/u.test(logPath)) text = decodeZstdFrames(buffer);
    else if (/\.gz$/u.test(logPath)) text = gunzipSync(buffer).toString("utf8");
    else text = buffer.toString("utf8");
  } catch (_error) {
    return null;
  }
  /** @type {any[]} */
  const events = [];
  const lines = text.split("\n");
  for (let i = 0; i < lines.length; i += 1) {
    if (lines[i].trim() === "") continue;
    try {
      events.push(JSON.parse(lines[i]));
    } catch (_error) {
      /* 尾部不完整行忽略 */
    }
  }
  const textOf = (/** @type {any} */ event) => {
    const content = Array.isArray(event?.data?.content) ? event.data.content : [];
    let out = "";
    for (let i = 0; i < content.length; i += 1) {
      const block = content[i];
      if (block && block.type === "text" && typeof block.text === "string") out += block.text;
    }
    return out;
  };
  const userMessages = events.filter((event) => event?.type === "user/message");
  const human = userMessages.filter(
    (event) => event?.data?.source?.kind === "user" && typeof event.seq === "number",
  );
  const markers = userMessages.filter(
    (event) =>
      event?.data?.source?.kind === "session-rewind" &&
      typeof event.data.source.targetSeq === "number" &&
      typeof event.seq === "number",
  );
  /* cuts 与客户端一致：[targetSeq, markerSeq] 闭区间内的真人消息算被回滚掉。 */
  const cuts = markers.map((event) => ({
    targetSeq: event.data.source.targetSeq,
    markerSeq: event.seq,
  }));
  const visible = human.filter((event) => {
    for (let i = 0; i < cuts.length; i += 1) {
      if (cuts[i].targetSeq <= event.seq && event.seq <= cuts[i].markerSeq) return false;
    }
    return true;
  });
  let maxSeq = 0;
  for (let i = 0; i < events.length; i += 1) {
    if (events[i] && typeof events[i].seq === "number" && events[i].seq > maxSeq)
      maxSeq = events[i].seq;
  }
  return {
    logName: logPath.split("/").pop() || logPath,
    eventCount: events.length,
    maxSeq: maxSeq,
    // 命令输出只在会话日志里（宿主命令卡片/面板不保证可见），断言用它在防"啥都没发生"。
    rawText: text,
    humanSeqs: human.map((event) => event.seq),
    userMessageSeqs: userMessages
      .filter((event) => typeof event.seq === "number")
      .map((event) => event.seq),
    visibleTexts: visible.map(textOf).filter((value) => value.trim() !== ""),
    visibleHumanSeqs: visible.map((event) => event.seq),
    markerCount: markers.length,
    cutCount: cuts.length,
  };
}

/**
 * 直接读临时 DSH_HOME 里的会话日志，验证回溯只追加了 marker、没有删改历史。
 * @param {string} home
 * @param {{ sessionId?: string, userCountBefore?: number }} state
 * @returns {Promise<{ name: string, ok: boolean, detail: string }[]>}
 */
async function verifySessionLog(home, state) {
  /** @type {{ name: string, ok: boolean, detail: string }[]} */
  const checks = [];
  /**
   * @param {string} name
   * @param {boolean} ok
   * @param {string} [detail]
   */
  const push = (name, ok, detail = "") => checks.push({ name, ok, detail });
  const sessionId = state.sessionId;
  if (typeof sessionId !== "string" || sessionId.length === 0) {
    push("读会话日志：拿到 sessionId", false, "SMOKE_STATE 缺失");
    return checks;
  }
  /** @type {string | null} */
  let logPath = null;
  const roots = await readdir(join(home, "sessions"), { withFileTypes: true }).catch(() => []);
  for (const entry of roots) {
    if (!entry.isDirectory()) continue;
    const dir = join(home, "sessions", entry.name, sessionId);
    if (!existsSync(dir)) continue;
    const files = await readdir(dir).catch(() => []);
    const hit = files.find((name) => /^session\.v\d+\.jsonl(\.(zst|zstd|gz))?$/u.test(name));
    if (hit) logPath = join(dir, hit);
  }
  if (logPath === null) {
    push(
      "读会话日志：找到当前格式的日志文件",
      false,
      "没有匹配 session.v<N>.jsonl[.zstd|.gz] 的文件",
    );
    return checks;
  }
  let text;
  try {
    const buffer = await readFile(logPath);
    if (logPath.endsWith(".zstd") || logPath.endsWith(".zst"))
      text = zstdDecompressSync(buffer).toString("utf8");
    else if (logPath.endsWith(".gz")) text = gunzipSync(buffer).toString("utf8");
    else text = buffer.toString("utf8");
  } catch (error) {
    push("读会话日志：解压", false, String(error));
    return checks;
  }
  /** @type {any[]} */
  let events = [];
  const parseLines = (/** @type {string} */ value) => {
    /** @type {any[]} */
    const list = [];
    for (const line of value.split("\n")) {
      if (line.trim() === "") continue;
      try {
        list.push(JSON.parse(line));
      } catch (_error) {
        /* 尾部不完整行忽略 */
      }
    }
    return list;
  };
  events = parseLines(text);
  for (let attempt = 0; attempt < 10; attempt += 1) {
    const marked = events.some(
      (event) => event?.type === "user/message" && event?.data?.source?.kind === "session-rewind",
    );
    if (marked) break;
    await sleep(500);
    try {
      const buffer = await readFile(logPath);
      if (logPath.endsWith(".zstd") || logPath.endsWith(".zst")) text = decodeZstdFrames(buffer);
      else if (logPath.endsWith(".gz")) text = gunzipSync(buffer).toString("utf8");
      else text = buffer.toString("utf8");
      events = parseLines(text);
    } catch (_error) {
      /* 继续重试 */
    }
  }
  const human = events.filter(
    (event) => event?.type === "user/message" && event?.data?.source?.kind === "user",
  );
  const markers = events.filter(
    (event) => event?.type === "user/message" && event?.data?.source?.kind === "session-rewind",
  );
  const before = typeof state.userCountBefore === "number" ? state.userCountBefore : 0;
  push(
    "日志只追加：原始用户消息都还在",
    human.length >= before && before > 0,
    `human=${human.length} expectation>=${before}`,
  );
  push("两次回溯写了两条 marker", markers.length >= 2, `markers=${markers.length}`);
  const shaped = markers.filter(
    (event) =>
      event?.surfaceOp?.op === "replace" &&
      Number.isSafeInteger(event.surfaceOp.startSeq) &&
      Number.isSafeInteger(event.surfaceOp.endSeq) &&
      Array.isArray(event.sourceEventSeqs) &&
      event.sourceEventSeqs.length > 0 &&
      event.data.source.targetSeq === event.surfaceOp.startSeq &&
      event.surfaceOp.startSeq < event.seq &&
      event.surfaceOp.endSeq < event.seq,
  );
  push(
    "marker 形状正确（replace + 覆盖 shadowed 节点）",
    shaped.length === markers.length && markers.length > 0,
    `${shaped.length}/${markers.length}`,
  );
  const tail = markers[markers.length - 1];
  push(
    "marker 内容为非空占位文本",
    typeof tail?.data?.content?.[0]?.text === "string" && tail.data.content[0].text.length > 0,
    JSON.stringify(tail?.data?.content ?? null).slice(0, 80),
  );
  // 插件审计：每次回溯一行，sessionId 匹配，mode=chat（本轮没有文件变更）。
  /** @type {any[]} */
  let auditEntries = [];
  try {
    const auditText = await readFile(join(home, "session-rewind", "audit.jsonl"), "utf8");
    auditEntries = auditText
      .split("\n")
      .filter((line) => line.trim() !== "")
      .map((line) => JSON.parse(line));
  } catch (_error) {
    auditEntries = [];
  }
  const ownAudit = auditEntries.filter((entry) => entry.sessionId === sessionId);
  push("审计日志记录了回溯", ownAudit.length >= 2, `entries=${ownAudit.length}`);
  push(
    "审计记录带 markerSeq 与 chat 模式",
    ownAudit.length > 0 &&
      ownAudit.every((entry) => Number.isSafeInteger(entry.markerSeq)) &&
      ownAudit.every((entry) => entry.mode === "chat"),
    JSON.stringify(
      ownAudit.map((entry) => ({ mode: entry.mode, markerSeq: entry.markerSeq })),
    ).slice(0, 160),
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
  const work = await mkdtemp(join(tmpdir(), "dsh-smoke-rewind-"));
  /** @type {import("node:child_process").ChildProcess | undefined} */
  let host;
  // host 输出累积：失败时要把它落盘当现场（poll 在启动后会被清掉，末尾再写一次）。
  /** @type {string[]} */
  const chunks = [];
  try {
    const profileSrc = join(process.env.HOME ?? "", ".dsh", "profiles", "desktop");
    const home = join(work, "home");
    const profile = join(home, "profiles", "srw");
    await mkdir(join(home, "profiles"), { recursive: true });
    await cp(profileSrc, profile, { recursive: true });
    for (const dir of ["sessions", "storages"]) {
      await cp(join(process.env.HOME ?? "", ".dsh", dir), join(home, dir), {
        recursive: true,
      }).catch(() => {});
    }
    const profileJson = JSON.parse(await readFile(join(profile, "package.json"), "utf8"));
    profileJson.name = "dsh-profile-srw-smoke";
    await writeFile(join(profile, "package.json"), JSON.stringify(profileJson, null, 2));

    // 没有会话就没东西可回溯，直接跳过而不是误报失败
    const sessionRoots = await readdir(join(home, "sessions"), { withFileTypes: true }).catch(
      () => [],
    );
    let hasSession = false;
    for (const entry of sessionRoots) {
      if (!entry.isDirectory()) continue;
      const inner = await readdir(join(home, "sessions", entry.name), {
        withFileTypes: true,
      }).catch(() => []);
      if (inner.some((item) => item.isDirectory())) {
        hasSession = true;
        break;
      }
    }
    if (!hasSession) {
      console.log("SKIP 临时 profile 里没有会话，先随便开一个会话再跑");
      return;
    }

    // 打当前源码的包，装进临时 profile
    await run("pnpm", ["pack", "--pack-destination", work], { cwd: PKG_DIR });
    const tgz = (await readdir(work)).find((name) => name.endsWith(".tgz"));
    if (!tgz) throw new Error("pnpm pack 没有产出 tgz");

    const env = { ...process.env, DSH_HOME: home };
    await run("dsh", ["plugin", "--profile", "srw", "install"], { env }).catch(() => {});
    await run("dsh", ["plugin", "--profile", "srw", "remove", PACKAGE], { env }).catch(() => {});
    await run("dsh", ["plugin", "--profile", "srw", "add", join(work, tgz)], { env });

    const logPath = join(work, "host.log");
    host = spawn("dsh", ["--profile", "srw", "--port", "0", "--no-open"], {
      env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    /** @type {string[]} */
    host.stdout?.on("data", (/** @type {any} */ c) => chunks.push(String(c)));
    host.stderr?.on("data", (/** @type {any} */ c) => chunks.push(String(c)));
    void writeFile(logPath, "");
    const flush = async () => writeFile(logPath, chunks.join(""));
    const poll = setInterval(flush, 300);

    /** @type {{ port: number, token: string, activationFailures: number, text: string }} */
    let boot;
    try {
      boot = await waitForBoot(logPath, 60_000);
    } finally {
      clearInterval(poll);
      await flush();
    }
    if (boot.activationFailures > 0) {
      fail(`宿主报告 ${boot.activationFailures} 个插件未激活`);
      console.error(boot.text.slice(-3000));
      return;
    }

    const url = `http://127.0.0.1:${boot.port}/?token=${boot.token}`;
    const shotsDir = join(work, "shots");
    await mkdir(shotsDir, { recursive: true });
    const browserFile = join(work, "browser.mjs");
    const browserSource = browserScript(url, shotsDir, home);
    await writeFile(browserFile, browserSource);
    await writeFile(join(shotsDir, "browser.mjs"), browserSource);

    // 外部超时标记：ego-browser 被 kill 时浏览器脚本没机会跑 finally，需要 Node 侧兜底回收。
    let timedOut = false;
    const result = await new Promise((resolvePromise) => {
      const child = spawn("ego-browser", ["nodejs"], { stdio: ["pipe", "pipe", "pipe"] });
      let out = "";
      const timer = setTimeout(() => {
        timedOut = true;
        child.kill("SIGTERM");
      }, 240_000);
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
    if (timedOut) await reclaimTimedOutTaskSpace("dsh smoke: session-rewind");

    if (process.env.SMOKE_DEBUG) console.log(String(result).slice(-8000));
    const match = String(result).match(/SMOKE_RESULT (\{.*\})/u);
    if (!match) {
      fail("浏览器脚本没有返回结果（页面/浏览器层没就绪）");
      console.error(String(result).slice(-4000));
      reportBrowserFailureHint();
      return;
    }
    /** @type {{ checks: { name: string, ok: boolean, detail: string }[], fatal?: string }} */
    const parsed = JSON.parse(match[1]);
    // fatal 不能只设 exitCode 就继续算 PASS：把它记成一条失败断言，计数行才诚实。
    if (parsed.fatal) {
      reportBrowserFailureHint();
      parsed.checks.push({
        name: "浏览器脚本异常（未预期）",
        ok: false,
        detail: String(parsed.fatal).slice(0, 1200),
      });
    }
    let failed = 0;
    for (const item of parsed.checks) {
      console.log(
        (item.ok ? "PASS " : "FAIL ") + item.name + (item.ok ? "" : ` :: ${item.detail}`),
      );
      if (!item.ok) failed += 1;
    }
    // 停宿主，等它把会话日志 flush 落盘，然后直接读日志验证「只追加」与 marker 形状。
    host.kill("SIGTERM");
    await sleep(1200);
    host = undefined;
    const stateMatch = String(result).match(/SMOKE_STATE (\{.*\})/u);
    const state = stateMatch ? JSON.parse(stateMatch[1]) : {};
    const logChecks = await verifySessionLog(home, state);
    for (const item of logChecks) {
      console.log(
        (item.ok ? "PASS " : "FAIL ") + item.name + (item.ok ? "" : ` :: ${item.detail}`),
      );
      parsed.checks.push(item);
      if (!item.ok) failed += 1;
    }
    const skipped = parsed.checks.filter((item) => /** @type {any} */ (item).skip === true).length;
    // 门禁靠这一行判定「跑过但零断言」的假绿（见 docs/plugin-conventions.md §6.1）。
    console.log(
      `${parsed.checks.length - failed - skipped} PASS / ${skipped} SKIP / ${failed} FAIL`,
    );
    if (failed > 0) {
      fail(`${failed} 项断言失败`);
      return;
    }
    console.log(`PASS 全部 ${parsed.checks.length} 项冒烟断言通过`);
  } catch (error) {
    fail(error instanceof Error ? error.message : String(error));
  } finally {
    host?.kill("SIGTERM");
    await sleep(500);
    await cp(join(work, "shots"), SHOTS_OUT, { recursive: true }).catch(() => {});
    console.log(`截图目录：${SHOTS_OUT}`);
    const failedRun = isFailedRun();
    if (failedRun) {
      // 启动后 poll 被清掉了，这里补最后一次落盘，host.log 尾部才有后续日志。
      await writeFile(join(work, "host.log"), chunks.join("")).catch(() => {});
      // §6.4：失败必须留现场——先打宿主日志尾部，再保留临时 home（host.log/profile 在里面）。
      await reportFailureScene(join(work, "host.log"));
    }
    if (process.env.SMOKE_KEEP === "1" || failedRun) {
      console.log(
        `临时 home 已保留${failedRun ? "（因为这次失败，方便排查；删掉即可）" : "（SMOKE_KEEP=1）"}：${work}`,
      );
      console.log("      host.log、profile、sessions、shots 都在这个目录里");
    } else {
      await rm(work, { recursive: true, force: true });
    }
  }
};

await main();
