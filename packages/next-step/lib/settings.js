// @ts-check
// 插件设置：落在 DSH 数据根下一个 JSON 文件，host 每次生成前重读（1s 缓存）。
// 单独成文件是为了让「关闭 = 不再发起请求」可被冒烟脚本直接验证：改文件即可，不需要重启宿主。
import { join } from "node:path";

import { serializeByPath } from "./fs-atomic.js";
import { DEFAULT_BASE_TOKENS } from "./generation-budget.js";
import { readPrivateSettingsFile, writePrivateSettingsJsonAtomic } from "./private-storage.js";
import { isCardTier } from "./scheme.js";

/** 设置文件名（位于数据根下，与 dsh-input-prediction 的落盘方式一致）。 */
export const SETTINGS_FILE = "next-step.settings.json";

/** 当前设置结构版本：v2 起有 schemaVersion / cardThreshold / telemetry；v3 调低预算默认值；v4 提高预算/超时默认值。 */
export const SETTINGS_SCHEMA_VERSION = 4;

/** v1 时代的 `maxCardsPerSession` 默认值（迁移时只动这个值，见 migrateSettings）。 */
export const LEGACY_MAX_CARDS = 30;

/** v2 时代的 `maxCardsPerSession` 默认值（v3 起默认 60；等于 120 的旧文件跟着迁移）。 */
export const LEGACY_MAX_CARDS_V2 = 120;

/** v3 及更早的输出预算默认值（推理模型会把它全花在推理块上、正文为空，v4 起默认 2000）。 */
export const LEGACY_MAX_TOKENS = 500;

/** v3 及更早的生成超时默认值（v4 起默认 45s，给推理模型的单次调用留足时间）。 */
export const LEGACY_TIMEOUT_MS = 20000;

/**
 * 默认设置：卡片开、幽灵关、出卡档位 balanced、每会话最多 60 张卡、采集开。
 *
 * 预算默认值为什么是 60（AUD-NS-02）：真实 14 天数据里单会话峰值 80 张、≥20 张的 23 个会话
 * 占了全部卡片的 82%，而 120 这个上限从来没有被碰到（budget 闸 0 命中）——旋钮没人调，
 * 默认值就决定了实际体验。60 只裁掉最长会话的尾部，配合「旧卡折叠成一行」一起收噪音。
 */
export const DEFAULT_SETTINGS = Object.freeze({
  schemaVersion: SETTINGS_SCHEMA_VERSION,
  enabled: true,
  card: true,
  ghost: false,
  cardThreshold: "could",
  maxCardsPerSession: 60,
  pauseUntil: 0,
  // 20s 对推理模型偏紧（一次卡片补全常 5–15s，空输出升级重试会叠加），默认提到 45s。
  timeoutMs: 45000,
  // 500 在被推理块吃光时会稳定产出空文本（2026-11-28 zhinao/deepseek-v4.1-flash 实测）；
  // 2000 足够「推理 + 卡片 JSON」，且只是上限、不会让卡片本身变长。
  // 与兜底预算同源：见 generation-budget.js 的 DEFAULT_BASE_TOKENS。
  maxTokens: DEFAULT_BASE_TOKENS,
  provider: "",
  model: "",
  contextMessages: 12,
  telemetry: true,
});

/** 数值字段的夹紧区间。 */
const LIMITS = Object.freeze({
  maxCardsPerSession: [0, 1000],
  timeoutMs: [3000, 120000],
  maxTokens: [128, 4000],
  contextMessages: [4, 40],
});

/** 字符串字段的最大长度（防止配置里塞进一整段 prompt）。 */
const MAX_STRING = 200;

/**
 * 数据根下的设置文件路径。
 * @param {string} home 数据根（DSH_HOME 或 profile 数据目录）
 * @returns {string}
 */
export function settingsPath(home) {
  return join(home, SETTINGS_FILE);
}

/**
 * 日志钩子自身失败不能把设置读写的降级路径变成异常或未处理 rejection。
 * @param {{ warn?: (message: string) => unknown } | undefined} logger
 * @param {string} message
 * @returns {Promise<void>}
 */
async function warnSafely(logger, message) {
  try {
    // await 同时覆盖 logger.warn 同步抛错与返回 rejected Promise。
    await logger?.warn?.(message);
  } catch {
    // 日志钩子失败时仍由调用方返回既有降级结果（默认值 / merged）。
  }
}

/**
 * 把一个数字字段夹紧到合法区间并取整。
 * @param {unknown} value
 * @param {number} fallback
 * @param {number} min
 * @param {number} max
 * @returns {number}
 */
function clampNumber(value, fallback, min, max) {
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.round(n)));
}

/**
 * 规整任意输入为合法设置：未知键丢弃、类型不符回落默认、数字夹紧、字符串截断。
 * @param {unknown} raw 原始设置（文件内容或 RPC patch 的合并结果）
 * @returns {typeof DEFAULT_SETTINGS}
 */
export function normalizeSettings(raw) {
  const input = raw !== null && typeof raw === "object" ? /** @type {any} */ (raw) : {};
  /** @type {any} */
  const out = { ...DEFAULT_SETTINGS };
  for (const key of ["enabled", "card", "ghost", "telemetry"]) {
    if (typeof input[key] === "boolean") out[key] = input[key];
  }
  // 档位是枚举：非法值回落默认档位（而不是"永不出卡"或"每轮都出"）
  if (isCardTier(input.cardThreshold)) out.cardThreshold = input.cardThreshold;
  for (const key of /** @type {(keyof typeof LIMITS)[]} */ (Object.keys(LIMITS))) {
    const [min, max] = LIMITS[key];
    out[key] = clampNumber(input[key], DEFAULT_SETTINGS[key], min, max);
  }
  out.pauseUntil = clampNumber(input.pauseUntil, 0, 0, Number.MAX_SAFE_INTEGER);
  for (const key of ["provider", "model"]) {
    const value = typeof input[key] === "string" ? input[key].trim() : "";
    out[key] = value.length > MAX_STRING ? value.slice(0, MAX_STRING) : value;
  }
  out.schemaVersion = SETTINGS_SCHEMA_VERSION;
  return /** @type {typeof DEFAULT_SETTINGS} */ (out);
}

/**
 * 旧版设置 → 当前版本（纯函数，便于单测）。
 *
 * 原则：**只迁移「恰好等于旧默认值」的字段**，用户显式设过的值一律不动。
 * 1. 文件没有 `schemaVersion`（v1）：一次性补上版本号并写回；
 *    `maxCardsPerSession` 恰好是 v1 默认 30 时换成当前默认值。
 * 2. `schemaVersion: 2`（v2 时代）：`maxCardsPerSession` 恰好是 v2 默认 120 时换成当前默认值
 *    （60，见 DEFAULT_SETTINGS 的注释）；其它值（含用户显式设的 120 之外的值）不动。
 * 3. `schemaVersion: 3`（v3 时代）：`maxTokens` 恰好是旧默认 500 → 2000；
 *    `timeoutMs` 恰好是旧默认 20000 → 45000（推理模型一次补全常 5–15s，叠加恢复会超 20s）。
 * 4. 已是当前版本：只做规整，不迁移。
 * @param {unknown} raw 文件内容
 * @returns {{ settings: typeof DEFAULT_SETTINGS, migrated: boolean }}
 */
export function migrateSettings(raw) {
  const input = raw !== null && typeof raw === "object" ? /** @type {any} */ (raw) : null;
  if (input === null) return { settings: { ...DEFAULT_SETTINGS }, migrated: false };
  if (input.schemaVersion === SETTINGS_SCHEMA_VERSION) {
    return { settings: normalizeSettings(input), migrated: false };
  }
  /** @type {any} */
  const patched = { ...input };
  const from =
    Number.isSafeInteger(input.schemaVersion) && /** @type {number} */ (input.schemaVersion) >= 1
      ? /** @type {number} */ (input.schemaVersion)
      : 1;
  if (from < 2 && patched.maxCardsPerSession === LEGACY_MAX_CARDS) {
    patched.maxCardsPerSession = DEFAULT_SETTINGS.maxCardsPerSession;
  }
  if (from === 2 && patched.maxCardsPerSession === LEGACY_MAX_CARDS_V2) {
    patched.maxCardsPerSession = DEFAULT_SETTINGS.maxCardsPerSession;
  }
  if (from < 4) {
    // 只迁移「恰好等于旧默认值」的字段：用户显式改过的不动。
    if (patched.maxTokens === LEGACY_MAX_TOKENS) patched.maxTokens = DEFAULT_SETTINGS.maxTokens;
    if (patched.timeoutMs === LEGACY_TIMEOUT_MS) patched.timeoutMs = DEFAULT_SETTINGS.timeoutMs;
  }
  return { settings: normalizeSettings(patched), migrated: true };
}

/**
 * 读设置文件原文；不存在或损坏时返回 `{ raw: null }`（绝不抛错，避免拖垮插件加载）。
 * @param {{ home: string, logger?: { warn?: (message: string) => unknown } }} options
 * @returns {Promise<{ raw: any | null, exists: boolean }>}
 */
export async function readSettingsFile({ home, logger }) {
  const file = settingsPath(home);
  try {
    const text = await readPrivateSettingsFile(home);
    if (text === null) return { raw: null, exists: false };
    return { raw: JSON.parse(text), exists: true };
  } catch (error) {
    const code = /** @type {any} */ (error)?.code;
    const message = error instanceof Error ? error.message : String(error);
    await warnSafely(logger, `next-step: cannot read ${file}: ${message}`);
    return { raw: null, exists: code !== "ENOENT" };
  }
}

/**
 * 读取设置并附带「是否需要写回迁移结果」的标记（service 用这个）。
 * @param {{ home: string, logger?: { warn?: (message: string) => unknown } }} options
 * @returns {Promise<{ settings: typeof DEFAULT_SETTINGS, migrated: boolean, exists: boolean }>}
 */
export async function loadSettingsWithMeta({ home, logger }) {
  const { raw, exists } = await readSettingsFile({ home, logger });
  if (raw === null) return { settings: { ...DEFAULT_SETTINGS }, migrated: false, exists };
  const { settings, migrated } = migrateSettings(raw);
  return { settings, migrated, exists };
}

/**
 * 读取设置文件；不存在或损坏时返回默认值。
 * @param {{ home: string, logger?: { warn?: (message: string) => unknown } }} options
 * @returns {Promise<typeof DEFAULT_SETTINGS>}
 */
export async function loadSettings({ home, logger }) {
  const { settings } = await loadSettingsWithMeta({ home, logger });
  return settings;
}

/**
 * 合并并原子写入设置（tmp + rename），返回写入后的完整设置。
 * @param {{ home: string, patch: unknown, logger?: { warn?: (message: string) => unknown } }} options
 * @returns {Promise<typeof DEFAULT_SETTINGS>}
 */
export async function saveSettings({ home, patch, logger }) {
  const file = settingsPath(home);
  // 读-改-写整段串行：设置页与命令同时保存时，后写的不能把先写的字段吞掉。
  return serializeByPath(file, async () => {
    const current = await loadSettings({ home, logger });
    const merged = normalizeSettings({ ...current, .../** @type {any} */ (patch ?? {}) });
    try {
      // 外层 serializeByPath 已负责读-改-写顺序；私有原子写不再对同一路径二次入队。
      await writePrivateSettingsJsonAtomic(home, merged);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      await warnSafely(logger, `next-step: cannot write ${file}: ${message}`);
    }
    return merged;
  });
}
