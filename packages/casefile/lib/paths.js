// @ts-check
// 路径解析。数据根解析是**跨包规范副本**：语义与实现文本以 docs/architecture/cross-cutting.md 为准，
// 由 scripts/check-architecture.mjs 逐字节校验，不要在这里单独改（要改先改文档，再同步所有副本）。
// 其余函数是本包自己的目录布局，可以按需增删。
import { existsSync } from "node:fs";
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
 * 旧 `dataRoot` 语义的布局标记：这些条目只会在「dataRoot 就是插件目录」时出现在它下面。
 * @param {string} dir
 * @returns {boolean}
 */
export function looksLikeLegacyCasefileLayout(dir) {
  return ["projects", "trash", "audit.jsonl", "last-opened.json"].some((name) =>
    existsSync(join(dir, name)),
  );
}

/**
 * 解析 casefile 的数据目录（ADR 0034）。
 *
 * 优先级：
 * 1. `pluginDataDir`：直接指定插件目录（新字段，等价旧 `dataRoot` 语义）；
 * 2. `dataRoot`：**全局数据根**，落 `<dataRoot>/casefile`；
 *    兼容窗口内，若它下面已经是旧布局（`projects/`、`trash/` 等），仍按旧语义使用并标记 `legacy`；
 * 3. 未配置：`<DSH_HOME>/casefile`（默认行为）。
 * @param {Record<string, unknown> | undefined} config
 * @param {NodeJS.ProcessEnv} [env]
 * @param {string} [home]
 * @returns {{ root: string, legacy: boolean }}
 */
export function casefileRootInfo(config, env = process.env, home = homedir()) {
  const pluginDir = config?.pluginDataDir;
  if (typeof pluginDir === "string" && pluginDir.trim() !== "")
    return { root: resolve(pluginDir.trim()), legacy: false };
  const configured = config?.dataRoot;
  if (typeof configured === "string" && configured.trim() !== "") {
    const dir = resolve(configured.trim());
    // 兼容窗口（一个发布版本）：显式 dataRoot 指向旧布局时按旧语义继续工作，由 service 告警。
    if (looksLikeLegacyCasefileLayout(dir)) return { root: dir, legacy: true };
    return { root: resolve(dir, PLUGIN_DIR), legacy: false };
  }
  return { root: resolve(resolveDataRoot(config, env, home), PLUGIN_DIR), legacy: false };
}

/**
 * 同上，只要目录（大多数调用方只关心路径）。
 * @param {Record<string, unknown> | undefined} config
 * @param {NodeJS.ProcessEnv} [env]
 * @param {string} [home]
 * @returns {string}
 */
export function casefileRoot(config, env = process.env, home = homedir()) {
  return casefileRootInfo(config, env, home).root;
}
