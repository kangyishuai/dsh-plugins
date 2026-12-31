// @ts-check
// 界面偏好的持久化：目前只有一项 —— 删除确认框里「同时删除子会话」的初值。
// 为什么落在宿主侧而不是 localStorage：DSH Web 以 127.0.0.1:<随机端口> 作为 origin，
// 端口一变 localStorage 就是另一份，用户会看到「明明上次勾了却又没勾」。
// 放的规则：坏文件、坏字段一律静默回落到默认值 —— 偏好永远不该阻断一次删除。
import { join } from "node:path";

import { serializeByPath } from "./fs-atomic.js";
import { requireInside, trashRoot } from "./paths.js";
import { readPrivateFile, writePrivateJsonAtomic } from "./private-storage.js";

/** 偏好文件版本号。加字段是兼容的；改语义必须递增，读到不认识的版本直接回落默认值。 */
const PREFERENCES_VERSION = 1;

/**
 * 默认偏好。级联删除默认关闭：ADR 0003 要求「删不删子会话由用户决定」，
 * 记忆只是把用户上一次的决定带过来，不能凭空把默认值改成 true。
 * @type {{ version: number, cascadeChildren: boolean }}
 */
export const DEFAULT_PREFERENCES = Object.freeze({
  version: PREFERENCES_VERSION,
  cascadeChildren: false,
});

/**
 * 偏好文件路径（就在回收站根下，跟审计日志、回执放一起）。
 * @param {string} dataRoot
 * @returns {string}
 */
export function preferencesPath(dataRoot) {
  return requireInside(dataRoot, join(trashRoot(dataRoot), "preferences.json"));
}

/**
 * 把任意输入收敛成一份合法偏好。只认显式 `true`，其余一切（缺失、类型错、老版本）都算 false。
 * @param {unknown} value
 * @returns {{ version: number, cascadeChildren: boolean }}
 */
export function normalizePreferences(value) {
  const record = value && typeof value === "object" ? /** @type {any} */ (value) : {};
  const version = Number.isInteger(record.version) ? record.version : PREFERENCES_VERSION;
  const known = version === PREFERENCES_VERSION;
  return {
    version: PREFERENCES_VERSION,
    cascadeChildren: known && record.cascadeChildren === true,
  };
}

/**
 * 识别坏字段（只用于告警，回落规则仍由 normalizePreferences 决定）。
 * @param {unknown} value
 * @returns {string | null}
 */
function preferencesIssue(value) {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return "not an object";
  const record = /** @type {Record<string, unknown>} */ (value);
  if (!Number.isInteger(record.version) || record.version !== PREFERENCES_VERSION) {
    return "unsupported version";
  }
  if (record.cascadeChildren !== undefined && typeof record.cascadeChildren !== "boolean") {
    return "invalid cascadeChildren";
  }
  return null;
}

/**
 * 读取偏好。文件不存在是正常情况（首次使用）；损坏文件/坏字段/不安全路径（符号链接、
 * 非普通文件、越界）都告警并回落默认值，绝不跟随链接目标。
 * @param {string} dataRoot
 * @param {{ warn?: (message: string) => void }} [logger]
 * @returns {Promise<{ version: number, cascadeChildren: boolean }>}
 */
export async function readPreferences(dataRoot, logger) {
  const file = preferencesPath(dataRoot);
  let raw;
  try {
    raw = await readPrivateFile(dataRoot, file);
  } catch (error) {
    logger?.warn?.(`session-delete: cannot read ${file}: ${String(error)}`);
    return { ...DEFAULT_PREFERENCES };
  }
  if (raw === null) return { ...DEFAULT_PREFERENCES };
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    logger?.warn?.(`session-delete: ignoring malformed ${file}: ${String(error)}`);
    return { ...DEFAULT_PREFERENCES };
  }
  const issue = preferencesIssue(parsed);
  if (issue !== null) {
    logger?.warn?.(`session-delete: ignoring invalid preferences in ${file}: ${issue}`);
  }
  return normalizePreferences(parsed);
}

/**
 * 写入偏好：合并补丁 → 校验 → 原子写（临时文件 + rename）。
 * 原子写是必要的：半写文件会让下一次读取回落到默认值，等于用户的选择被静默丢弃。
 * @param {string} dataRoot
 * @param {Record<string, unknown>} patch
 * @param {{ warn?: (message: string) => void }} [logger]
 * @returns {Promise<{ version: number, cascadeChildren: boolean }>}
 */
export async function writePreferences(dataRoot, patch, logger) {
  const file = preferencesPath(dataRoot);
  // 读-改-写整段串行：同一进程里两个面板同时改偏好时，后写的不能丢先写的字段。
  return serializeByPath(file, async () => {
    const current = await readPreferences(dataRoot, logger);
    const next = normalizePreferences({ ...current, ...(patch ?? {}) });
    // 写入守卫拒绝符号链接/非普通文件/硬链接。canonical writeFileAtomic 先按 umask 创建
    // 临时文件、再 chmod 0600 后 rename；临时文件位于已收紧为 0700 的 session-trash 根内，
    // 短暂窗口受私有根保护，崩溃残留由下次启动迁移收紧为 0600。
    await writePrivateJsonAtomic(dataRoot, file, next);
    return next;
  });
}
