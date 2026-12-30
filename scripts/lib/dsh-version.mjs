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
const VERSION_TOKEN_RE = new RegExp(DSH_VERSION_SOURCE, "gu");
const RUNTIME_FILE_RE = new RegExp(`^(${DSH_VERSION_SOURCE})\\.md$`, "u");
const LEADING_VERSION_RE = new RegExp(`^\\s*[\\x60*_]*${DSH_VERSION_SOURCE}`, "u");
const VERIFIED_BADGE_RE = /badge\/verified%20on%20DSH-([^"'\s)?#]+)/gu;
const VERIFIED_BADGE_URL_RE = /badge\/verified%20on%20DSH-[^"'\s)?#]+/gu;

/**
 * @typedef {{ major: number, minor: number, patch: number, prerelease: string[] }} ParsedDshVersion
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
  const [major, minor, patch] = /** @type {string} */ (core).split(".").map(Number);
  return {
    major: /** @type {number} */ (major),
    minor: /** @type {number} */ (minor),
    patch: /** @type {number} */ (patch),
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
  const core = a.major - b.major || a.minor - b.minor || a.patch - b.patch;
  if (core !== 0) return core;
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
      const diff = Number(x) - Number(y);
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
 * 稳定版数字本身歧义太大（插件 README 里也有大量插件版本号），只有出现在明确的
 * DSH 语境里才算 DSH 版本引用；预发布标识（rc/alpha/beta）仍然全文匹配，保持旧行为。
 * @param {string} line @param {number} index @param {string} version @returns {boolean}
 */
function hasExplicitDshContext(line, index, version) {
  if (line.includes(`runtime/${version}.md`)) return true;
  const before = line.slice(0, index);
  if (/DSH(?:\s*(?:desktop|桌面版|version|版本))?\s*[:：]?\s*[`*_]*$/iu.test(before)) return true;
  return /宿主(?:版本|桌面版)?\s*[:：]?\s*[`*_]*$/u.test(before);
}

/**
 * 抽出一段文档里的 DSH 版本引用（按出现顺序，重复保留）：
 * - 任何带预发布标识的版本（rc/alpha/beta/…）全文匹配；
 * - 稳定版只认 DSH 语境：兼容表的 DSH 列、`DSH 0.4.0` / `宿主 0.4.0` 前缀、
 *   `runtime/0.4.0.md` 路径，以及 `verified on DSH` 徽章（解码后）；
 * - 兼容表之外的插件版本号（如 `0.6.10`）不算 DSH 版本引用。
 * @param {string} text
 * @returns {string[]}
 */
export function dshVersionReferences(text) {
  /** @type {string[]} */
  const versions = verifiedBadgeVersions(text);
  const masked = text.replace(VERIFIED_BADGE_URL_RE, (match) => " ".repeat(match.length));
  let dshColumn = -1;
  /** @type {"none" | "header" | "body"} */
  let tableState = "none";
  const lines = masked.split("\n");
  for (let lineIndex = 0; lineIndex < lines.length; lineIndex += 1) {
    const line = lines[lineIndex];
    if (!/^\s*\|/u.test(line)) {
      if (line.trim() !== "") {
        tableState = "none";
        dshColumn = -1;
      }
    } else if (isTableSeparator(line)) {
      if (tableState === "header") tableState = "body";
    } else {
      const nextLine = lines[lineIndex + 1] ?? "";
      if (isTableSeparator(nextLine)) {
        dshColumn = tableCells(line).findIndex(
          (cell) => /DSH/iu.test(cell) && !/(?:plugin|插件)/iu.test(cell),
        );
        tableState = "header";
      } else if (tableState === "none") {
        const cells = tableCells(line);
        if (LEADING_VERSION_RE.test(cells[0] ?? "")) {
          // 无表头的小夹具（兼容表列顺序同仓库：版本在首列）也按首列识别。
          dshColumn = 0;
          tableState = "body";
        } else {
          dshColumn = cells.findIndex(
            (cell) => /DSH/iu.test(cell) && !/(?:plugin|插件)/iu.test(cell),
          );
          tableState = "header";
        }
      } else if (tableState === "header") {
        // Markdown 表格通常有分隔行；若缺了分隔行，第二行就是数据行。
        tableState = "body";
      }
    }
    for (const match of line.matchAll(VERSION_TOKEN_RE)) {
      const index = match.index ?? 0;
      let version = String(match[0]);
      // `0.4.0-rc.2.md` 里的 `.md` 在语法上也能当预发布标识；文件名场景要剥掉扩展名。
      if (version.endsWith(".md") && isDshVersion(version.slice(0, -3))) {
        version = version.slice(0, -3);
      }
      const cellPrefix = line.slice(line.lastIndexOf("|", index - 1) + 1, index);
      const inDshColumn =
        tableState === "body" &&
        dshColumn >= 0 &&
        cellIndexAt(line, index) === dshColumn &&
        /^\s*[`*_]*$/u.test(cellPrefix);
      if (version.includes("-") || inDshColumn || hasExplicitDshContext(line, index, version)) {
        versions.push(version);
      }
    }
  }
  return versions;
}
