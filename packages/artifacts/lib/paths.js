// @ts-check
// 路径解析。数据根解析是**跨包规范副本**：语义与实现文本以 docs/architecture/cross-cutting.md 为准，
// 由 scripts/check-architecture.mjs 逐字节校验，不要在这里单独改（要改先改文档，再同步所有副本）。
// 其余函数是本包自己的目录布局，可以按需增删。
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
 * 本插件在数据根下的目录名（**唯一权威**）。
 *
 * 目录名原来只在 `store.js` 里手拼两处（`artifacts/` 与 `artifacts-trash/`）。这两个名字是
 * 数据布局的一部分：`paths.js` 说「其余函数是本包自己的目录布局」，所以它们该住在这里。
 */
export const PLUGIN_DIR = "artifacts";

/** artifacts 存放目录。 @param {string} dataRoot @returns {string} */
export function artifactsDir(dataRoot) {
  return join(dataRoot, PLUGIN_DIR);
}

/** 回收站目录（ADR 0002：删除默认移入这里）。 @param {string} dataRoot @returns {string} */
export function artifactsTrashDir(dataRoot) {
  return join(dataRoot, `${PLUGIN_DIR}-trash`);
}
