// @ts-check
// DSH 版本号的唯一解析/比较处：目标运行时（AGENTS.md）、docs/runtime 文件名、
// README 里的版本引用与 shields 徽章都走这里，不再各写一套只认 `-rc.N` 的正则。
//
// 支持 SemVer 2.0.0 的 `<major>.<minor>.<patch>[-<prerelease>]`（稳定版与一般预发布版，
// 至少 rc/alpha/beta，按 semver 优先级比较）。不接 build metadata（`+...`）：DSH 发布版本
// 不带它，遇到就当非法版本拒绝，避免静默忽略一个会影响文件名与徽章编码的后缀。

const NUMERIC_IDENTIFIER = "(?:0|[1-9]\\d*)";
const PRERELEASE_IDENTIFIER = "(?:0|[1-9]\\d*|\\d*[A-Za-z-][0-9A-Za-z-]*)";
const PRERELEASE = `${PRERELEASE_IDENTIFIER}(?:\\.${PRERELEASE_IDENTIFIER})*`;

/**
 * 可嵌入其它正则的 DSH 版本匹配源（不带锚点与标志位）。
 * 例：`0.4.0`、`0.4.0-rc.2`、`0.4.0-alpha.1`、`0.4.0-beta`。
 * @type {string}
 */
export const DSH_VERSION_SOURCE = `${NUMERIC_IDENTIFIER}\\.${NUMERIC_IDENTIFIER}\\.${NUMERIC_IDENTIFIER}(?:-${PRERELEASE})?`;

const EXACT_VERSION_RE = new RegExp(`^${DSH_VERSION_SOURCE}$`, "u");
// 候选 token 故意放宽（含非法后缀如 +build、.0、前导零标识），再交给 isDshVersion 二次校验；
// 边界保证不会从 `v0.4.0`、`0.4.0.0` 这类更大 token 里截出合法前缀。
const VERSION_CANDIDATE_SOURCE = "\\d+\\.\\d+\\.\\d+(?:[.+-][0-9A-Za-z+-]*)*";
const VERSION_CANDIDATE_RE = new RegExp(
  `(?<![0-9A-Za-z.+-])(${VERSION_CANDIDATE_SOURCE})(?![0-9A-Za-z.+-])`,
  "gu",
);
const RUNTIME_FILE_RE = new RegExp(`^(${DSH_VERSION_SOURCE})\\.md$`, "u");
const LEADING_VERSION_RE = new RegExp(`^\\s*[\\x60*_]*(${VERSION_CANDIDATE_SOURCE})`, "u");
const VERIFIED_BADGE_RE = /badge\/verified%20on%20DSH-([^"'\s)?#]+)/gu;
const VERIFIED_BADGE_URL_RE = /badge\/verified%20on%20DSH-[^"'\s)?#]+/gu;

/**
 * 核心段与预发布数字标识都保存为十进制字符串，避免超过 Number.MAX_SAFE_INTEGER 时丢精度。
 * @typedef {{ core: [string, string, string], prerelease: string[] }} ParsedDshVersion
 */

/**
 * 严格解析 DSH 版本号；非法版本返回 null，由调用方决定报错方式。
 * @param {string} value
 * @returns {ParsedDshVersion | null}
 */
function parseDshVersion(value) {
  if (!EXACT_VERSION_RE.test(value)) return null;
  const hyphen = value.indexOf("-");
  const core = hyphen === -1 ? value : value.slice(0, hyphen);
  const prerelease = hyphen === -1 ? "" : value.slice(hyphen + 1);
  const parts = /** @type {string} */ (core).split(".");
  return {
    core: [parts[0], parts[1], parts[2]],
    prerelease: prerelease === "" ? [] : prerelease.split("."),
  };
}

/**
 * 是否是合法的 DSH 版本（稳定版或预发布版；不接受 build metadata）。
 * @param {string} value
 * @returns {boolean}
 */
export function isDshVersion(value) {
  return parseDshVersion(value) !== null;
}

/**
 * 比较两个无前导零的十进制非负整数串（SemVer 数字标识没有前导零）。
 * @param {string} left @param {string} right
 * @returns {number}
 */
function compareDecimalStrings(left, right) {
  if (left.length !== right.length) return left.length < right.length ? -1 : 1;
  if (left === right) return 0;
  return left < right ? -1 : 1;
}

/**
 * 按 SemVer 2.0.0 优先级比较两个 DSH 版本（<0 / 0 / >0）。
 * 稳定版高于同核心的预发布版；预发布标识逐段比较：纯数字按数值、数字低于字母数字、
 * 字母数字按 ASCII，前缀相同则标识少的更小（alpha < alpha.1）。
 * @param {string} left @param {string} right
 * @returns {number}
 */
export function compareDshVersions(left, right) {
  const a = parseDshVersion(left);
  const b = parseDshVersion(right);
  if (a === null) throw new Error(`不是合法的 DSH 版本：${left}`);
  if (b === null) throw new Error(`不是合法的 DSH 版本：${right}`);
  for (let i = 0; i < 3; i += 1) {
    const diff = compareDecimalStrings(a.core[i], b.core[i]);
    if (diff !== 0) return diff;
  }
  if (a.prerelease.length === 0 || b.prerelease.length === 0) {
    if (a.prerelease.length === b.prerelease.length) return 0;
    return a.prerelease.length === 0 ? 1 : -1;
  }
  for (let i = 0; i < Math.max(a.prerelease.length, b.prerelease.length); i += 1) {
    const x = a.prerelease[i];
    const y = b.prerelease[i];
    if (x === undefined) return -1;
    if (y === undefined) return 1;
    const xNumeric = /^\d+$/u.test(x);
    const yNumeric = /^\d+$/u.test(y);
    if (xNumeric && yNumeric) {
      const diff = compareDecimalStrings(x, y);
      if (diff !== 0) return diff;
    } else if (xNumeric) {
      return -1;
    } else if (yNumeric) {
      return 1;
    } else if (x !== y) {
      return x < y ? -1 : 1;
    }
  }
  return 0;
}

/**
 * docs/runtime/ 文件名 → 版本号；不是版本勘察记录返回 null。
 * @param {string} name
 * @returns {string | null}
 */
export function runtimeVersionOfFile(name) {
  return RUNTIME_FILE_RE.exec(name)?.[1] ?? null;
}

/**
 * 从一组 docs/runtime 文件名里按 semver 选出最新版本；没有合法文件时返回 ""。
 * @param {string[]} names
 * @returns {string}
 */
export function latestRuntimeVersionOfFiles(names) {
  let latest = "";
  for (const name of names) {
    const version = runtimeVersionOfFile(name);
    if (version === null) continue;
    if (latest === "" || compareDshVersions(version, latest) > 0) latest = version;
  }
  return latest;
}

/**
 * shields.io 静态徽章的 message 段解码。
 * 入参是 `verified%20on%20DSH-` 之后的整段（含末尾颜色码）：先剥掉
 * `-<6 位十六进制颜色>`，再把 shields 对连字符的转义 `--` 还原成 `-`。
 * 稳定版没有 `--`，原样返回；预发布版如 `0.4.0--rc.2-4b6bfb` → `0.4.0-rc.2`。
 * @param {string} encoded
 * @returns {string}
 */
export function decodeShieldsBadgeVersion(encoded) {
  return encoded.replace(/-[0-9a-fA-F]{6}$/u, "").replace(/--/gu, "-");
}

/**
 * 从 Markdown / HTML 文本里抽出所有 `verified on DSH` 徽章的版本（已解码）。
 * @param {string} text
 * @returns {string[]}
 */
export function verifiedBadgeVersions(text) {
  return [...text.matchAll(VERIFIED_BADGE_RE)].map((match) =>
    decodeShieldsBadgeVersion(String(match[1])),
  );
}

/** @param {string} line @returns {boolean} */
function isTableSeparator(line) {
  const cells = line.trim().replace(/^\|/u, "").replace(/\|$/u, "").split("|");
  return cells.length > 0 && cells.every((cell) => /^\s*:?-{3,}:?\s*$/u.test(cell));
}

/** @param {string} line @returns {string[]} */
function tableCells(line) {
  return line.trim().replace(/^\|/u, "").replace(/\|$/u, "").split("|");
}

/** @param {string} line @param {number} index @returns {number} */
function cellIndexAt(line, index) {
  return line.slice(0, index).split("|").length - 2;
}

/**
 * 规范化候选 token：剥离句末点与 `runtime/<版本>.md` 的扩展名（仅当前缀是合法版本）。
 * @param {string} raw
 * @returns {string}
 */
function normalizeVersionCandidate(raw) {
  let version = raw;
  const withoutTrailingDots = version.replace(/\.+$/u, "");
  if (withoutTrailingDots !== version && isDshVersion(withoutTrailingDots)) {
    version = withoutTrailingDots;
  }
  // 先无条件剥掉 `.md` 扩展名，再做 isDshVersion 校验；否则非法版本写在
  // `runtime/0.4.0-rc.02.md` 时会因 `.md` 留在 token 里而匹配不到路径语境、被静默跳过。
  if (version.endsWith(".md")) {
    version = version.slice(0, -3);
  }
  return version;
}

/**
 * 单元格开头的版本候选（用于兼容表 DSH 列/无表头单版本列推断）。
 * @param {string} cell
 * @returns {string | null}
 */
function leadingVersionOfCell(cell) {
  const match = LEADING_VERSION_RE.exec(cell);
  return match === null ? null : normalizeVersionCandidate(match[1]);
}

/**
 * 表头里 DSH 版本的列号（排除 Plugin/插件 列）。没有表头时返回 -1，不猜固定列。
 * @param {string} line
 * @returns {number}
 */
function dshColumnOfHeaderLine(line) {
  return tableCells(line).findIndex(
    (cell) => /DSH/iu.test(cell) && !/(?:plugin|插件)/iu.test(cell),
  );
}

/**
 * 无表头时按列内容推断：只有恰好一列以版本号开头才把它当作版本列；
 * 两列都像版本（例如 plugin-first 的 `| 0.6.0 | 0.4.0 |`）不猜，交给明确表头。
 * @param {string} line
 * @returns {number}
 */
function inferHeaderlessDshColumn(line) {
  const versionColumns = tableCells(line)
    .map((cell, index) => (leadingVersionOfCell(cell) === null ? -1 : index))
    .filter((index) => index >= 0);
  return versionColumns.length === 1 ? versionColumns[0] : -1;
}

/**
 * 明确的 DSH 语境：`DSH 0.4.0` / `宿主 0.4.0` 前缀、`runtime/0.4.0.md` 路径。
 * 稳定版只用这些严格语境，避免把插件版本号与旧文案里的裸数字当成 DSH 版本。
 * @param {string} line @param {number} index @param {string} version @returns {boolean}
 */
function hasExplicitDshContext(line, index, version) {
  if (line.includes(`runtime/${version}.md`)) return true;
  const before = line.slice(0, index);
  if (/DSH(?:\s*(?:desktop|桌面版|version|版本))?\s*[:：]?\s*[`*_]*$/iu.test(before)) return true;
  return /宿主(?:版本|桌面版)?\s*[:：]?\s*[`*_]*$/u.test(before);
}

/**
 * 预发布版在非表格正文里的弱 DSH 语境（旧 rc 真实文档里有 9 处这种写法）：
 * `host`/`desktop` 相关的同一行、`Verified on`、中文「已验证」、`宿主`/`桌面版`。
 * 插件自身的预发布版本（如 `0.6.8-beta.1`）没有这些语境时不算 DSH 版本。
 * @param {string} line @param {number} index @param {number} length @returns {boolean}
 */
function hasDshPrereleaseContext(line, index, length) {
  const before = line.slice(Math.max(0, index - 80), index);
  const after = line.slice(index + length, index + length + 80);
  const window = `${before} ${after}`;
  if (/verified on/iu.test(window) || /已验证/u.test(window)) return true;
  if (/宿主|桌面版/u.test(window)) return true;
  return /\b(?:host|desktop)\b/iu.test(window);
}

/**
 * @typedef {{ version: string, valid: boolean }} DshVersionReference
 */

/**
 * 扫描文档里的 DSH 版本引用（按出现顺序，重复保留）。候选 token 用边界匹配完整文本，
 * 再经 isDshVersion 二次校验；非法候选（如 `0.4.0+build.1` / `0.4.0-rc.02` / `0.4.0.0`）
 * 会保留完整 token 并标记 valid=false，由调用方决定是否报错。
 * @param {string} text
 * @returns {DshVersionReference[]}
 */
export function scanDshVersionReferences(text) {
  /** @type {DshVersionReference[]} */
  const references = verifiedBadgeVersions(text).map((version) => ({
    version,
    valid: isDshVersion(version),
  }));
  const masked = text.replace(VERIFIED_BADGE_URL_RE, (match) => " ".repeat(match.length));
  let dshColumn = -1;
  /** @type {"none" | "header" | "body"} */
  let tableState = "none";
  const lines = masked.split("\n");
  for (let lineIndex = 0; lineIndex < lines.length; lineIndex += 1) {
    const line = lines[lineIndex];
    const isTableLine = /^\s*\|/u.test(line);
    if (!isTableLine) {
      if (line.trim() !== "") {
        tableState = "none";
        dshColumn = -1;
      }
    } else if (isTableSeparator(line)) {
      if (tableState === "header") tableState = "body";
    } else {
      const nextLine = lines[lineIndex + 1] ?? "";
      if (isTableSeparator(nextLine)) {
        dshColumn = dshColumnOfHeaderLine(line);
        tableState = "header";
      } else if (tableState === "none") {
        const inferred = inferHeaderlessDshColumn(line);
        if (inferred >= 0) {
          dshColumn = inferred;
          tableState = "body";
        } else {
          dshColumn = dshColumnOfHeaderLine(line);
          tableState = dshColumn >= 0 ? "header" : "body";
        }
      } else if (tableState === "header") {
        // Markdown 表格通常有分隔行；若缺了分隔行，第二行就是数据行。
        tableState = "body";
      }
    }
    for (const match of line.matchAll(VERSION_CANDIDATE_RE)) {
      const raw = String(match[1] ?? match[0]);
      const index = match.index ?? 0;
      const version = normalizeVersionCandidate(raw);
      const valid = isDshVersion(version);
      const cellIndex = isTableLine ? cellIndexAt(line, index) : -1;
      const cellPrefix = isTableLine ? line.slice(line.lastIndexOf("|", index - 1) + 1, index) : "";
      const inDshColumn =
        isTableLine &&
        tableState === "body" &&
        dshColumn >= 0 &&
        cellIndex === dshColumn &&
        /^\s*[`*_]*$/u.test(cellPrefix);
      const explicit = hasExplicitDshContext(line, index, version);
      let prereleaseContext = false;
      if (raw.includes("-")) {
        if (isTableLine) {
          // 表格里弱语境只截当前单元格，不能跨到 Notes/相邻列（否则插件列 beta 会被 Notes 的 host 误收）。
          const cellStart = line.lastIndexOf("|", index - 1) + 1;
          const nextPipe = line.indexOf("|", index + raw.length);
          const cellEnd = nextPipe === -1 ? line.length : nextPipe;
          prereleaseContext = hasDshPrereleaseContext(
            line.slice(cellStart, cellEnd),
            index - cellStart,
            raw.length,
          );
        } else {
          prereleaseContext = hasDshPrereleaseContext(line, index, raw.length);
        }
      }
      if (inDshColumn || explicit || prereleaseContext) references.push({ version, valid });
    }
  }
  return references;
}

/**
 * 抽出一段文档里的合法 DSH 版本引用（按出现顺序，重复保留）：
 * - 兼容表 DSH 列（按表头识别；无表头多版本列不猜）里单元格开头的版本；
 * - 显式 DSH 语境：`DSH 0.4.0` / `宿主 0.4.0` 前缀、`runtime/0.4.0.md` 路径；
 * - 预发布版的弱 DSH 语境（`Verified on`、附近 host/宿主 等）；
 * - `verified on DSH` 徽章（解码后）。
 * 插件版本号（如 `0.6.10` / `0.6.8-beta.1`）不在这些语境里时不算 DSH 版本引用。
 * @param {string} text
 * @returns {string[]}
 */
export function dshVersionReferences(text) {
  return scanDshVersionReferences(text)
    .filter((reference) => reference.valid)
    .map((reference) => reference.version);
}

/**
 * 兼容表 DSH 列里作为单元格起始版本出现过的版本号。按表头识别 DSH 列并排除
 * Plugin/插件 列；无表头的多版本列表不猜列，无表头的单版本列才按内容推断。
 * @param {string} text
 * @returns {Set<string>}
 */
export function compatibilityDshVersions(text) {
  /** @type {Set<string>} */
  const versions = new Set();
  let dshColumn = -1;
  /** @type {"none" | "header" | "body"} */
  let tableState = "none";
  const lines = text.split("\n");
  for (let lineIndex = 0; lineIndex < lines.length; lineIndex += 1) {
    const line = lines[lineIndex];
    if (!/^\s*\|/u.test(line)) {
      if (line.trim() !== "") {
        tableState = "none";
        dshColumn = -1;
      }
      continue;
    }
    if (isTableSeparator(line)) {
      if (tableState === "header") tableState = "body";
      continue;
    }
    const nextLine = lines[lineIndex + 1] ?? "";
    if (isTableSeparator(nextLine)) {
      dshColumn = dshColumnOfHeaderLine(line);
      tableState = "header";
      continue;
    }
    if (tableState === "none") {
      const inferred = inferHeaderlessDshColumn(line);
      if (inferred >= 0) {
        dshColumn = inferred;
        tableState = "body";
      } else {
        dshColumn = dshColumnOfHeaderLine(line);
        tableState = dshColumn >= 0 ? "header" : "body";
      }
    } else if (tableState === "header") {
      tableState = "body";
    }
    if (tableState === "body" && dshColumn >= 0) {
      const cell = tableCells(line)[dshColumn];
      if (cell !== undefined) {
        const version = leadingVersionOfCell(cell);
        if (version !== null && isDshVersion(version)) versions.add(version);
      }
    }
  }
  return versions;
}
