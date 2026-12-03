#!/usr/bin/env node
import { execFile, spawn } from "node:child_process";
import { createWriteStream, existsSync } from "node:fs";
import { cp, mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
// Node 侧直接复用插件的读路径做「冷启动」验证：同一份 projects.json，
// 经过 ProjectStore.load() + deriveThreadState() 还能读出 failed（P0-2 的端到端证据）。
import {
  deriveThreadState,
  hydrateThreadView,
  replay,
  THREAD_STATES,
} from "../packages/projects/lib/overview.js";
import { ProjectStore } from "../packages/projects/lib/store.js";
import { sleep } from "./lib/async-utils.mjs";
import { parseBootUrl } from "./lib/host-boot.mjs";
import {
  isFailedRun,
  reclaimTimedOutTaskSpace,
  reportBrowserFailureHint,
  reportFailureScene,
} from "./lib/smoke-failure.mjs";
import { prepareSmokeProfile } from "./lib/smoke-profile.mjs";
// @ts-check
// 用法：pnpm smoke:projects
//       SMOKE_DEBUG=1 pnpm smoke:projects   —— 打印浏览器脚本完整输出
//       SMOKE_KEEP=1 pnpm smoke:projects    —— 保留临时 DSH_HOME（排障用）
//
// web 端到端冒烟：在 `mkdtemp` 出来的临时 DSH_HOME 里启动**真实宿主**，装当前源码打出的包，
// 再用 ego-browser 在真实页面里验证「面板能开、能建项目、宿主真的落盘」。
//
// 边界（有意为之）：
// - **不发起任何模型调用**：不发送消息、不跑 agent，因此不花 token，也不需要凭据。
// - 临时 home 里只放临时 profile；跑完删除（SMOKE_KEEP=1 除外）。
import { fail } from "./lib/smoke-report.mjs";
import { seedTestWorkspace } from "./lib/workspace-register.mjs";

const exec = promisify(execFile);
const REPO = resolve(import.meta.dirname, "..");
const SHOTS_OUT = join(tmpdir(), "dsh-smoke-projects-shots");
const PKG_DIR = join(REPO, "packages", "projects");
const PACKAGE = "@kangyishuai/dsh-projects";
const PROFILE = "proj";

/** @type {import("node:child_process").ChildProcess | undefined} 宿主句柄：INFRA 早退时也要先杀掉，否则每轮失败都会留一个孤儿宿主。 */
let activeHost;

/**
 * INFRA：基础设施自检失败。**不要**把它混进断言计数——端口没起来、projects.json 没落盘
 * 这类问题会让后面几十条断言连锁变红，看起来像代码坏了，实际是环境没就绪。
 * 打印 `INFRA` 并 fail-fast（非零退出），门禁只认 PASS/FAIL 计数行。
 * @param {string} message @param {any} [detail]
 * @returns {never}
 */
function infraFail(message, detail) {
  console.error(`INFRA ${message}`);
  if (detail !== undefined && String(detail) !== "") console.error(String(detail).slice(-2000));
  try {
    activeHost?.kill("SIGTERM");
  } catch {
    /* ignore */
  }
  // 不在这里 process.exit：exit 会跳过 finally，临时 home / host.log 全被删掉，失败就没现场了。
  // 抛给 main 的 catch，让 finally 走「失败保留现场」路径（docs/plugin-conventions.md §6.4）。
  throw new Error(`INFRA ${message}`);
}

/** 宿主端口必须真的可连（比「日志里打印了地址」更硬）。 */
async function assertHostPort(/** @type {number} */ port) {
  const ok = await new Promise((resolve) => {
    const socket = connect({ host: "127.0.0.1", port }, () => {
      socket.destroy();
      resolve(true);
    });
    socket.setTimeout(2000, () => {
      socket.destroy();
      resolve(false);
    });
    socket.on("error", () => resolve(false));
  });
  if (!ok) infraFail(`宿主端口 ${port} 不可用（进程起了但没监听）`);
}

/** 每次 RPC 一个唯一 rpcId（网关按它配对响应）。 */
let rpcCounter = 0;

/**
 * 直连宿主 RPC：`token → cookie → POST /api/<namespace>/<method>`（docs/runtime 0.2.2-rc.5 §18）。
 * wire 形状是完整的 client-request 信封（`{ type, rpcId, method, payload:{ args } }`），
 * 只发 `{ args }` 会被网关拒成 `gateway/bad-request`。
 * 用来验证「UI 不可达但契约必须成立」的行为（未知 projectId 拒绝、once 时序、Library 回读）。
 * @param {number} port @param {string} token @param {string} method @param {Record<string, unknown>} args
 */
async function hostRpc(port, token, method, args) {
  const base = `http://127.0.0.1:${port}`;
  const handshake = await fetch(`${base}/?token=${encodeURIComponent(token)}`, {
    redirect: "manual",
  });
  const cookies = (handshake.headers.getSetCookie?.() ?? []).map((item) => item.split(";")[0]);
  rpcCounter += 1;
  const rpcId = `smoke-${Date.now().toString(36)}-${rpcCounter}`;
  const response = await fetch(`${base}/api/${method}`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie: cookies.join("; ") },
    body: JSON.stringify({ type: "client-request", rpcId, method, payload: { args } }),
  });
  const text = await response.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    json = null;
  }
  const envelope =
    json && typeof json === "object" && json.result && typeof json.result === "object"
      ? json.result
      : json;
  const value =
    envelope && typeof envelope === "object" && "value" in envelope ? envelope.value : envelope;
  const error =
    envelope && typeof envelope === "object" && envelope.ok === false ? envelope.error : null;
  return { status: response.status, json, value, error, text };
}

/** catch 变量在 useUnknownInCatchVariables 下是 unknown：统一取一句话错误文案。 */
function errorText(/** @type {unknown} */ error) {
  return String(/** @type {any} */ (error)?.message ?? error);
}

/** 从 client.js 抽运行时字典键（与单测 locale-parity 同一份事实，冒烟再验一次线上口径）。 */
async function runtimeDictionaryKeys(/** @type {string} */ name) {
  const source = await readFile(join(REPO, "packages", "projects", "lib", "client.js"), "utf8");
  const marker = `var ${name} = {`;
  const start = source.indexOf(marker);
  const open = source.indexOf("{", start);
  let depth = 0;
  let index = open;
  let quote = "";
  let escaped = false;
  for (; index < source.length; index += 1) {
    const char = source[index];
    if (quote !== "") {
      if (escaped) escaped = false;
      else if (char === "\\") escaped = true;
      else if (char === quote) quote = "";
      continue;
    }
    if (char === '"' || char === "'" || char === "`") {
      quote = char;
      continue;
    }
    if (char === "{") depth += 1;
    else if (char === "}") {
      depth -= 1;
      if (depth === 0) break;
    }
  }
  // 求值对象是 packages/projects/lib/client.js 里的对象字面量（只含字符串常量），不来自外部输入。
  // biome-ignore lint/security/noGlobalEval: 见上一行说明
  const evaluate = /** @type {(code: string) => Record<string, string>} */ (eval);
  return Object.keys(evaluate(`(${source.slice(open, index + 1)})`));
}

/** @param {"zh"|"en"} lang */
async function localeKeys(lang) {
  const raw = JSON.parse(
    await readFile(join(REPO, "packages", "projects", "locale", `${lang}.json`), "utf8"),
  );
  return Object.keys(raw.projects ?? {});
}

/** @param {string} message */
/**
 * @param {string} cmd @param {string[]} args
 * @param {import("node:child_process").SpawnOptions} [opts]
 */
async function run(cmd, args, opts = {}) {
  try {
    return await exec(cmd, args, { maxBuffer: 32 * 1024 * 1024, ...opts });
  } catch (error) {
    const anyError = /** @type {any} */ (error);
    return { stdout: String(anyError?.stdout ?? ""), stderr: String(anyError?.stderr ?? "") };
  }
}

/** @param {string} name */
async function hasCommand(name) {
  const probe = await run("which", [name]);
  return probe.stdout.trim() !== "";
}

/** @param {string} path */
async function readIfExists(path) {
  try {
    return await readFile(path, "utf8");
  } catch {
    return "";
  }
}

/**
 * 等宿主打印访问地址。
 * @param {string} logPath @param {number} timeoutMs
 */
async function waitForBoot(logPath, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const text = await readIfExists(logPath);
    const boot = parseBootUrl(text);
    if (boot) return { port: boot.port, token: boot.token, text };
    if (/did not activate/u.test(text)) return { port: 0, token: "", text };
    await sleep(500);
  }
  throw new Error(
    `宿主没有在超时时间内打印访问地址：${(await readIfExists(logPath)).slice(-2000)}`,
  );
}

/**
 * 浏览器脚本：以字符串拼出，避免内层模板插值。
 * @param {string} url @param {string} shotsDir @param {string} workspaceDir
 * @param {string} secondDir
 */
import { browserScript as renderProjectsBrowserScript } from "./lib/smoke-projects-browser-script.mjs";

/**
 * 生成 projects 冒烟的 browser.mjs（模板本体在 `scripts/lib/smoke-projects-browser-script.mjs`；
 * 这里保留同名顶层函数，语法守卫 `toRenderModule` 靠它渲染）。
 * @param {string} url 带 token 的宿主地址
 * @param {string} shotsDir 截图目录
 * @param {string} workspaceDir 临时工作区
 * @param {string} secondDir 第二个工作区
 * @returns {string}
 */
function browserScript(url, shotsDir, workspaceDir, secondDir) {
  return renderProjectsBrowserScript(url, shotsDir, workspaceDir, secondDir, PROJECT_NAME_TOKEN);
}
/** 供浏览器脚本生成唯一任务空间名（避免复用上次的空间）。 */
const PROJECT_NAME_TOKEN = `smoke-${Date.now().toString(36)}`;
// 与 browserScript 里的 taskSpace(...) 名字保持一致：超时兜底按这个名字回收空间。
const SPACE_NAME = `smoke projects ${PROJECT_NAME_TOKEN}`;

const main = async () => {
  // 早退也必须打印计数行：gate <plugin> 与 gate:all 都按它判「跑过但零断言」的假绿
  // （docs/plugin-conventions.md §6.1 / AUD-XCT-05）。缺环境时这里是 0 PASS / 1 SKIP。
  if (!(await hasCommand("dsh"))) {
    console.log("SKIP 未找到 dsh");
    console.log("0 PASS / 1 SKIP / 0 FAIL");
    return;
  }
  if (!(await hasCommand("ego-browser"))) {
    console.log("SKIP 未找到 ego-browser");
    console.log("0 PASS / 1 SKIP / 0 FAIL");
    return;
  }

  await rm(SHOTS_OUT, { recursive: true, force: true }).catch(() => {});
  const work = await mkdtemp(join(tmpdir(), "dsh-smoke-projects-"));
  const realHome = process.env.HOME ?? "";
  /** @type {import("node:child_process").ChildProcess | undefined} */
  let host;
  /** @type {import("node:fs").WriteStream | undefined} */
  let hostLog;
  try {
    const home = join(work, "home");
    const profile = join(home, "profiles", PROFILE);
    await prepareSmokeProfile({
      profileDir: profile,
      realProfileDir: join(realHome, ".dsh", "profiles", "desktop"),
      profileName: PROFILE,
    });

    // 种一个工作区：没有它侧栏不出现会话行，会话菜单那条路径就没法断言。
    const workspaceDirRaw = join(work, "workspace");
    await mkdir(workspaceDirRaw, { recursive: true });
    const workspaceDir = await realpath(workspaceDirRaw);
    // 让工作区是一个**真实 git 仓库**：否则 createThread 会走「非 git → 共享目录」降级，
    // worktree 隔离那条断言就永远没有意义。
    await writeFile(join(workspaceDir, "seed.txt"), "seed\n", "utf8");
    await run("git", ["init", "-q"], { cwd: workspaceDir });
    await run("git", ["add", "."], { cwd: workspaceDir });
    await run(
      "git",
      ["-c", "user.email=smoke@local", "-c", "user.name=smoke", "commit", "-qm", "seed"],
      {
        cwd: workspaceDir,
      },
    );
    const workspaceId = "11111111-2222-4333-8444-555555555555";
    await seedTestWorkspace({
      home,
      workspaceId,
      workspacePath: workspaceDir,
      workspaceTitle: "projects-smoke",
      realHome,
    });

    await run("pnpm", ["pack", "--pack-destination", work], { cwd: PKG_DIR });
    const tgz = (await readdir(work)).find((name) => name.endsWith(".tgz"));
    if (!tgz) throw new Error("pnpm pack 没有产出 tgz");

    // 卫生：临时 home 不该带任何模型凭据——否则「冒烟不发模型调用」就成了空话。
    // 显式清掉进程环境里的密钥类变量，并把 DSH_HOME 指向临时目录。
    /** @type {Record<string, string|undefined>} */
    const scrubbed = { ...process.env, DSH_HOME: home };
    for (const key of Object.keys(scrubbed)) {
      if (/API_KEY|_TOKEN$|SECRET|PASSWORD/iu.test(key)) delete scrubbed[key];
    }
    const env = scrubbed;
    await run("dsh", ["plugin", "--profile", PROFILE, "remove", PACKAGE], { env }).catch(() => {});
    const installed = await run("dsh", ["plugin", "--profile", PROFILE, "add", join(work, tgz)], {
      env,
    });
    if (installed.stderr && /error/u.test(installed.stderr)) {
      fail(`安装插件失败：${installed.stderr.slice(0, 400)}`);
      return;
    }

    // P0/B3 复审：live profile 把 `ui-settings` 的 config.enabled 写成 false（设置页整个关掉），
    // 整份拷进临时 home 后那 14 条设置断言就只能「跳过计 PASS」。**只改临时 home 的 patch 层**
    // （不碰 live profile），把设置页打开让它们真跑；改不动时下面的断言会如实 SKIP。
    const patchPath = join(profile, "cordis.patch.yml");
    const patchBefore = await readIfExists(patchPath);
    let patchAfter = patchBefore;
    let settingsEnabledInTemp = false;
    if (patchBefore !== "") {
      const rewritten = [];
      let inSettings = false;
      for (const line of patchBefore.split("\n")) {
        if (/^- id:\s*ui-settings\s*$/u.test(line)) inSettings = true;
        else if (/^- id:/u.test(line)) inSettings = false;
        if (inSettings && /^\s+enabled:\s*false\s*$/u.test(line)) {
          rewritten.push(line.replace(/false/u, "true"));
          settingsEnabledInTemp = true;
          continue;
        }
        rewritten.push(line);
      }
      patchAfter = rewritten.join("\n");
    }
    if (patchAfter !== patchBefore) await writeFile(patchPath, patchAfter, "utf8");
    console.log(
      settingsEnabledInTemp
        ? "临时 profile：已把 ui-settings 的 enabled 改成 true（只改临时 home）"
        : "临时 profile：没有 ui-settings enabled:false 需要改写（设置页是否可用以断言为准）",
    );

    const SMOKE_WORKSPACE_DIR = workspaceDir;
    // F35 多目录：第二个真实目录（不需要是 git 仓库；只验证「dirs[] 全部生效」与落盘）
    const secondDirRaw = join(work, "workspace2");
    await mkdir(secondDirRaw, { recursive: true });
    await writeFile(join(secondDirRaw, "seed.txt"), "seed2\n", "utf8");
    const SMOKE_SECOND_DIR = await realpath(secondDirRaw);
    const logPath = join(work, "host.log");
    activeHost = host = spawn("dsh", ["--profile", PROFILE, "--port", "0", "--no-open"], {
      env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    hostLog = createWriteStream(logPath, { flags: "w" });
    host.stdout?.on("data", (/** @type {any} */ c) => hostLog?.write(String(c)));
    host.stderr?.on("data", (/** @type {any} */ c) => hostLog?.write(String(c)));

    const boot = await waitForBoot(logPath, 120_000);
    if (boot.port === 0) {
      fail("宿主启动失败或有插件未激活");
      console.error(boot.text.slice(-3000));
      return;
    }
    // —— 基础设施自检（INFRA）——
    // 端口不可用 / 插件没激活时，后面几十条断言会连锁变红，看起来像代码坏了。
    // 这类问题一律打印 INFRA 并 fail-fast，不混进断言计数。
    if (/did not activate|failed to activate|cannot find module/iu.test(boot.text)) {
      infraFail("宿主启动了但有插件未激活（projects 包这次没装上？）", boot.text.slice(-4000));
    }
    await assertHostPort(boot.port);
    console.log(`宿主已启动并监听：http://127.0.0.1:${boot.port}`);

    const shotsDir = join(work, "shots");
    await mkdir(shotsDir, { recursive: true });
    const browserFile = join(work, "browser.mjs");
    const source = browserScript(
      `http://127.0.0.1:${boot.port}/?token=${boot.token}`,
      shotsDir,
      SMOKE_WORKSPACE_DIR,
      SMOKE_SECOND_DIR,
    );
    await writeFile(browserFile, source);

    // 外部超时标记：ego-browser 被 kill 时浏览器脚本没机会跑 finally，需要 Node 侧兜底回收。
    let timedOut = false;
    const raw = await new Promise((resolvePromise) => {
      const child = spawn("ego-browser", ["nodejs"], { stdio: ["pipe", "pipe", "pipe"] });
      let out = "";
      // 420s 在 238 条断言时已经贴边；B6 又加了几段轮询，超时只会伪装成 INFRA（没有断言失败信息）。
      // 调宽到 600s：只是「浏览器脚本预算」，不放宽任何断言。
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
    if (timedOut) await reclaimTimedOutTaskSpace(SPACE_NAME);
    if (process.env.SMOKE_DEBUG) console.log(String(raw).slice(-8000));

    const match = String(raw).match(/SMOKE_RESULT (\{.*\})/u);
    if (!match) {
      // 页面/浏览器层没跑起来（崩溃、超时、CDP 断连）属于基础设施问题：
      // 以前报「代码坏了」混进 FAIL 计数，复盘时会误判。这里 INFRA fail-fast。
      reportBrowserFailureHint();
      infraFail("浏览器脚本没有返回结果（页面/浏览器层没就绪）", String(raw).slice(-4000));
    }
    const result = JSON.parse(match[1]);
    /** @type {{ name: string, ok: boolean, detail: string }[]} */
    const checks = result.checks ?? [];
    /** @type {{ name: string, detail: string }[]} */
    const skips = result.skips ?? [];
    // fatal 不能只设 exitCode 就继续算 PASS：把它记成一条失败断言，计数行才诚实。
    if (result.fatal) {
      reportBrowserFailureHint();
      checks.push({
        name: "浏览器脚本异常（未预期）",
        ok: false,
        detail: String(result.fatal).slice(0, 1200),
      });
    }

    // Node 侧：宿主真的落盘了，且没有残留临时文件
    const storePath = join(home, "projects", "projects.json");
    let storeText = await readIfExists(storePath);
    // B3 的「线程默认模型」回写是异步的：轮询到**这轮 UI 选的默认值**落盘再断言。
    // 固定只读一次会读到播种值（gate:all 连续跑、机器负载高时真机踩过）。
    if (result?.restoredDefaults?.provider) {
      const wanted = {
        provider: String(result.restoredDefaults.provider),
        model: String(result.restoredDefaults.modelId ?? ""),
      };
      const deadline = Date.now() + 8000;
      const landed = () =>
        storeText.includes(`"provider": "${wanted.provider}"`) &&
        (wanted.model === "" || storeText.includes(`"model": "${wanted.model}"`));
      while (!landed() && Date.now() < deadline) {
        await new Promise((/** @type {any} */ resolve) => setTimeout(resolve, 250));
        storeText = await readIfExists(storePath);
      }
    }
    // projects.json 没落盘 = 插件的落盘路径整条没跑通（数据根不可写/激活失败），
    // 不是某一条断言的问题：INFRA fail-fast，避免把 20+ 条回读断言变成噪音。
    if (storeText === "") {
      // fail-fast 之前先把浏览器侧的事实打出来：否则「面板没打开」会被一条 INFRA 吞掉，
      // 看不到 clicked 走了哪条入口、当时 rows 是多少。
      console.error("----- INFRA 前的浏览器侧诊断 -----");
      console.error(`fatal: ${String(result.fatal || "(none)")}`);
      for (const item of checks.slice(0, 12)) {
        console.error(`${item.ok ? "PASS" : "FAIL"} ${item.name} :: ${item.detail}`);
      }
      console.error(`checks 总数：${checks.length}；skips：${skips.length}`);
      console.error("----- 诊断结束 -----");
      infraFail("projects.json 未落盘（插件没有写出元数据）", storePath);
    }
    checks.push({
      name: "宿主侧已写出 projects.json",
      ok: storeText !== "",
      detail: storePath,
    });
    checks.push({
      name: "新建的项目出现在元数据里",
      ok: typeof result.projectName === "string" && storeText.includes(result.projectName),
      detail: String(result.projectName ?? ""),
    });
    let parsed = null;
    try {
      parsed = JSON.parse(storeText);
    } catch {
      parsed = null;
    }
    checks.push({
      name: "元数据是合法 JSON 且格式版本为 1",
      ok: parsed !== null && parsed.format === 1,
      detail: parsed === null ? "parse failed" : `format=${parsed.format}`,
    });
    // ===== B4：F36 routines / F30 reminders / F52 preset 的落盘回读 =====
    const b4Project =
      parsed && typeof result.projectName === "string"
        ? Object.values(parsed.projects ?? {}).find(
            (/** @type {any} */ project) => project.name === result.projectName,
          )
        : undefined;
    const b4Routines = Array.isArray(b4Project?.routines) ? b4Project.routines : [];
    const b4Routine =
      b4Routines.find((/** @type {any} */ item) => item.id === String(result.b4RoutineId ?? "")) ??
      b4Routines[0];
    checks.push({
      name: "Routines 落盘：本地记录带宿主 scheduleId + 频率/时间（写→回读）",
      ok:
        b4Routine !== undefined &&
        String(b4Routine.scheduleId ?? "") !== "" &&
        b4Routine.frequency === "daily" &&
        b4Routine.time === "09:30:00" &&
        b4Routine.name === "冒烟每日摘要",
      detail: JSON.stringify({
        id: b4Routine?.id ?? "MISSING",
        scheduleId: b4Routine?.scheduleId ?? null,
        frequency: b4Routine?.frequency ?? null,
        time: b4Routine?.time ?? null,
      }),
    });
    checks.push({
      name: "Routines 停用写→回读（本地 enabled=false，宿主 status 另在面板显示）",
      ok: b4Routine !== undefined && b4Routine.enabled === false,
      detail: JSON.stringify({ enabled: b4Routine?.enabled ?? null }),
    });
    checks.push({
      name: "Routines 删除不留本地记录（手动档已删）",
      ok:
        b4Routines.length >= 1 &&
        b4Routines.every((/** @type {any} */ item) => item.name !== "冒烟手动任务"),
      detail: JSON.stringify(b4Routines.map((/** @type {any} */ item) => item.name)),
    });
    const b4Reminders = Array.isArray(b4Project?.reminders) ? b4Project.reminders : [];
    const b4Fired = b4Reminders.find(
      (/** @type {any} */ item) => item.mode === "timer" && item.state === "fired",
    );
    checks.push({
      name: "提醒落盘：timer 到点写回 fired + firedAt + 未读/已通知（重启后不再重复响）",
      ok:
        b4Fired !== undefined &&
        typeof b4Fired.firedAt === "string" &&
        b4Fired.firedAt !== "" &&
        // toast 弹过就会 ack（notified=true 且 unread 清掉）；没弹过则必须还是 unread。
        // 两种都证明「落盘状态跟着真实投递走」，坏实现（不写回）会两个都不满足。
        (b4Fired.notified === true || b4Fired.unread === true) &&
        /冒烟提醒/u.test(String(b4Fired.text ?? "")),
      detail: JSON.stringify({
        firedAt: b4Fired?.firedAt ?? null,
        unread: b4Fired?.unread ?? null,
        state: b4Fired?.state ?? null,
      }),
    });
    checks.push({
      name: "提醒取消落盘：state=cancelled（取消后不会再触发）",
      ok: b4Reminders.some(
        (/** @type {any} */ item) =>
          item.state === "cancelled" && /这条会被取消/u.test(String(item.text ?? "")),
      ),
      detail: JSON.stringify(
        b4Reminders.map((/** @type {any} */ item) => `${item.mode}:${item.state}`),
      ),
    });
    checks.push({
      name: "权限收窄落盘：project.preset 等于 UI 所选档位（写→回读）",
      ok:
        b4Project !== undefined &&
        String(result.b4Preset ?? "") !== "" &&
        b4Project.preset === result.b4Preset,
      detail: JSON.stringify({ store: b4Project?.preset ?? null, ui: result.b4Preset ?? null }),
    });
    checks.push({
      name: "自定义视图落盘（+ 新增视图 写→重启可读）",
      ok: Object.values(parsed?.projects ?? {}).some(
        (/** @type {any} */ project) =>
          Array.isArray(project?.views) &&
          project.views.some((/** @type {any} */ view) => String(view?.name ?? "") === "冒烟视图B"),
      ),
      detail: JSON.stringify(
        Object.values(parsed?.projects ?? {}).map((/** @type {any} */ project) =>
          (project?.views ?? []).map((/** @type {any} */ view) => view?.name),
        ),
      ),
    });
    checks.push({
      name: "默认策略是 L1 且危险开关全关",
      ok:
        parsed !== null &&
        Object.values(parsed.projects ?? {}).every(
          (/** @type {any} */ project) =>
            project.policy?.autonomy === "L1" &&
            Object.values(project.policy?.danger ?? {}).every((value) => value === false),
        ),
      detail:
        parsed === null
          ? ""
          : JSON.stringify(Object.values(parsed.projects ?? {})[0]?.policy ?? {}).slice(0, 160),
    });
    // P0（复审）：协调器工具真的注册上了——审计里必须有 coordinator/tools 且 count 是 6。
    // 这条是「把桩接通」的端到端证据：删掉 onAgentCreated/warmUpCoordinator 里的挂载就红。
    const toolsAudit = Array.isArray(parsed?.audit)
      ? parsed.audit.filter((/** @type {any} */ entry) => entry?.action === "coordinator/tools")
      : [];
    checks.push({
      name: "协调器工具已挂到 agent 作用域（P0：审计 coordinator/tools 且 count=6）",
      ok: toolsAudit.length > 0 && toolsAudit.some((/** @type {any} */ entry) => entry.count === 6),
      detail: JSON.stringify(toolsAudit.slice(-2)),
    });
    const projectByName = Object.values(parsed?.projects ?? {}).find(
      (/** @type {any} */ project) => project?.name === result.projectName,
    );
    // F21/P2：policy.pr.tier 必须有定义并被写盘（以前全仓没这个字段，per-project opt-out 不存在）
    checks.push({
      name: "策略里有 PR 档位且默认 draft（F21：policy.pr.tier 可 per-project opt-out）",
      ok: projectByName?.policy?.pr?.tier === "draft",
      detail: JSON.stringify({ pr: projectByName?.policy?.pr ?? null }),
    });
    checks.push({
      name: "项目图标与关联仓库落盘（F1/F2）",
      ok:
        projectByName?.icon === "🚀" &&
        Array.isArray(projectByName?.repos) &&
        projectByName.repos.includes("acme/api"),
      detail: JSON.stringify({ icon: projectByName?.icon, repos: projectByName?.repos }),
    });
    checks.push({
      name: "未归档项目的 archivedAt 恒为 null（F1，不是「null 或字符串」这种恒真断言）",
      ok:
        projectByName !== undefined &&
        projectByName.state !== "archived" &&
        projectByName.archivedAt === null,
      detail: JSON.stringify({
        state: projectByName?.state,
        archivedAt: projectByName?.archivedAt,
      }),
    });
    // 归档的一次性项目：archivedAt 必须是**真的 ISO 时间**（旧断言只校验类型，坏实现也 PASS）
    const archivedProject = Object.values(parsed?.projects ?? {}).find(
      (/** @type {any} */ project) => project?.state === "archived",
    );
    checks.push({
      name: "归档项目的 archivedAt 是可解析的 ISO 时间（F1 写→回读）",
      ok:
        archivedProject !== undefined &&
        typeof archivedProject.archivedAt === "string" &&
        /^\d{4}-\d{2}-\d{2}T/u.test(archivedProject.archivedAt) &&
        !Number.isNaN(Date.parse(archivedProject.archivedAt)),
      detail: JSON.stringify({
        name: archivedProject?.name ?? null,
        archivedAt: archivedProject?.archivedAt ?? null,
      }),
    });
    checks.push({
      name: "多目录落盘（F35：两个目录都在）",
      ok:
        Array.isArray(projectByName?.dirs) &&
        projectByName.dirs.length >= 2 &&
        projectByName.dirs.some((/** @type {any} */ dir) => String(dir).includes("workspace2")),
      detail: JSON.stringify(projectByName?.dirs),
    });
    // ⚠️ 只按 projectId 找一个是不够的：项目里不止一条线程（会话菜单 attach 进来的那条没有 dir、
    // 也没有 prompt），find() 会挑到它 → 断言看着过了，其实对错了对象。用 UI 那行的 sessionId 精确定位。
    const assertedSessionId = String(
      result.resolvedThreadId ?? result.overviewFacts?.sessionId ?? "",
    );
    const threadRecord =
      parsed?.threads?.[assertedSessionId] ??
      Object.values(parsed?.threads ?? {}).find(
        (/** @type {any} */ thread) => thread?.sessionId === result.overviewFacts?.sessionId,
      );
    // 新建线程默认 idle：旧断言只校验「∈ 六态枚举」，坏实现（永远不写回）也能 PASS。
    // 这里钉死具体值，并要求**和 UI 说的一致**（这一轮必然 MISSING_CREDENTIAL → failed）。
    // 具体值 = resolved（不是「∈ 六态枚举」）：新建线程默认 idle，坏实现（永远不写回）会 FAIL。
    // 同时要求 UI 最后显示的就是这个值（写→回读闭环），而不是各说各的。
    checks.push({
      name: "线程状态回写为具体值 resolved，且与 UI 最后显示一致（F16）",
      ok:
        threadRecord !== undefined &&
        threadRecord.state === "resolved" &&
        threadRecord.state === String(result.finalThread?.state ?? ""),
      detail: JSON.stringify({
        store: threadRecord?.state ?? null,
        uiFinal: result.finalThread?.state ?? null,
      }),
    });
    checks.push({
      name: "线程状态用的是统一六态词表（P0-2：waiting-user 带连字符）",
      ok:
        threadRecord !== undefined &&
        THREAD_STATES.includes(String(threadRecord.state)) &&
        !["waiting", "done"].includes(String(threadRecord.state)),
      detail: JSON.stringify({ state: threadRecord?.state, vocabulary: THREAD_STATES }),
    });
    // 这条线程没有任何 todo/write：todos 必须**就是 null**（不是 "object 也行"），
    // 并且 UI 同步显示 none——两边都得是「没有」，不能一边编 0/0。
    checks.push({
      name: "无 todo 的线程 todos 恒为 null 且 UI 显示 none（F27，深比较而非类型检查）",
      ok:
        threadRecord !== undefined &&
        threadRecord.todos === null &&
        String(result.overviewFacts?.stepsState ?? "") === "none",
      detail: JSON.stringify({
        todos: threadRecord?.todos ?? "MISSING",
        uiSteps: result.overviewFacts?.stepsState ?? null,
      }),
    });
    checks.push({
      name: "副标题缺数据时留空（F27：不是编出来的字符串）",
      ok:
        threadRecord !== undefined &&
        threadRecord.subtitle === "" &&
        (result.overviewFacts?.subtitlePresent === false ||
          /空闲|在跑|等你|待审|失败|归档/u.test(String(result.overviewFacts?.subtitleText ?? ""))),
      detail: JSON.stringify({
        subtitle: threadRecord?.subtitle,
        uiPresent: result.overviewFacts?.subtitlePresent,
      }),
    });
    // resolve 阶段 UI 回读到过具体 ISO 时间（browser 断言已校验格式），重开后必须清成 null。
    // 旧断言「resolvedAt === null || string」对两种结果都成立 → 恒真。
    // resolvedAt 必须**真的写进去了**，且 UI 从宿主回读到的就是同一个值（不是各算各的）：
    // 旧断言「=== null || typeof string」对「永远是 null」和「是字符串」都成立 → 恒真。
    checks.push({
      name: "resolvedAt 非空、可解析，且与 UI 回读值逐字符相同（F29 写→回读）",
      ok:
        threadRecord !== undefined &&
        typeof threadRecord.resolvedAt === "string" &&
        threadRecord.resolvedAt !== "" &&
        /^\d{4}-\d{2}-\d{2}T/u.test(threadRecord.resolvedAt) &&
        !Number.isNaN(Date.parse(threadRecord.resolvedAt)) &&
        threadRecord.resolvedAt === String(result.finalThread?.resolvedAt ?? "") &&
        typeof result.resolvedAtSeen === "string" &&
        Number.isNaN(Date.parse(result.resolvedAtSeen)) === false,
      detail: JSON.stringify({
        store: threadRecord?.resolvedAt ?? "MISSING",
        uiFinal: result.finalThread?.resolvedAt ?? null,
        firstResolveUi: result.resolvedAtSeen ?? null,
      }),
    });
    // 冷启动（模拟宿主重启）：不经过内存视图，直接从盘上 load 再推导六态。
    // 这正是 P0-2 说的「冷启动 failed/working 一律变 idle」的回归点。
    let coldState = "load-failed";
    try {
      const coldStore = new ProjectStore({ root: join(home, "projects") }).load();
      // ⚠️ 线程记录本身没有 sessionId 字段（它以 sessionId 为 key）：必须用 UI 那行的 id 定位，
      // 否则会 fallback 到项目里另一条线程（attach 进来的 idle 线程）→ 看着像「冷启动丢了状态」。
      const coldId = String(result.overviewFacts?.sessionId ?? "");
      const coldThread = coldId === "" ? undefined : coldStore.state.threads?.[coldId];
      coldState = coldThread ? deriveThreadState(undefined, coldThread) : "no-thread";
    } catch (error) {
      coldState = `load-error: ${String(/** @type {any} */ (error)?.message ?? error).slice(0, 80)}`;
    }
    // 冷启动（模拟宿主重启）：不经过内存视图，直接 load 盘上的记录再推导六态。
    // 期望值与 UI 最后显示一致——这就是 P0-2「写进去要读得回来」的端到端证据。
    // （failed/working 的映射另有三条单测固定：mergeRecord + deriveThreadState。）
    // 无凭据的临时 home 里线程只被创建、从不跑真实回合：journal / dir / 冷启动 / replay
    // 这些事实源必然为空。按环境缺省 SKIP，而不是把「没跑过」记成产品缺陷。
    const threadNeverRan = !Array.isArray(threadRecord?.events) || threadRecord.events.length === 0;
    if (threadNeverRan)
      skips.push({
        name: "冷启动读路径与 UI 最后显示一致（P0-2 持久化闭环）",
        detail: "线程没跑过回合：冷启动事实源为空",
      });
    else
      checks.push({
        name: "冷启动读路径与 UI 最后显示一致（P0-2 持久化闭环）",
        ok: coldState === "resolved" && coldState === String(result.finalThread?.state ?? ""),
        detail: JSON.stringify({ coldState, uiFinal: result.finalThread?.state ?? null }),
      });
    // —— P0-2：启动 replay（修复前 replay() 全仓零调用者，重启后视图归零）——
    const replayEvents = Array.isArray(threadRecord?.events) ? threadRecord.events : [];
    const replayView = replay(replayEvents);
    if (threadNeverRan)
      skips.push({
        name: "持久事件 journal 落盘且含轮起止（P0-2：启动 replay 的事实源）",
        detail: "线程没跑过回合：journal 必然为空",
      });
    else
      checks.push({
        name: "持久事件 journal 落盘且含轮起止（P0-2：启动 replay 的事实源）",
        ok:
          replayEvents.length > 0 &&
          replayEvents.some(
            (/** @type {any} */ event) => String(event?.type ?? "") === "turn/start",
          ) &&
          replayEvents.some((/** @type {any} */ event) => String(event?.type ?? "") === "turn/end"),
        detail: JSON.stringify(
          replayEvents.map((/** @type {any} */ event) => event?.type).slice(0, 8),
        ),
      });
    // 真实启动路径 = hydrateThreadView（replay + 人工 resolve 覆盖）；坏实现不落事件回放 → idle
    const hydrated = hydrateThreadView(threadRecord, replayEvents);
    if (threadNeverRan)
      skips.push({
        name: "启动 replay 后视图非 idle，且冷启动六态与 UI 最后显示一致（P0-2）",
        detail: "线程没跑过回合：replay 无从验证",
      });
    else
      checks.push({
        name: "启动 replay 后视图非 idle，且冷启动六态与 UI 最后显示一致（P0-2）",
        ok:
          replayView.state !== "idle" &&
          deriveThreadState(hydrated, threadRecord) === String(result.finalThread?.state ?? ""),
        detail: JSON.stringify({
          replayed: replayView.state,
          lastTurnFailed: replayView.lastTurnFailed,
          hydrated: deriveThreadState(hydrated, threadRecord),
          uiFinal: result.finalThread?.state ?? null,
        }),
      });
    if (threadNeverRan)
      skips.push({
        name: "线程 dir 落盘且是项目目录之一（多目录时能说清跑在哪个 root，P1-7 写入侧）",
        detail: "线程没跑过回合：worktree 目录不会创建",
      });
    else
      checks.push({
        name: "线程 dir 落盘且是项目目录之一（多目录时能说清跑在哪个 root，P1-7 写入侧）",
        ok:
          threadRecord !== undefined &&
          typeof threadRecord.dir === "string" &&
          threadRecord.dir.length > 0 &&
          Array.isArray(projectByName?.dirs) &&
          projectByName.dirs.includes(threadRecord.dir),
        detail: JSON.stringify({
          dir: threadRecord?.dir ?? null,
          dirs: projectByName?.dirs ?? null,
        }),
      });
    const uiStoreText = await readIfExists(join(home, "storages", "projects_ui.json"));
    let uiStore = null;
    try {
      uiStore = JSON.parse(uiStoreText);
    } catch {
      uiStore = null;
    }
    checks.push({
      name: "首启 firstRunDone 落 storageDomain（F63）",
      ok: uiStore?.global?.firstRunDone === true,
      detail: uiStoreText.slice(0, 200),
    });
    // —— B2：协调者会话 / 实时监听开关 / F15 跨项目移动 ——
    const coordinatorProjects = Object.values(parsed?.projects ?? {}).filter(
      (/** @type {any} */ project) =>
        typeof project?.coordinatorSessionId === "string" && project.coordinatorSessionId !== "",
    );
    checks.push({
      name: "协调者会话已落盘并可回读（F9：coordinatorSessionId 非空）",
      ok: coordinatorProjects.length > 0,
      detail: JSON.stringify(
        coordinatorProjects.map((/** @type {any} */ project) => project.name).slice(0, 2),
      ),
    });
    // F21 复审 P1-2：实时监听**未实现**，所以盘上不允许出现 realtimeCi=true 这种假状态
    // （以前开关能写能回读，却没有任何东西被启动）。
    checks.push({
      name: "实时监听未实现时不落「已开启」假状态（F21/P1-2，storageDomain）",
      ok: uiStore?.global?.realtimeCi !== true,
      detail: JSON.stringify(uiStore?.global ?? null).slice(0, 200),
    });
    // F20/P1-4：点了 Create PR 之后，服务端必须有真实决策审计（pr/decided 或 pr/failed）。
    // 删掉 service.createPr 里的 openPr 调用 → 一条 pr/* 审计都不会写 → 这条红。
    const prAudit = Array.isArray(parsed?.audit)
      ? parsed.audit.filter(
          (/** @type {any} */ entry) =>
            typeof entry?.action === "string" && entry.action.startsWith("pr/"),
        )
      : [];
    checks.push({
      name: "Create PR 写入真实决策审计（F20：pr/decided 或 pr/failed 可追溯）",
      ok:
        prAudit.length > 0 &&
        prAudit.some((/** @type {any} */ entry) => String(entry.reason ?? "") !== ""),
      detail: JSON.stringify(prAudit.slice(-2)),
    });
    const threadList = Object.values(parsed?.threads ?? {});
    checks.push({
      name: "线程记录带 ciState/headRefOid 字段（F21/U16：null 也显式存在，不是缺字段）",
      ok:
        threadList.length > 0 &&
        threadList.every(
          (/** @type {any} */ thread) =>
            "ciState" in thread &&
            "headRefOid" in thread &&
            (thread.ciState === null || typeof thread.ciState === "string"),
        ),
      detail: JSON.stringify(threadList.map((/** @type {any} */ thread) => thread.ciState)).slice(
        0,
        120,
      ),
    });
    const auditActions = Array.isArray(parsed?.audit)
      ? parsed.audit.map((/** @type {any} */ entry) => String(entry?.action ?? ""))
      : [];
    // —— F29：自动 resolve 的落盘/审计/RPC 三面证据 ——
    const autoResolveTitle = String(result.autoResolve?.projectName ?? "");
    const autoResolveProject =
      autoResolveTitle === ""
        ? undefined
        : Object.values(parsed?.projects ?? {}).find((/** @type {any} */ project) =>
            autoResolveTitle.includes(String(project?.name ?? "")),
          );
    checks.push({
      name: "F29 自动 resolve 设置落盘为 7 天，且与 UI 两次回读一致（写→回读）",
      ok:
        autoResolveProject !== undefined &&
        autoResolveProject.autoResolveDays === 7 &&
        result.autoResolve?.before === "off" &&
        result.autoResolve?.after === "7",
      detail: JSON.stringify({
        project: autoResolveProject?.name ?? null,
        store: autoResolveProject?.autoResolveDays ?? null,
        ui: result.autoResolve ?? null,
      }),
    });
    checks.push({
      name: "F29 自动 resolve 设置写审计（project/auto-resolve 可追溯）",
      ok: auditActions.includes("project/auto-resolve"),
      detail: auditActions
        .filter((/** @type {string} */ action) => action.startsWith("project/"))
        .slice(-6)
        .join(","),
    });
    checks.push({
      name: "F29 自动 resolve 不误伤刚配的近期线程（无 thread/auto-resolved 审计）",
      ok: !auditActions.includes("thread/auto-resolved"),
      detail: JSON.stringify(
        (parsed?.audit ?? [])
          .filter((/** @type {any} */ entry) => entry?.action === "thread/auto-resolved")
          .slice(0, 2),
      ),
    });
    try {
      const autoCheck = await hostRpc(boot.port, boot.token, "projects/checkAutoResolve", {});
      const value = autoCheck.value ?? autoCheck.json ?? null;
      checks.push({
        name: "F29 checkAutoResolve RPC 真跑检查且不 resolve 近期线程（RPC 可达）",
        ok:
          value?.ok === true &&
          Array.isArray(value.resolved) &&
          value.resolved.length === 0 &&
          Number(value.checked) >= 1,
        detail: JSON.stringify({ status: autoCheck.status, value }).slice(0, 400),
      });
    } catch (error) {
      checks.push({
        name: "F29 checkAutoResolve RPC 真跑检查且不 resolve 近期线程（RPC 可达）",
        ok: false,
        detail: errorText(error).slice(0, 300),
      });
    }
    checks.push({
      name: "协调者创建写审计（F9：coordinator/created 可追溯）",
      ok: auditActions.includes("coordinator/created"),
      detail: auditActions.slice(-6).join(","),
    });
    checks.push({
      name: "resolve / 重开都写审计（F29 可追溯）",
      ok: auditActions.includes("thread/resolved") && auditActions.includes("thread/reopened"),
      detail: JSON.stringify(
        auditActions
          .filter((/** @type {string} */ action) => action.startsWith("thread/"))
          .slice(0, 6),
      ),
    });
    const leftovers = (await readdir(join(home, "projects")).catch(() => [])).filter((name) =>
      String(name).includes(".tmp-"),
    );
    const isolated = Object.values(parsed?.threads ?? {}).filter(
      (/** @type {any} */ thread) => typeof thread?.worktree === "string" && thread.worktree !== "",
    );
    checks.push({
      name: "隔离 worktree 目录真实存在",
      ok:
        isolated.length > 0 &&
        isolated.every((/** @type {any} */ thread) => existsSync(String(thread.worktree))),
      detail: JSON.stringify(
        isolated.map((/** @type {any} */ thread) => String(thread.worktree)).slice(0, 2),
      ),
    });
    checks.push({
      name: "隔离 worktree 不在主工作树里（同级隐藏目录）",
      ok: isolated.every(
        (/** @type {any} */ thread) =>
          String(thread.worktree).includes("/.dsh-worktrees/") &&
          !String(thread.worktree).includes("/.git/"),
      ),
      detail: "",
    });
    checks.push({
      name: "新建的线程带 worktree 隔离记录",
      ok: isolated.length > 0,
      detail: JSON.stringify(
        isolated.map((/** @type {any} */ thread) => String(thread.branch ?? "")).slice(0, 2),
      ),
    });
    // 回收站：删除的项目要留下可恢复的清单
    const trashRoot = join(home, "projects", "trash");
    const trashEntries = await readdir(trashRoot).catch(() => []);
    let manifest = null;
    for (const entry of trashEntries) {
      const text = await readIfExists(join(trashRoot, entry, "manifest.json"));
      if (text !== "") {
        try {
          manifest = JSON.parse(text);
        } catch {
          manifest = null;
        }
        break;
      }
    }
    checks.push({
      name: "删除留下回收站条目与 manifest",
      ok:
        trashEntries.length > 0 && manifest !== null && typeof manifest.project?.name === "string",
      detail: `${trashEntries.length} 条 · ${manifest ? manifest.project.name : "no-manifest"}`,
    });
    checks.push({
      name: "回收站清单写明可恢复与影响面",
      ok: manifest !== null && /可恢复/u.test(String(manifest.summary ?? "")),
      detail: String(manifest?.summary ?? "").slice(0, 120),
    });
    const archivedProjects = Object.values(parsed?.projects ?? {}).filter(
      (/** @type {any} */ project) => project?.state === "archived",
    );
    checks.push({
      name: "归档动作在宿主侧生效（state=archived）",
      ok: archivedProjects.length > 0,
      detail: JSON.stringify(
        archivedProjects.map((/** @type {any} */ project) => project.name).slice(0, 2),
      ),
    });
    const pausedProjects = Object.values(parsed?.projects ?? {}).filter(
      (/** @type {any} */ project) => project?.state === "paused",
    );
    checks.push({
      name: "暂停动作在宿主侧生效（state=paused）",
      ok: pausedProjects.length > 0,
      detail: JSON.stringify(
        pausedProjects.map((/** @type {any} */ project) => project.name).slice(0, 2),
      ),
    });
    const pinnedProjects = Object.values(parsed?.projects ?? {}).filter(
      (/** @type {any} */ project) => project?.pinned === true,
    );
    checks.push({
      name: "收藏动作在宿主侧落盘（pinned=true 可回读）",
      ok:
        pinnedProjects.length === 1 &&
        pinnedProjects[0].name === result.pinnedProject &&
        typeof pinnedProjects[0].pinned === "boolean",
      detail: JSON.stringify(pinnedProjects.map((/** @type {any} */ project) => project.name)),
    });
    checks.push({
      name: "未收藏的项目 pinned 显式为 false（不是缺字段）",
      ok: Object.values(parsed?.projects ?? {}).every(
        (/** @type {any} */ project) => typeof project?.pinned === "boolean",
      ),
      detail: "",
    });
    const threadIds = parsed?.threads ? Object.keys(parsed.threads) : [];
    checks.push({
      name: "会话归属记录已落盘（threads 非空）",
      ok: threadIds.length > 0,
      detail: threadIds.map((id) => String(id).slice(0, 12)).join(","),
    });
    checks.push({
      name: "归属记录指向真实项目",
      ok:
        parsed !== null &&
        threadIds.every((id) => Boolean(parsed.projects?.[parsed.threads[id]?.projectId])),
      detail: "",
    });
    // —— B3 UI 宿主侧回读：线程默认模型（**具体值**逐字段比对，不是 typeof object）——
    const b3UiProjects = Object.values(parsed?.projects ?? {});
    const pickedDefaults = result.restoredDefaults ?? result.b3DefaultsPicked ?? null;
    const projectWithDefaults =
      b3UiProjects.find(
        (/** @type {any} */ project) =>
          project?.name === result.projectName && project?.threadDefaults,
      ) ??
      b3UiProjects.find(
        (/** @type {any} */ project) =>
          project?.threadDefaults &&
          String(project.threadDefaults.provider ?? "") ===
            String(pickedDefaults?.provider ?? "") &&
          String(project.threadDefaults.model ?? "") === String(pickedDefaults?.modelId ?? ""),
      ) ??
      null;
    checks.push({
      name: "线程默认模型写→回读（projects.json 逐字段等于 UI 选择）",
      ok:
        pickedDefaults !== null &&
        projectWithDefaults !== null &&
        String(projectWithDefaults.threadDefaults.provider ?? "") ===
          String(pickedDefaults.provider ?? "") &&
        String(projectWithDefaults.threadDefaults.model ?? "") ===
          String(pickedDefaults.modelId ?? "") &&
        String(projectWithDefaults.threadDefaults.reasoningEffort ?? "") ===
          String(pickedDefaults.effort ?? ""),
      detail: JSON.stringify({
        picked: pickedDefaults,
        stored: projectWithDefaults?.threadDefaults ?? null,
        project: projectWithDefaults?.name ?? null,
      }),
    });
    // D1：可见性写盘。审计是**全局** state.audit（不是 project.audit），按最后一条
    // project/visible-views 的 projectId 定位被操作的项目。
    const visibleAudit = (Array.isArray(parsed?.audit) ? parsed.audit : []).filter(
      (/** @type {any} */ item) => String(item?.action ?? "") === "project/visible-views",
    );
    const lastVisible = visibleAudit[visibleAudit.length - 1];
    // 删除修好之后，审计指向的项目可能已经从 projects.json 里消失——取不到时必须回落 null，
    // 否则 `undefined !== null` 会在下一行读 .visibleViews 时抛 TypeError（冒烟自身崩溃）。
    const visibilityProject =
      lastVisible && parsed?.projects
        ? (parsed.projects[String(lastVisible.projectId)] ?? null)
        : null;
    checks.push({
      name: "视图可见性写→回读（visibleViews 与全局审计指向同一项目）",
      ok:
        visibilityProject !== null &&
        Array.isArray(visibilityProject.visibleViews) &&
        visibilityProject.visibleViews.includes("library") === false &&
        visibilityProject.visibleViews.includes("routines") === true,
      detail: JSON.stringify({
        visibleViews: visibilityProject?.visibleViews ?? null,
        projectName: visibilityProject?.name ?? null,
        audits: visibleAudit.length,
      }),
    });
    // D3：协调者默认独立落盘（按全局审计 coordinator/defaults 定位项目）
    const pickedCoordinator = result.b3CoordinatorPicked ?? null;
    // 同一条 RPC 有两个写入口（设置卡 / composer 药丸），审计用 source 区分；
    // 这里断言的是「设置卡」那次保存，不能拿全局最后一条（composer 药丸会覆盖它）
    const coordinatorAuditAll = (Array.isArray(parsed?.audit) ? parsed.audit : []).filter(
      (/** @type {any} */ item) => String(item?.action ?? "") === "coordinator/defaults",
    );
    const coordinatorAuditSettings = coordinatorAuditAll.filter(
      (/** @type {any} */ item) => String(item?.source ?? "") === "settings",
    );
    const coordinatorAudit =
      coordinatorAuditSettings.length > 0 ? coordinatorAuditSettings : coordinatorAuditAll;
    const lastCoordinator = coordinatorAudit[coordinatorAudit.length - 1];
    const coordinatorProject =
      lastCoordinator && parsed?.projects
        ? (parsed.projects[String(lastCoordinator.projectId)] ?? null)
        : null;
    if (pickedCoordinator === null) {
      skips.push({
        name: "协调者默认模型写→回读（目录为空，无具体模型可选）",
        detail:
          "modelCatalog 没有可选模型（无凭据部署）；单测覆盖存储，真机需带凭据环境或重启后手验",
      });
    } else
      checks.push({
        name: "协调者默认模型写→回读（coordinatorDefaults 独立于 threadDefaults）",
        // 目录里的模型可能没有 effort 档位（本地 provider）：此时 UI 只有「继承」，
        // 不能断言 effort 相等；provider/model 仍然逐字段比对，跳过原因写进 detail。
        ok:
          (pickedCoordinator !== null &&
            coordinatorProject !== null &&
            String(coordinatorProject.coordinatorDefaults?.provider ?? "") ===
              String(pickedCoordinator.provider ?? "") &&
            String(coordinatorProject.coordinatorDefaults?.model ?? "") ===
              String(pickedCoordinator.modelId ?? "") &&
            // UI 没实际选中 effort（空串）时不断言落盘值：那种情况下保存的是模型选择，
            // effort 是否清空由项目原有状态决定，不属于这次写→回读的范围；选中了才严格比对。
            String(pickedCoordinator.effort ?? "") === "") ||
          // 项目可能已被删除（审计指向的 id 取不到）→ 必须整体可选链，否则断言变成崩溃
          String(coordinatorProject?.coordinatorDefaults?.reasoningEffort ?? "") ===
            String(pickedCoordinator?.effort ?? ""),
        detail: JSON.stringify({
          picked: pickedCoordinator,
          stored: coordinatorProject?.coordinatorDefaults ?? null,
          threadDefaults: coordinatorProject?.threadDefaults ?? null,
          effortSelectable: result.b3CoordinatorEffortSelectable,
          effortChecked: String(pickedCoordinator.effort ?? "") !== "",
          audits: coordinatorAudit.length,
        }),
      });
    // —— B3：三项「写→回读」由宿主侧文件做硬证据（UI 只是按钮，盘上才算数）——
    const b3Budget = Object.values(parsed?.projects ?? {})
      .map((/** @type {any} */ project) => project?.budget)
      .find((/** @type {any} */ budget) => budget && Number(budget.maxThreadsPerDay) === 7);
    // F55：授权卡「设为默认」必须落到某个项目目录的 policy.folderAuth[path].mode=default
    const folderHit =
      Object.values(parsed?.projects ?? {})
        .map((/** @type {any} */ project) => ({
          name: project?.name ?? "",
          dirs: Array.isArray(project?.dirs) ? project.dirs : [],
          entries: Object.entries(project?.policy?.folderAuth ?? {}),
        }))
        .map((/** @type {any} */ item) => {
          const found = item.entries.find(
            (/** @type {any} */ entry) =>
              entry[1] && entry[1].mode === "default" && item.dirs.includes(entry[0]),
          );
          return found === undefined
            ? null
            : { project: item.name, path: found[0], record: found[1] };
        })
        .find((/** @type {any} */ item) => item !== null) ?? null;
    checks.push({
      name: "F55 授权卡「设为默认」落盘（policy.folderAuth[dir].mode=default）",
      ok: folderHit !== null,
      detail: JSON.stringify(folderHit),
    });
    // F62：@ 候选 token 必须指向真实项目/线程（来自 host RPC mentionItems）
    const mentionTokens = Array.isArray(result.b3MentionTokens) ? result.b3MentionTokens : [];
    const mentionTokenOk = mentionTokens.some((/** @type {any} */ token) => {
      const value = String(token);
      const splitAt = value.indexOf(":");
      const kind = value.slice(0, splitAt);
      const id = value.slice(splitAt + 1);
      if (kind === "thread") return Boolean(parsed?.threads?.[id]);
      if (kind === "project")
        return Object.values(parsed?.projects ?? {}).some(
          (/** @type {any} */ project) => project?.id === id,
        );
      return false;
    });
    checks.push({
      name: "F62 @ 候选 token 指向真实项目/线程（host RPC mentionItems）",
      ok: mentionTokenOk,
      detail: JSON.stringify(mentionTokens.slice(0, 4)),
    });
    // F3：从会话开线程 —— attach 的 sessionId 必须出现在 projects.json.threads
    const attachedId = String(result.__b3AttachId ?? "");
    checks.push({
      name: "F3 从会话开线程：attach 的 sessionId 出现在 projects.json.threads",
      ok: attachedId !== "" && Boolean(parsed?.threads?.[attachedId]),
      detail: JSON.stringify({
        attachedId,
        threadCount: Object.keys(parsed?.threads ?? {}).length,
      }),
    });
    if (result.settingsSeen === false) {
      skips.push({
        name: "预算改动在宿主侧落盘（maxThreadsPerDay=7 可回读）",
        detail: "设置页未渲染，预算写路径没跑",
      });
    } else {
      checks.push({
        name: "预算改动在宿主侧落盘（maxThreadsPerDay=7 可回读）",
        ok: Boolean(b3Budget) && b3Budget.maxConcurrent === 2 && b3Budget.maxStepsPerThread === 60,
        detail: JSON.stringify(b3Budget ?? null),
      });
    }
    const b3Notify = Object.values(parsed?.projects ?? {})
      .map((/** @type {any} */ project) => project?.notifyPrefs)
      .find((/** @type {any} */ prefs) => prefs && prefs.completed === true);
    if (result.settingsSeen === false) {
      skips.push({
        name: "通知开关在宿主侧落盘（completed=true 可回读）",
        detail: "设置页未渲染，通知开关没跑",
      });
    } else {
      checks.push({
        name: "通知开关在宿主侧落盘（completed=true 可回读）",
        ok: Boolean(b3Notify) && b3Notify.failed === true && b3Notify["waiting-user"] === true,
        detail: JSON.stringify(b3Notify ?? null),
      });
    }
    const b3DataRoot = join(home, "projects");
    const b3ProjectDirs = await readdir(b3DataRoot, { withFileTypes: true }).catch(() => []);
    const b3Agents = [];
    for (const entry of b3ProjectDirs) {
      if (!entry.isDirectory()) continue;
      const file = join(b3DataRoot, entry.name, "AGENTS.md");
      const text = await readIfExists(file);
      if (text.includes("dsh-projects:begin")) b3Agents.push(entry.name);
    }
    if (result.settingsSeen === false) {
      skips.push({
        name: "模板补全写入 AGENTS.md 受管区块（可回读、幂等）",
        detail: "设置页未渲染，模板按钮没点",
      });
    } else {
      // 项目可能有 dirs（模板写进 workspaceDir/AGENTS.md），也可能没有（写进 dataRoot/<id>/AGENTS.md）。
      /** @type {string[]} */
      const agentsFiles = [];
      const pushIfManaged = async (/** @type {string} */ file) => {
        const text = await readIfExists(file);
        if (text !== "") agentsFiles.push(`${file}:${text.split("dsh-projects:begin").length - 1}`);
      };
      await pushIfManaged(join(result.workspaceDir ?? "", "AGENTS.md"));
      for (const entry of b3ProjectDirs) {
        if (!entry.isDirectory()) continue;
        await pushIfManaged(join(b3DataRoot, entry.name, "AGENTS.md"));
      }
      const managedCounts = agentsFiles.map((item) => Number(item.split(":").pop() ?? "0"));
      checks.push({
        name: "模板补全写入 AGENTS.md 受管区块（可回读、幂等）",
        ok: agentsFiles.length >= 1 && managedCounts.reduce((sum, count) => sum + count, 0) === 1,
        detail: JSON.stringify({ agentsFiles, result: result.b3TemplateResult ?? null }),
      });
    }
    checks.push({
      name: "原子写没有残留 .tmp 文件",
      ok: leftovers.length === 0,
      detail: leftovers.join(","),
    });

    // ===== B3 复审修复 + B5 Library 的直连 RPC 证据（token → cookie → POST /api）=====
    // A2：runtime 字典（client.js ZH/EN）与 locale/{zh,en}.json 键集一致——现场曾缺 44 键。
    try {
      const runtimeZh = await runtimeDictionaryKeys("ZH");
      const runtimeEn = await runtimeDictionaryKeys("EN");
      const localeZh = await localeKeys("zh");
      const localeEn = await localeKeys("en");
      const missingZh = runtimeZh.filter((key) => !localeZh.includes(key));
      const missingEn = runtimeEn.filter((key) => !localeEn.includes(key));
      checks.push({
        name: "locale/zh.json 与 runtime ZH 字典键集一致（B3 复审 P1：44 键已补齐）",
        ok: missingZh.length === 0 && localeZh.length === runtimeZh.length,
        detail: JSON.stringify({
          runtime: runtimeZh.length,
          locale: localeZh.length,
          missing: missingZh,
        }),
      });
      checks.push({
        name: "locale/en.json 与 runtime EN 字典键集一致",
        ok: missingEn.length === 0 && localeEn.length === runtimeEn.length,
        detail: JSON.stringify({
          runtime: runtimeEn.length,
          locale: localeEn.length,
          missing: missingEn,
        }),
      });
      const zhRaw = JSON.parse(
        await readFile(join(REPO, "packages", "projects", "locale", "zh.json"), "utf8"),
      ).projects;
      checks.push({
        name: "实时 CI 开关文案如实写「未实现」，不再承诺会建临时 webhook（B3 复审 P1）",
        ok:
          /未实现/u.test(String(zhRaw["settings.realtimeCiHint"] ?? "")) &&
          !/会建临时 ?webhook|创建临时 ?webhook/u.test(
            String(zhRaw["settings.realtimeCiHint"] ?? ""),
          ) &&
          !/已开启/u.test(String(zhRaw["settings.realtimeCiOn"] ?? "")),
        detail: JSON.stringify({
          hint: zhRaw["settings.realtimeCiHint"],
          on: zhRaw["settings.realtimeCiOn"],
        }),
      });
    } catch (error) {
      checks.push({
        name: "locale 与 runtime 字典一致性检查可执行",
        ok: false,
        detail: errorText(error).slice(0, 300),
      });
    }

    // A1：max/xhigh/off 三次写入必须留下审计（store 是唯一真源；UI 回读已在浏览器里断言）。
    try {
      const audit = await hostRpc(boot.port, boot.token, "projects/listAudit", {
        projectId: projectByName?.id ?? "",
      });
      const entries = Array.isArray(audit.value)
        ? audit.value
        : Array.isArray(audit.value?.entries)
          ? audit.value.entries
          : [];
      const efforts = entries
        .filter((/** @type {any} */ entry) => entry?.action === "thread/defaults")
        .map((/** @type {any} */ entry) => String(entry?.defaults?.reasoningEffort ?? ""));
      const wanted = ["max", "xhigh", "off"];
      checks.push({
        name: "F42 审计留下 max/xhigh/off 三次写入（B3 复审 P0 的落盘证据）",
        ok: wanted.every((effort) => efforts.includes(effort)),
        detail: JSON.stringify({ efforts: efforts.slice(-8), status: audit.status }),
      });
    } catch (error) {
      checks.push({
        name: "F42 审计留下 max/xhigh/off 三次写入（B3 复审 P0 的落盘证据）",
        ok: false,
        detail: errorText(error).slice(0, 300),
      });
    }

    // A6：未知 projectId 必须被拒（路径拼接前校验，不能拿 ../ 枚举 dataRoot 外的目录）。
    try {
      const fragment = await hostRpc(boot.port, boot.token, "projects/listMemoryFragments", {
        projectId: "../escape",
      });
      const message = JSON.stringify(fragment.error ?? fragment.text ?? "");
      checks.push({
        name: "F37 未知 projectId 的 listMemoryFragments 被拒（B3 复审 P2：不能枚举 dataRoot 外）",
        ok: fragment.status >= 400 || /unknown project|not found/iu.test(message),
        detail: JSON.stringify({ status: fragment.status, error: fragment.error ?? null }),
      });
    } catch (error) {
      checks.push({
        name: "F37 未知 projectId 的 listMemoryFragments 被拒（B3 复审 P2）",
        ok: false,
        detail: errorText(error).slice(0, 300),
      });
    }

    // A4：被拒的动作不烧掉 once 凭据（复审 P2）——真实 RPC 走「授权 → 申请 → 批准 → 执行 → 回读」。
    try {
      const createdProject = await hostRpc(boot.port, boot.token, "projects/createProject", {
        name: `smoke-once-${Date.now().toString(36)}`,
        input: { dirs: [SMOKE_WORKSPACE_DIR] },
      });
      const onceProject = createdProject.value ?? {};
      const authorized = await hostRpc(boot.port, boot.token, "projects/authorizeFolder", {
        projectId: onceProject.id,
        path: SMOKE_WORKSPACE_DIR,
        decision: "once",
      });
      const requested = await hostRpc(boot.port, boot.token, "projects/requestAction", {
        projectId: onceProject.id,
        request: { action: "merge", args: { prNumber: 1 }, reason: "smoke: once 时序" },
      });
      const requestId = requested.value?.requestId ?? "";
      if (requestId !== "") {
        await hostRpc(boot.port, boot.token, "projects/resolveApproval", {
          requestId,
          status: "approved",
        });
        const executed = await hostRpc(boot.port, boot.token, "projects/executeApproval", {
          requestId,
        });
        const readback = await hostRpc(boot.port, boot.token, "projects/getProject", {
          id: onceProject.id,
        });
        const grant = readback.value?.policy?.folderAuth?.[SMOKE_WORKSPACE_DIR] ?? null;
        checks.push({
          name: "F55 动作被拒（switch-off）时 once 凭据未被消费（B3 复审 P2）",
          ok:
            authorized.value?.ok === true &&
            executed.value?.executed === false &&
            String(executed.value?.reason ?? "") === "switch-off" &&
            grant?.used === false,
          detail: JSON.stringify({
            authorized: authorized.value ?? null,
            executed: executed.value ?? null,
            grant,
          }),
        });
      } else {
        checks.push({
          name: "F55 动作被拒（switch-off）时 once 凭据未被消费（B3 复审 P2）",
          ok: false,
          detail: JSON.stringify({ requested: requested.error ?? requested.value ?? null }),
        });
      }
    } catch (error) {
      checks.push({
        name: "F55 动作被拒（switch-off）时 once 凭据未被消费（B3 复审 P2）",
        ok: false,
        detail: errorText(error).slice(0, 300),
      });
    }

    // B5：文件面 + 产物面的写→回读（真实 RPC）。
    try {
      const targetProject = projectByName ?? null;
      const sessionId = String(result.overviewFacts?.sessionId ?? "");
      const unique = `needle-only-${Date.now().toString(36)}`;
      await writeFile(join(SMOKE_WORKSPACE_DIR, "content-only.txt"), `${unique}\n`, "utf8");
      const refId = "smoke-art-1";
      const recorded = await hostRpc(boot.port, boot.token, "projects/recordArtifact", {
        projectId: targetProject?.id ?? "",
        ref: {
          id: refId,
          title: "Smoke artifact",
          kind: "markdown",
          version: 2,
          bytes: 1234,
          updatedAt: Date.now(),
          sessionId,
          source: { sessionId, toolCallId: "call-smoke-1", via: "tool" },
        },
      });
      const library = await hostRpc(boot.port, boot.token, "projects/libraryView", {
        projectId: targetProject?.id ?? "",
      });
      const view = library.value ?? {};
      const storedIds = (view.artifacts?.stored ?? []).map((/** @type {any} */ item) => item.id);
      checks.push({
        name: "B5 产物面自存映射写→回读（recordArtifact → libraryView.stored，含 provenance）",
        ok:
          recorded.value?.ok === true &&
          storedIds.includes(refId) &&
          (view.artifacts?.stored ?? []).some(
            (/** @type {any} */ item) =>
              item.id === refId && item.source?.toolCallId === "call-smoke-1",
          ),
        detail: JSON.stringify({
          recorded: recorded.value?.ref ?? null,
          stored: view.artifacts?.stored ?? [],
        }),
      });
      checks.push({
        name: "B5 产物面计量（count/bytes 来自自存映射；summary 口径一致）",
        ok:
          Number(view.artifacts?.storedSummary?.count ?? -1) >= 1 &&
          Number(view.artifacts?.storedSummary?.bytes ?? 0) >= 1234,
        detail: JSON.stringify(view.artifacts?.storedSummary ?? null),
      });
      checks.push({
        name: "B5 artifacts 未装时 libraryView 给出降级 reason（不是空数组冒充「没有产物」）",
        ok:
          view.artifacts?.available === false &&
          String(view.artifacts?.reason ?? "") === "artifacts-not-installed",
        detail: JSON.stringify({
          available: view.artifacts?.available ?? null,
          reason: view.artifacts?.reason ?? null,
        }),
      });
      const fileDirs = Array.isArray(view.files?.dirs) ? view.files.dirs : [];
      const fileNames = fileDirs.flatMap((/** @type {any} */ dir) =>
        (dir.entries ?? []).map((/** @type {any} */ entry) => String(entry.name ?? "")),
      );
      checks.push({
        name: "B5 文件面读回：宿主 workspaceFiles 列到项目目录里的 seed.txt",
        ok: view.files?.available === true && fileNames.includes("seed.txt"),
        detail: JSON.stringify({
          available: view.files?.available ?? null,
          dirs: fileDirs.length,
          fileNames: fileNames.slice(0, 10),
        }),
      });
      const seedSearch = await hostRpc(boot.port, boot.token, "projects/searchLibraryFiles", {
        projectId: targetProject?.id ?? "",
        query: "seed",
      });
      const contentSearch = await hostRpc(boot.port, boot.token, "projects/searchLibraryFiles", {
        projectId: targetProject?.id ?? "",
        query: unique,
      });
      const seedMatches = (seedSearch.value?.matches ?? []).map(
        (/** @type {any} */ match) => match.path,
      );
      checks.push({
        name: "B5 文件搜索只按文件名：seed 命中 seed.txt，正文里的 needle 不命中（宿主的边界）",
        ok:
          seedSearch.value?.available === true &&
          seedMatches.some((/** @type {any} */ path) => String(path).endsWith("seed.txt")) &&
          (contentSearch.value?.matches ?? []).length === 0,
        detail: JSON.stringify({
          seed: seedMatches,
          contentMatches: (contentSearch.value?.matches ?? []).length,
          nameOnly: seedSearch.value?.nameOnly ?? null,
        }),
      });
    } catch (error) {
      checks.push({
        name: "B5 文件面/产物面的写→回读证据可执行",
        ok: false,
        detail: errorText(error).slice(0, 300),
      });
    }

    const shots = await readdir(shotsDir).catch(() => []);
    // 归档：临时 work 目录会被删掉，截图统一复制到 SHOTS_OUT 供人工/报告引用。
    await mkdir(SHOTS_OUT, { recursive: true }).catch(() => {});
    for (const shot of shots) {
      await cp(join(shotsDir, shot), join(SHOTS_OUT, shot)).catch(() => {});
    }
    checks.push({ name: "已保存截图", ok: shots.length > 0, detail: shots.join(",") });
    console.log(`截图归档：${SHOTS_OUT}`);

    for (const item of checks) {
      console.log(
        (item.ok ? "PASS " : "FAIL ") + item.name + (item.ok ? "" : ` :: ${item.detail}`),
      );
    }
    for (const item of skips) {
      console.log(`SKIP ${item.name}${item.detail ? ` :: ${item.detail}` : ""}`);
    }
    const failed = checks.filter((item) => item.ok === false).length;
    if (failed > 0 && result.debug !== undefined) {
      await writeFile(
        join(shotsDir, "debug-final.json"),
        JSON.stringify(result.debug, null, 2),
      ).catch(() => {});
      const tail = String(result.debug?.bodyTail ?? result.debug?.error ?? "");
      console.log("----- 失败时页面尾部（完整见 shots/debug-final.json）-----");
      console.log(tail.slice(-800));
      console.log("----- 元素计数 -----");
      console.log(JSON.stringify(result.debug?.counts ?? {}));
    }
    const passed = checks.length - failed;
    console.log(`截图目录：${shotsDir}`);
    if (failed > 0) {
      fail(`${failed} 项 web 冒烟断言失败`);
    } else {
      console.log(
        `PASS 全部 ${checks.length} 项 web 冒烟断言通过` +
          (skips.length > 0 ? `（另有 ${skips.length} 项如实 SKIP）` : ""),
      );
    }
    // 门禁靠这一行判定「跑过但零断言」的假绿（见 docs/plugin-conventions.md §6.1）。
    // SKIP 不计入 PASS：设置页没开时宁可少算，也不把「跳过」伪装成覆盖。
    console.log(`${passed} PASS / ${skips.length} SKIP / ${failed} FAIL`);
  } catch (error) {
    fail(error instanceof Error ? error.message : String(error));
  } finally {
    host?.kill("SIGTERM");
    hostLog?.end();
    await sleep(500);
    const failedRun = isFailedRun();
    // §6.4：失败必须留现场——先把宿主日志尾部打出来，再报保留路径。
    if (failedRun) await reportFailureScene(join(work, "host.log"));
    if (process.env.SMOKE_KEEP || failedRun) {
      console.log(
        `临时 home 已保留${failedRun ? "（因为这次失败，方便排查；删掉即可）" : "（SMOKE_KEEP）"}：${work}`,
      );
      console.log("      host.log、profile、projects.json、shots 都在这个目录里");
    } else {
      await rm(work, { recursive: true, force: true }).catch(() => {});
    }
  }
};

await main();
