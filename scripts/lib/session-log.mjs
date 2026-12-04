// @ts-check
// 会话日志的公共读取件：
// - `decodeZstdFrames`：DSH 的 JSONL 日志是「一帧头 + 每批事件一帧」，Node 的
//   `zstdDecompressSync` 只解第一帧；这里按 zstd 魔数切帧后逐帧解压。
// - `hasAnySession`：临时 DSH_HOME 里是否已经有会话（冒烟前置：没有会话就直接 SKIP）。
//
// 背景：4 个冒烟脚本曾各自内联切帧逻辑（2 个函数副本 + 2 段内联循环），2 个脚本各抄一份
// 「有没有会话」探测；现在收在这一个模块里。
import { readdir } from "node:fs/promises";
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
 * 临时 DSH_HOME 里是否已经有会话（`sessions/<workspace>/<session>/` 至少一层目录）。
 * @param {string} home
 * @returns {Promise<boolean>}
 */
export async function hasAnySession(home) {
  const roots = await readdir(`${home}/sessions`, { withFileTypes: true }).catch(() => []);
  for (const entry of roots) {
    if (!entry.isDirectory()) continue;
    const inner = await readdir(`${home}/sessions/${entry.name}`, { withFileTypes: true }).catch(
      () => [],
    );
    if (inner.some((item) => item.isDirectory())) return true;
  }
  return false;
}
