// @ts-check
// **工件元数据与载荷的纯函数层**：类型/扩展名/MIME 判定、meta 规整、字节统计、归属、筛选，
// 以及把写入输入解码成「类型 + MIME + 扩展名 + 真实字节」。
//
// 为什么单独一个模块（ADR 0028 判据 1）：这些函数**不碰任何状态**——没有数据根、没有写队列、
// 没有文件句柄，全是「给一个值，算出另一个值」。原先它们和有状态的 `createArtifactStore` 挤在
// 同一个 1,000+ 行文件里，读的人分不清哪些会写盘。
//
// 依赖方向（单向）：`artifact-types.js`（零依赖内核） ← `artifact-meta.js` ← `store.js`。
import {
  ARTIFACT_KINDS,
  ArtifactError,
  IMAGE_EXT,
  KIND_INFO,
  MAX_BYTES,
} from "./artifact-types.js";

/**
 * @typedef {import("./artifact-types.js").ArtifactMeta} ArtifactMeta
 * @typedef {import("./artifact-types.js").ArtifactSource} ArtifactSource
 * @typedef {import("./artifact-types.js").ArtifactVersion} ArtifactVersion
 * @typedef {import("./artifact-types.js").ListOptions} ListOptions
 * @typedef {import("./artifact-types.js").WriteInput} WriteInput
 */

/**
 * 合法 artifact id：单段目录名。
 * 拒绝路径分隔符、控制字符、`.`/`..` 和一切以点开头的名字——这是防「`%2F` 解码成 `/` 后
 * `join(dir, id)` 逃出数据根」的第一道闸（第二道在 `assertSafeArtifactId` 里核对解析结果）。
 * @param {unknown} id
 * @returns {boolean}
 */
export function isSafeArtifactId(id) {
  if (typeof id !== "string" || id === "" || id === "." || id === "..") return false;
  if (id.startsWith(".")) return false;
  if (id.includes("/") || id.includes("\\")) return false;
  for (const char of id) {
    const code = char.codePointAt(0) ?? 0;
    if (code < 0x20 || code === 0x7f) return false;
  }
  return true;
}

/**
 * 把标题变成可用作目录名的 slug；中文标题保留（文件系统支持），只去掉分隔符与危险字符。
 * @param {string} title
 * @returns {string}
 */
export function slugify(title) {
  const base = String(title ?? "")
    .trim()
    .toLowerCase()
    // 点开头的标题（`.env audit`、`.gitignore report`）在生成侧就收敛掉前导点：
    // id 校验严格要求"不以点开头"（防隐藏目录/`..` 穿越），不能反过来把它当非法输入拒掉。
    .replace(/^\.+/u, "")
    .replace(/[\s/\\:*?"<>|]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
  return base === "" ? "artifact" : base;
}

/** @param {unknown} value @returns {string | undefined} */
export function optionalText(value) {
  if (typeof value !== "string") return undefined;
  const text = value.trim();
  return text === "" ? undefined : text;
}

/** @param {unknown} value @returns {number | undefined} */
function optionalNumber(value) {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

/**
 * 规范化类型名：大小写不敏感；不认识返回 undefined（由调用方决定是报错还是回退 html）。
 * @param {unknown} value
 * @returns {string | undefined}
 */
export function normalizeKind(value) {
  const text = optionalText(value)?.toLowerCase();
  return text !== undefined && ARTIFACT_KINDS.includes(/** @type {any} */ (text))
    ? text
    : undefined;
}

/**
 * 类型 → 默认 MIME；image 的 MIME 由具体格式决定，这里只给兜底。
 * @param {string} kind
 * @returns {string}
 */
export function defaultMime(kind) {
  return KIND_INFO[kind]?.mime ?? KIND_INFO.html.mime;
}

/**
 * 类型（+ 具体 MIME）→ 落盘扩展名。
 * @param {string} kind
 * @param {string} [mime]
 * @returns {string}
 */
export function extFor(kind, mime) {
  if (kind === "image") {
    const image = mime === undefined ? undefined : IMAGE_EXT[mime];
    if (image !== undefined) return image;
    return KIND_INFO.image.ext;
  }
  return KIND_INFO[kind]?.ext ?? KIND_INFO.html.ext;
}

/**
 * 该类型是否按 UTF-8 文本读写（图片必须走 Buffer，否则会被转码破坏）。
 * @param {string} kind
 * @returns {boolean}
 */
export function isTextKind(kind) {
  return (KIND_INFO[kind] ?? KIND_INFO.html).text;
}

/**
 * 从二进制头部认图片格式：`data:` URL 前缀缺失时靠它兜底。
 * @param {Buffer} data
 * @returns {string | undefined}
 */
export function sniffImageMime(data) {
  if (
    data.length >= 8 &&
    data.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
  )
    return "image/png";
  if (data.length >= 3 && data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff)
    return "image/jpeg";
  if (data.length >= 4 && data.subarray(0, 4).toString("latin1") === "GIF8") return "image/gif";
  if (
    data.length >= 12 &&
    data.subarray(0, 4).toString("latin1") === "RIFF" &&
    data.subarray(8, 12).toString("latin1") === "WEBP"
  )
    return "image/webp";
  const head = data.subarray(0, 512).toString("utf8").trimStart().toLowerCase();
  if (head.startsWith("<svg") || (head.startsWith("<?xml") && head.includes("<svg")))
    return "image/svg+xml";
  return undefined;
}

/** meta.json 的结构版本。改字段语义要 +1 并写迁移（读侧 `normalizeMeta` 归一）。 */
export const META_SCHEMA = 1;

/**
 * 把磁盘上的 meta 规范成当前形状：旧 meta（无 kind / 无归属 / 无 ext）照样能读。
 * 不写回磁盘，只影响读出来的对象；下一次写入时会自然升级。
 * @param {unknown} raw
 * @returns {ArtifactMeta | undefined}
 */
export function normalizeMeta(raw) {
  if (raw === null || typeof raw !== "object") return undefined;
  const input = /** @type {any} */ (raw);
  const id = optionalText(input.id);
  if (id === undefined) return undefined;
  const kind = normalizeKind(input.kind) ?? "html";
  const mime = optionalText(input.mime) ?? defaultMime(kind);
  const ext =
    optionalText(input.ext) !== undefined && /^[a-z0-9]{1,8}$/u.test(String(input.ext))
      ? String(input.ext)
      : extFor(kind, mime);
  /** @type {ArtifactVersion[]} */
  const versions = [];
  if (Array.isArray(input.versions)) {
    for (const item of input.versions) {
      if (item === null || typeof item !== "object") continue;
      const version = optionalNumber(item.version);
      if (version === undefined || !Number.isInteger(version) || version < 1) continue;
      versions.push({
        version,
        bytes: optionalNumber(item.bytes) ?? 0,
        sha256: typeof item.sha256 === "string" ? item.sha256 : "",
        at: optionalNumber(item.at) ?? 0,
        ...(item.source === undefined ? {} : { source: normalizeSource(item.source) }),
      });
    }
  }
  versions.sort((a, b) => a.version - b.version);
  const declared = optionalNumber(input.latest);
  const latest =
    declared !== undefined && Number.isInteger(declared) && declared >= 0
      ? declared
      : (versions[versions.length - 1]?.version ?? 0);
  const now = Date.now();
  const meta = {
    ...input,
    id,
    title: optionalText(input.title) ?? "Artifact",
    kind,
    mime,
    ext,
    latest,
    createdAt: optionalNumber(input.createdAt) ?? versions[0]?.at ?? now,
    updatedAt: optionalNumber(input.updatedAt) ?? versions[versions.length - 1]?.at ?? now,
    versions,
    projectId: optionalText(input.projectId),
    sessionId: optionalText(input.sessionId),
    threadId: optionalText(input.threadId),
    source: normalizeSource(input.source),
    archived: input.archived === true ? true : undefined,
    archivedAt: optionalNumber(input.archivedAt),
  };
  return /** @type {ArtifactMeta} */ (meta);
}

/**
 * @param {unknown} raw
 * @returns {ArtifactSource | undefined}
 */
export function normalizeSource(raw) {
  if (raw === null || typeof raw !== "object") return undefined;
  const input = /** @type {any} */ (raw);
  const source = {
    sessionId: optionalText(input.sessionId),
    toolCallId: optionalText(input.toolCallId),
    via: optionalText(input.via),
  };
  if (source.sessionId === undefined && source.toolCallId === undefined && source.via === undefined)
    return undefined;
  return /** @type {ArtifactSource} */ (source);
}

/**
 * 最新版本的字节数（列表里的 `bytes` 一直是这个含义，0.1.0 就是这么算的）。
 * @param {ArtifactMeta} meta
 * @returns {number}
 */
export function latestBytes(meta) {
  const version = meta.versions.find((item) => item.version === meta.latest);
  return version?.bytes ?? meta.versions[meta.versions.length - 1]?.bytes ?? 0;
}

/**
 * 所有版本字节数之和（"这个工件占了多少盘"）。
 * @param {ArtifactMeta} meta
 * @returns {number}
 */
export function totalBytes(meta) {
  return meta.versions.reduce(
    (sum, item) => sum + (Number.isFinite(item.bytes) ? item.bytes : 0),
    0,
  );
}

/**
 * 项目级/全局汇总：条数与体积。
 * `bytes` 一律是各工件**最新版本**字节数之和，与行里的 `bytes` 同一口径。
 * @param {ArtifactMeta[]} rows
 * @returns {{ count: number, bytes: number, byProject: Array<{ projectId: string | null, count: number, bytes: number }> }}
 */
export function summarizeArtifacts(rows) {
  /** @type {Map<string, { projectId: string | null, count: number, bytes: number }>} */
  const buckets = new Map();
  let bytes = 0;
  for (const meta of rows) {
    const size = latestBytes(meta);
    bytes += size;
    const projectId = optionalText(meta.projectId) ?? null;
    const key = projectId ?? "";
    const bucket = buckets.get(key) ?? { projectId, count: 0, bytes: 0 };
    bucket.count += 1;
    bucket.bytes += size;
    buckets.set(key, bucket);
  }
  const byProject = [...buckets.values()].sort((a, b) => b.bytes - a.bytes);
  return { count: rows.length, bytes, byProject };
}

/**
 * 把写入输入解析成「类型 + MIME + 扩展名 + 真实字节」。
 * 2 MiB 上限按**解码后的真实字节**算（base64 字符数不算数）。
 * @param {WriteInput} input
 * @param {string} [fallbackKind] 追加时继承已有工件的类型（调用方不必重复传 kind）
 * @returns {{ kind: string, mime: string, ext: string, data: Buffer }}
 */
export function resolvePayload(input, fallbackKind) {
  const kind =
    normalizeKind(input.kind) ??
    (Buffer.isBuffer(input.data) ? "image" : (normalizeKind(fallbackKind) ?? "html"));
  if (kind === "image") {
    const data = Buffer.isBuffer(input.data) ? input.data : Buffer.alloc(0);
    const declared = optionalText(input.mime);
    const mime =
      (declared !== undefined && IMAGE_EXT[declared] !== undefined
        ? declared
        : sniffImageMime(data)) ?? undefined;
    if (mime === undefined)
      throw new ArtifactError(
        "artifacts/unsupported-kind",
        `unsupported image type: ${declared ?? "unknown"}`,
      );
    if (data.length === 0) throw new ArtifactError("artifacts/invalid", "artifact image is empty");
    if (data.length > MAX_BYTES)
      throw new ArtifactError(
        "artifacts/too-large",
        `artifact image is ${data.length} bytes, over the ${MAX_BYTES} limit`,
      );
    return { kind, mime, ext: extFor(kind, mime), data };
  }
  const text = typeof input.content === "string" ? input.content : (input.html ?? "");
  const data = Buffer.from(String(text), "utf8");
  if (data.length === 0)
    throw new ArtifactError(
      "artifacts/invalid",
      kind === "html" ? "artifact html is empty" : `artifact ${kind} is empty`,
    );
  if (data.length > MAX_BYTES)
    throw new ArtifactError(
      "artifacts/too-large",
      `artifact ${kind === "html" ? "html" : kind} is ${data.length} bytes, over the ${MAX_BYTES} limit`,
    );
  return { kind, mime: defaultMime(kind), ext: extFor(kind), data };
}

/**
 * @param {WriteInput} input
 * @returns {Partial<ArtifactMeta>}
 */
export function attributionOf(input) {
  /** @type {Partial<ArtifactMeta>} */
  const patch = {};
  const projectId = optionalText(input.projectId);
  const sessionId = optionalText(input.sessionId);
  const threadId = optionalText(input.threadId);
  const source = normalizeSource(input.source);
  if (projectId !== undefined) patch.projectId = projectId;
  if (sessionId !== undefined) patch.sessionId = sessionId;
  if (threadId !== undefined) patch.threadId = threadId;
  if (source !== undefined) patch.source = source;
  return patch;
}

/**
 * 只补 meta 上**缺失**的归属字段：append 不覆盖首次产生的项目/会话/来源。
 * @param {ArtifactMeta} meta
 * @param {Partial<ArtifactMeta>} patch
 * @returns {Partial<ArtifactMeta>}
 */
export function fillAttribution(meta, patch) {
  /** @type {any} */
  const out = {};
  for (const key of ["projectId", "sessionId", "threadId", "source"]) {
    const value = /** @type {any} */ (patch)[key];
    if (value !== undefined && /** @type {any} */ (meta)[key] === undefined) out[key] = value;
  }
  return out;
}

/**
 * 过滤：条件之间是 AND；`kind` 可给单个或多个。
 * 导出是给测试直接用，生产路径走 `store.list`。
 * @param {ArtifactMeta[]} rows
 * @param {ListOptions} [options]
 * @returns {ArtifactMeta[]}
 */
export function filterArtifacts(rows, options = {}) {
  const wantsArchived = options.onlyArchived === true;
  const includeArchived = wantsArchived || options.includeArchived === true;
  const title = optionalText(options.title)?.toLowerCase();
  /** @type {string[] | undefined} */
  let kinds;
  if (options.kind !== undefined) {
    const raw = Array.isArray(options.kind) ? options.kind : [options.kind];
    kinds = raw.map((value) => {
      const kind = normalizeKind(value);
      if (kind === undefined)
        throw new ArtifactError("artifacts/invalid", `unknown artifact kind: ${String(value)}`);
      return kind;
    });
  }
  const since = optionalNumber(options.since);
  const until = optionalNumber(options.until);
  const filtersProject = Object.hasOwn(options, "projectId");
  const projectId =
    options.projectId === null ? null : (optionalText(options.projectId ?? undefined) ?? null);
  const sessionId = optionalText(options.sessionId);
  const threadId = optionalText(options.threadId);

  /** @type {ArtifactMeta[]} */
  const matched = [];
  for (const meta of rows) {
    if (wantsArchived) {
      if (meta.archived !== true) continue;
    } else if (meta.archived === true && !includeArchived) continue;
    if (filtersProject) {
      const actual = optionalText(meta.projectId) ?? null;
      if (actual !== projectId) continue;
    }
    if (sessionId !== undefined && optionalText(meta.sessionId) !== sessionId) continue;
    if (threadId !== undefined && optionalText(meta.threadId) !== threadId) continue;
    if (kinds !== undefined && !kinds.includes(meta.kind)) continue;
    if (title !== undefined && !meta.title.toLowerCase().includes(title)) continue;
    if (since !== undefined && meta.updatedAt < since) continue;
    if (until !== undefined && meta.updatedAt > until) continue;
    matched.push(meta);
  }
  matched.sort((a, b) => b.updatedAt - a.updatedAt);
  const limit = optionalNumber(options.limit);
  if (limit !== undefined && limit > 0 && Number.isInteger(limit)) return matched.slice(0, limit);
  return matched;
}
