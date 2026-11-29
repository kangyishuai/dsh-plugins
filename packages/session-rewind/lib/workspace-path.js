// @ts-check
// 工作区路径校验原语（**纯函数，不访问文件系统**）：把工具传入的路径解释成相对 cwd 的 POSIX 路径，
// 并拒绝逃逸、拒绝 `.git` / `node_modules`。
//
// 为什么单独一个模块：捕获层（判能不能追踪）与文件引擎（算相对路径）都要用；符号链接与
// canonical 检查不放这里（那需要 IO，见 capture.js 的 resolveWorkspacePath）。

import path from "node:path";

import { SKIP_REASONS } from "./reasons.js";

/**
 * @param {string} cwd 会话工作目录（绝对路径）
 * @param {unknown} input 工具传入的路径（相对或绝对）
 * @returns {{ok: true, relPath: string, absPath: string} | {ok: false, reason: string}}
 */
export function safeRelativePath(cwd, input) {
  if (typeof cwd !== "string" || cwd.length === 0) {
    return { ok: false, reason: SKIP_REASONS.invalidCwd };
  }
  if (typeof input !== "string" || input.length === 0 || input.includes("\0")) {
    return { ok: false, reason: SKIP_REASONS.invalidPath };
  }
  const root = path.resolve(cwd);
  const target = path.isAbsolute(input) ? path.resolve(input) : path.resolve(root, input);
  const relative = path.relative(root, target);
  if (relative.length === 0) return { ok: false, reason: SKIP_REASONS.invalidPath };
  if (relative.startsWith("..") || path.isAbsolute(relative)) {
    return { ok: false, reason: SKIP_REASONS.outsideCwd };
  }
  const relPath = relative.split(path.sep).join("/");
  for (const segment of relPath.split("/")) {
    if (segment === ".git" || segment === "node_modules") {
      return { ok: false, reason: SKIP_REASONS.excluded };
    }
  }
  return { ok: true, relPath, absPath: target };
}

/**
 * 判断 `target` 是否在 `root` 内（含相等）。
 * @param {string} root
 * @param {string} target
 * @returns {boolean}
 */
export function isInside(root, target) {
  const relative = path.relative(root, target);
  return relative.length === 0 || (!relative.startsWith("..") && !path.isAbsolute(relative));
}
