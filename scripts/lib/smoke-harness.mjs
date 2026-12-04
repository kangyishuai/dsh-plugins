// @ts-check
// web 冒烟脚本的**宿主启动公共件**：命令探测、日志读取、等宿主打印访问地址。
//
// 为什么单独一个模块：7 个 web 冒烟脚本原先各抄一份 `hasCommand` / `readIfExists` / `waitForBoot`
// （其中 waitForBoot 约 20 行/份，语义还漂移过：有的 error 行返回、有的中断、有的数激活失败）。
// 现在统一成一个规格：
//   - 只认 /json/list 式的启动日志（parseBootUrl）；
//   - 日志出现 `error:` 或超时 → 抛错并带日志尾部（失败现场必须可诊断）；
//   - 返回 `{ port, token, text, activationFailures }`，`activationFailures` 数 `did not activate` 次数。
import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { promisify } from "node:util";
import { sleep } from "./async-utils.mjs";
import { parseBootUrl } from "./host-boot.mjs";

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
