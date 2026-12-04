// @ts-check
// 路径解析。数据根解析是**跨包规范副本**：语义与实现文本以 docs/architecture/cross-cutting.md 为准，
// 由 scripts/check-architecture.mjs 逐字节校验，不要在这里单独改（要改先改文档，再同步所有副本）。
// 其余函数是本包自己的目录布局，可以按需增删。
import { homedir } from "node:os";
import { resolve } from "node:path";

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

/**
 * 用户主目录：`$HOME` → `$USERPROFILE`（Windows）→ `homedir()`。
 *
 * 为什么集中在这里：别处直接读 `process.env.HOME ?? process.env.USERPROFILE` 会让
 * 「测试注入」与「跨平台回退」两件事各写一遍；`paths.js` 是本包的路径权威，环境读取也只在这里。
 * @param {NodeJS.ProcessEnv} [env]
 * @param {string} [home]
 * @returns {string}
 */
export function homeDir(env = process.env, home = homedir()) {
  const fromEnv = typeof env?.HOME === "string" && env.HOME !== "" ? env.HOME : "";
  if (fromEnv !== "") return fromEnv;
  const fromWin =
    typeof env?.USERPROFILE === "string" && env.USERPROFILE !== "" ? env.USERPROFILE : "";
  return fromWin !== "" ? fromWin : home;
}

/** 本插件在数据根下的目录名（唯一权威）。 */
export const PLUGIN_DIR = "casefile";

/**
 * 解析 casefile 的数据目录（ADR 0034）。
 *
 * 优先级：
 * 1. `pluginDataDir`：直接指定插件目录；
 * 2. `dataRoot`：**DSH 数据根**，插件目录落 `<dataRoot>/casefile`；
 * 3. 未配置：`<DSH_HOME>/casefile`（默认行为）。
 *
 * 旧语义（`dataRoot` = 插件目录）已移除（兼容窗口 = 立即移除）：显式配置过的用户把值挪到
 * `pluginDataDir` 即可，或把数据移到 `<dataRoot>/casefile` 下。
 * @param {Record<string, unknown> | undefined} config
 * @param {NodeJS.ProcessEnv} [env] 环境变量（测试可注入）。
 * @param {string} [home] 用户主目录（测试可注入）。
 * @returns {string}
 */
export function casefileRoot(config, env = process.env, home = homedir()) {
  const pluginDir = config?.pluginDataDir;
  if (typeof pluginDir === "string" && pluginDir.trim() !== "") return resolve(pluginDir.trim());
  const configured = config?.dataRoot;
  if (typeof configured === "string" && configured.trim() !== "")
    return resolve(configured.trim(), PLUGIN_DIR);
  return resolve(resolveDataRoot(config, env, home), PLUGIN_DIR);
}
