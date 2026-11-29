// @ts-check
// **artifacts 的共享内核**：错误类型 + 全部结构 typedef + 类型常量。
//
// 为什么单独一个模块（第 159 轮定位的根因）：这三样东西**两侧都要用**——纯函数层（meta 规整、
// 扩展名/MIME 判定、筛选）与有状态层（写队列、版本抢占、原子发布）都依赖它们。原先它们住在
// `store.js` 里，于是任何「把纯函数搬出去」的尝试都会变成 `meta → store` 或 `store → meta` 的
// 双向依赖（连试三种切法都栽在这里）。先把它抽成零依赖的内核，两侧都只 import 它，依赖方向才是单向的：
//
//     artifact-types.js（零依赖）
//        ↑              ↑
//     artifact-meta.js  store.js

/** 单页上限：与 Claude 的 16 MiB 相比刻意收紧，先保证内存与写放大可控。 */
export const MAX_BYTES = 2 * 1024 * 1024;

/** 支持的产物类型。`image` 是二进制，其余按 UTF-8 文本存。 */
export const ARTIFACT_KINDS = Object.freeze(
  /** @type {const} */ (["html", "markdown", "json", "csv", "image"]),
);

/**
 * 每种类型的默认扩展名 / MIME / 是否文本。
 * @type {Record<string, { ext: string, mime: string, text: boolean }>}
 */
export const KIND_INFO = Object.freeze({
  html: { ext: "html", mime: "text/html; charset=utf-8", text: true },
  markdown: { ext: "md", mime: "text/markdown; charset=utf-8", text: true },
  json: { ext: "json", mime: "application/json; charset=utf-8", text: true },
  csv: { ext: "csv", mime: "text/csv; charset=utf-8", text: true },
  image: { ext: "bin", mime: "application/octet-stream", text: false },
});

/** 允许的图片 MIME → 落盘扩展名。SVG 也算图片，但路由会额外加沙箱 CSP。 */
export const IMAGE_EXT = /** @type {Record<string, string>} */ ({
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/gif": "gif",
  "image/webp": "webp",
  "image/svg+xml": "svg",
});

/**
 * @typedef {{ sessionId?: string, toolCallId?: string, via?: string }} ArtifactSource
 * @typedef {{ version: number, bytes: number, sha256: string, at: number, source?: ArtifactSource }} ArtifactVersion
 * @typedef {{
 *   id: string,
 *   title: string,
 *   kind: string,
 *   mime: string,
 *   ext: string,
 *   latest: number,
 *   createdAt: number,
 *   updatedAt: number,
 *   versions: ArtifactVersion[],
 *   projectId?: string,
 *   sessionId?: string,
 *   threadId?: string,
 *   source?: ArtifactSource,
 *   archived?: boolean,
 *   archivedAt?: number,
 * }} ArtifactMeta
 * @typedef {{
 *   title?: string,
 *   kind?: string,
 *   content?: string,
 *   html?: string,
 *   data?: Buffer,
 *   mime?: string,
 *   projectId?: string,
 *   sessionId?: string,
 *   threadId?: string,
 *   source?: ArtifactSource,
 * }} WriteInput
 * @typedef {{
 *   projectId?: string | null,
 *   sessionId?: string,
 *   threadId?: string,
 *   kind?: string | string[],
 *   title?: string,
 *   since?: number,
 *   until?: number,
 *   includeArchived?: boolean,
 *   onlyArchived?: boolean,
 *   limit?: number,
 * }} ListOptions
 */

/**
 * 带稳定错误码的错误：调用方（工具 / Remote / 路由）按 code 决定文案与降级，不解析 message。
 * 旧版只抛 `Error`，message 里带 "empty" / "over the ... limit"，这些措辞保持不变。
 *
 * `reason` 是可选的**细分原因**（契约里的可选附加字段，§8.6：加可选字段不升契约版本）：
 * 比如 `code: "artifacts/failed"` + `reason: "corrupt-version"`——调用方既有的按 code 降级
 * 不用改，需要区分"损坏"与"普通 IO 失败"的消费者（HTTP 路由/测试）再读 reason。
 */
export class ArtifactError extends Error {
  /**
   * @param {string} code
   * @param {string} message
   * @param {{ reason?: string }} [details]
   */
  constructor(code, message, details = {}) {
    super(message);
    this.name = "ArtifactError";
    this.code = code;
    /** @type {string | undefined} */
    this.reason = details.reason;
  }
}
