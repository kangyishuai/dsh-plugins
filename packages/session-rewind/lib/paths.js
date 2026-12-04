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

/** 本插件在数据根下的目录名（唯一权威）。 */
export const PLUGIN_DIR = "session-rewind";

/**
 * 本包的私有目录（entries / blobs / trash / rescues 都在它下面）。
 * 传入的是**已解析**的数据根：布局是包自己的事，解析规则只在上面那一块。
 * @param {string} dataRoot
 * @returns {string}
 */
export function pluginDataDir(dataRoot) {
  return resolve(dataRoot, PLUGIN_DIR);
}
