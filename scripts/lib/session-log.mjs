// @ts-check
// 会话日志的公共读取件：
// - `decodeZstdFrames`：DSH 的 JSONL 日志是「一帧头 + 每批事件一帧」，Node 的
//   `zstdDecompressSync` 只解第一帧；这里按 zstd 魔数切帧后逐帧解压。
// - `encodeSessionProjectKey`：冒烟合成 v4 会话夹具时定位项目目录（与宿主 projectKey 对齐）。
import { zstdDecompressSync } from "node:zlib";

/**
 * 按 zstd 魔数切帧并逐帧解压。没有魔数时按单帧回退（与 zstdDecompressSync 行为一致）。
 * @param {Buffer} buffer
 * @returns {string}
 */
export function decodeZstdFrames(buffer) {
  const magic = Buffer.from([0x28, 0xb5, 0x2f, 0xfd]);
  /** @type {number[]} */
  const starts = [];
  let cursor = 0;
  while (cursor < buffer.length) {
    const index = buffer.indexOf(magic, cursor);
    if (index < 0) break;
    starts.push(index);
    cursor = index + magic.length;
  }
  if (starts.length === 0) return zstdDecompressSync(buffer).toString("utf8");
  let text = "";
  for (let k = 0; k < starts.length; k += 1) {
    const start = starts[k];
    const end = k + 1 < starts.length ? starts[k + 1] : buffer.length;
    try {
      text += zstdDecompressSync(buffer.subarray(start, end)).toString("utf8");
    } catch {
      /* 撕裂的尾帧忽略 */
    }
  }
  return text;
}

/**
 * 宿主 v4 日志目录的 project key（与 session-persistence-jsonl 的 projectKey 对齐）。
 * 仅供冒烟在临时 DSH_HOME 中构造合成会话目录使用。
 * @param {string} cwd
 * @returns {string}
 */
export function encodeSessionProjectKey(cwd) {
  let readable = "";
  let separatorRun = false;
  for (let i = 0; i < cwd.length; i += 1) {
    const code = cwd.charCodeAt(i);
    const ch = String.fromCharCode(code);
    if (ch === "/" || ch === "\\" || ch === ":") {
      if (!separatorRun) readable += "-";
      separatorRun = true;
    } else if (ch !== "~" && /^[A-Za-z0-9._-]$/u.test(ch)) {
      readable += ch;
      separatorRun = false;
    } else {
      readable += `~${code.toString(16).toUpperCase().padStart(4, "0")}`;
      separatorRun = false;
    }
  }
  return `--${(readable.replace(/^-+/u, "") || "root").slice(0, 251)}--`;
}
