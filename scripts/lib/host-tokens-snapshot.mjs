// @ts-check
// 宿主主题 token 快照的**读取侧**（快照文件路径 + 解析）。
//
// 为什么在 lib/：`host-tokens.mjs` 是生成快照的 CLI（需要本机装了 DSH、读 app.asar），
// 而 `check-plugins.mjs` 只需要**读**快照做校验。后者 import 前者会把「生成器」的运行环境要求
// 带进校验路径，也把两个 CLI 焊在一起——读取侧放 lib/ 之后，校验只依赖一个纯读模块。

import { readFileSync } from "node:fs";
import { join } from "node:path";

import { REPO_ROOT } from "./repo.mjs";

/** 快照文件：由 host-tokens.mjs 生成、check-plugins.mjs 读取。 */
export const SNAPSHOT_PATH = join(REPO_ROOT, "scripts", "lib", "host-theme-tokens.json");

/**
 * 读取仓库里的快照。
 * @param {string} [path]
 * @returns {{ meta: Record<string, unknown>, tokens: string[] }}
 */
export function readSnapshot(path = SNAPSHOT_PATH) {
  const raw = JSON.parse(readFileSync(path, "utf8"));
  const tokens = Array.isArray(raw.tokens) ? raw.tokens : [];
  return { meta: raw._meta ?? {}, tokens };
}
