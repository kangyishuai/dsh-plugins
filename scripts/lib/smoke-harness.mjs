// @ts-check
// web 冒烟脚本的**宿主启动公共件**：命令探测、日志读取、等宿主打印访问地址。
//
// 为什么单独一个模块：7 个 web 冒烟脚本原先各抄一份 `hasCommand` / `readIfExists` / `waitForBoot`
// （其中 waitForBoot 约 20 行/份，语义还漂移过：有的 error 行返回、有的中断、有的数激活失败）。
// 现在统一成一个规格：
//   - 只认 /json/list 式的启动日志（parseBootUrl）；
//   - 日志出现 `error:` 或超时 → 抛错并带日志尾部（失败现场必须可诊断）；
//   - 返回 `{ port, token, text, activationFailures }`，`activationFailures` 数 `did not activate` 次数。
import { execFile, spawn } from "node:child_process";
import { appendFileSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { promisify } from "node:util";
import { sleep } from "./async-utils.mjs";
import { parseBootUrl } from "./host-boot.mjs";
import { reclaimTimedOutTaskSpace } from "./smoke-failure.mjs";

const exec = promisify(execFile);

/**
 * 本机是否有某个可执行命令（`which` 探测；缺失/PATH 不可执行都算没有）。
 * @param {string} cmd
 * @returns {Promise<boolean>}
 */
export async function hasCommand(cmd) {
  try {
    await exec("which", [cmd]);
    return true;
  } catch {
    return false;
  }
}

/**
 * 读一个可能还不存在的文件；不存在/不可读一律返回空串。
 * @param {string} file
 * @returns {Promise<string>}
 */
export async function readIfExists(file) {
  try {
    return await readFile(file, "utf8");
  } catch {
    return "";
  }
}

/**
 * 轮询宿主启动日志，等它打印访问地址。
 * @param {string} logPath
 * @param {number} timeoutMs
 * @returns {Promise<{ port: number, token: string, text: string, activationFailures: number }>}
 */
export async function waitForBoot(logPath, timeoutMs) {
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

/**
 * 在 `ego-browser nodejs` 里跑一份浏览器脚本，带外部超时与 TaskSpace 兜底回收。
 *
 * 为什么需要它：ego-browser 被 SIGTERM 时浏览器脚本没机会跑 finally，TaskSpace 会漏；
 * 所以 Node 侧必须自己记超时、杀进程、回收。8 个 web 冒烟原先各写一份（约 25–35 行/份）。
 * @param {{
 *   script: string,
 *   scriptPath: string,
 *   timeoutMs?: number,
 *   spaceHint?: string,
 *   marker?: RegExp,
 *   debugTail?: number,
 * }} options
 * @returns {Promise<{ raw: string, timedOut: boolean, resultJson: string | null }>}
 */
export async function runEgoBrowser(options) {
  const {
    script,
    scriptPath,
    timeoutMs = 300_000,
    spaceHint = "",
    marker = /SMOKE_RESULT (\{.*\})/u,
    debugTail = 12_000,
  } = options;
  await writeFile(scriptPath, script);
  let timedOut = false;
  const raw = await new Promise((resolve) => {
    const child = spawn("ego-browser", ["nodejs"], { stdio: ["pipe", "pipe", "pipe"] });
    let out = "";
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGTERM");
    }, timeoutMs);
    child.stdout.on("data", (chunk) => {
      out += String(chunk);
    });
    child.stderr.on("data", (chunk) => {
      out += String(chunk);
    });
    child.on("close", () => {
      clearTimeout(timer);
      resolve(out);
    });
    void readFile(scriptPath).then((buffer) => child.stdin.end(buffer));
  });
  if (timedOut) await reclaimTimedOutTaskSpace(spaceHint);
  if (process.env.SMOKE_DEBUG) console.log(String(raw).slice(-debugTail));
  const match = String(raw).match(marker);
  return { raw, timedOut, resultJson: match ? String(match[1]).trim() : null };
}

/**
 * 启动一个临时 DSH 宿主，并把日志逐块 append 到 logPath（waitForBoot 立刻能读到）。
 * 统一 9 个 web 冒烟的「spawn + 日志 + 等启动」三段：此前有 WriteStream / chunks+flush /
 * stdout 内存累积三种写法，失败现场（host.log）因此不一致。
 * @param {{
 *   home: string,
 *   logPath: string,
 *   profile?: string,
 *   args?: string[],
 *   cwd?: string,
 *   env?: NodeJS.ProcessEnv,
 *   extraEnv?: Record<string, string | undefined>,
 *   timeoutMs?: number,
 * }} options
 * @returns {Promise<{
 *   host: import("node:child_process").ChildProcess,
 *   boot: { port: number, token: string, text: string, activationFailures: number },
 * }>}
 */
export async function startDshHost(options) {
  const { home, logPath, profile, args, cwd, extraEnv = {}, timeoutMs = 120_000 } = options;
  // 使用调用方清理过的完整环境，避免把刚刚删除的模型凭据又从父进程带回来。
  const env = { ...(options.env ?? process.env), ...extraEnv, DSH_HOME: home };
  /** @type {any} */
  const argv = args ?? ["--profile", profile ?? "", "--port", "0", "--no-open"];
  const host = spawn("dsh", argv, {
    env,
    cwd,
    stdio: ["ignore", "pipe", "pipe"],
  });
  appendFileSync(logPath, "");
  host.stdout?.on("data", (/** @type {any} */ chunk) => appendFileSync(logPath, String(chunk)));
  host.stderr?.on("data", (/** @type {any} */ chunk) => appendFileSync(logPath, String(chunk)));
  const boot = await waitForBoot(logPath, timeoutMs);
  return { host, boot };
}

/**
 * 停掉临时冒烟宿主并等待退出，避免 finally 里 rm 临时 home 时与宿主落盘竞态。
 * @param {import("node:child_process").ChildProcess | null | undefined} host
 */
export async function stopDshHost(host) {
  if (!host || host.exitCode !== null || host.signalCode !== null) return;
  await new Promise((resolve) => {
    let done = false;
    /** @type {NodeJS.Timeout | undefined} */
    let timer;
    const finish = () => {
      if (done) return;
      done = true;
      if (timer) clearTimeout(timer);
      resolve(undefined);
    };
    timer = setTimeout(() => {
      try {
        host.kill("SIGKILL");
      } catch {
        /* ignore */
      }
      finish();
    }, 5000);
    host.once("exit", finish);
    try {
      host.kill("SIGTERM");
    } catch {
      finish();
    }
  });
}
