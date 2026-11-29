// @ts-check
// 路径解析：数据根解析是跨包规范副本（见 docs/architecture/cross-cutting.md）；
// 其余是本包自己的目录布局。所有函数接受显式 dataRoot，便于在 mkdtemp 里测试。
import { homedir } from "node:os";
import { join, resolve } from "node:path";

// >>> canonical:start data-root
/**
 * 数据根：config.dataRoot → $DSH_HOME → ~/.dsh。永远返回绝对路径，不创建目录。
 * @param {{ dataRoot?: unknown } | Record<string, unknown> | undefined} [config] 插件配置。
 * @param {NodeJS.ProcessEnv} [env] 环境变量（测试可注入）。
 * @param {string} [home] 用户主目录（测试可注入）。
 * @returns {string} 绝对路径。
 */
export function resolveDataRoot(config, env = process.env, home = homedir()) {
  const configured =
    config && typeof config === "object" && "dataRoot" in config ? config.dataRoot : undefined;
  if (typeof configured === "string" && configured.trim() !== "") return resolve(configured.trim());
  const fromEnv = typeof env?.DSH_HOME === "string" ? env.DSH_HOME.trim() : "";
  if (fromEnv !== "") return resolve(fromEnv);
  return resolve(home, ".dsh");
}
// <<< canonical:end data-root

/** 会话 id 的传输安全形态，拒绝 "." ".." 与路径分隔符。 */
const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9_$.-]{0,127}$/u;

/**
 * 本插件在数据根下的目录名（**唯一权威**）。
 *
 * 目录名原来在 `paths.js` 与 `settings.js` 各写一份：改目录名时漏改一处，就会出现
 * 「设置写进 A 目录、历史读 B 目录」的静默错位。
 */
export const PLUGIN_DIR = "btw";

/** @param {string} dataRoot @returns {string} */
export function btwRoot(dataRoot) {
  return join(dataRoot, PLUGIN_DIR);
}

/**
 * 一个父会话的历史文件路径。父会话 id 不安全时返回 undefined（不落盘）。
 * @param {string} dataRoot
 * @param {string} parentSessionId
 * @returns {string | undefined}
 */
export function historyFile(dataRoot, parentSessionId) {
  const id = String(parentSessionId ?? "");
  if (!SAFE_ID.test(id)) return undefined;
  return join(btwRoot(dataRoot), `${id}.jsonl`);
}
