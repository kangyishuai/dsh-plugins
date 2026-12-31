// @ts-check
// **builder 会话索引**：数据根级的一份「集合」（不是流水），用途单一——拦住还在跑的 builder 会话，
// 让写类工具拒绝它们（builder 只该收到规格包，不该写账本）。
//
// 为什么单独一个模块：这份索引有三条容易写歪的规则，凑在一起才看得清——
//   ① **集合语义**：同一 id 不重复记账（重复行只会让文件无界增长）；
//   ② **有界**：只增不减的文件必须压缩，触发条件按字节数（避免每次写入都重写整个文件）；
//   ③ **容错一致**：压缩与读取用同一个「坏行丢弃」口径，否则压缩会把能读的行删掉。
import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";

import {
  appendPrivateFileSync,
  assertPrivateReadableSync,
  writePrivateFileSync,
} from "../private-storage.js";

/** 索引文件超过这个字节数就压缩一次（只增不减的文件必须设上限）。 */
const MAX_BYTES = 256 * 1024;
/**
 * 压缩后要压到的目标字节数（**必须显著低于触发阈值**）。
 *
 * 只按行数上限压缩是不够的：5000 行 × 约 60 字节 ≈ 300 KiB，压完仍然高于 256 KiB 的触发线，
 * 于是**之后每追加一行都会触发一次整文件重写**（O(n) 写放大）。留出滞回区间（192 KiB）
 * 才能保证「压缩 → 很长一段时间不再压缩」。
 */
const TARGET_BYTES = 192 * 1024;
/** 压缩时保留的最新条数上限（用途只是拦住还在跑的会话，不需要全部历史）。 */
const MAX_ROWS = 5000;
/** 索引文件名（数据根下）。 */
export const BUILDER_SESSIONS_FILE = "builder-sessions.jsonl";

/**
 * 建一个 builder 会话索引门面。
 * @param {{ dataRoot: string }} deps
 * @returns {{
 *   file: string,
 *   record: (sessionId: string) => void,
 *   compact: () => void,
 *   list: () => Set<string>,
 * }}
 */
export function createBuilderSessions(deps) {
  const file = join(deps.dataRoot, BUILDER_SESSIONS_FILE);

  /**
   * 读索引里的 id 集合（坏行跳过：宁可少拦，不影响主记录）。
   * @param {string} target
   * @returns {Set<string>}
   */
  function readIds(target) {
    /** @type {Set<string>} */
    const out = new Set();
    if (!assertPrivateReadableSync(deps.dataRoot, target)) return out;
    for (const line of readFileSync(target, "utf8").split("\n")) {
      const text = line.trim();
      if (text === "") continue;
      try {
        const record = JSON.parse(text);
        if (typeof record?.sessionId === "string") out.add(record.sessionId);
      } catch {
        /* 坏行跳过 */
      }
    }
    return out;
  }

  /** 把索引压回「只留最新 N 条唯一 id」；未超阈值时不动文件。 */
  function compact() {
    if (!assertPrivateReadableSync(deps.dataRoot, file)) return;
    let size = 0;
    try {
      size = statSync(file).size;
    } catch {
      return;
    }
    if (size <= MAX_BYTES) return;
    /** @type {Array<{ sessionId: string, at: string }>} */
    const rows = [];
    /** @type {Set<string>} */
    const seen = new Set();
    let text = "";
    try {
      text = readFileSync(file, "utf8");
    } catch {
      return;
    }
    for (const line of text.split("\n")) {
      const trimmed = line.trim();
      if (trimmed === "") continue;
      try {
        const record = JSON.parse(trimmed);
        if (typeof record?.sessionId !== "string" || seen.has(record.sessionId)) continue;
        seen.add(record.sessionId);
        rows.push({ sessionId: record.sessionId, at: String(record.at ?? "") });
      } catch {
        // 坏行直接丢弃（与 list 的容错口径一致）。
      }
    }
    // 从最新往回挑，直到行数或字节预算用完：两个上限同时生效。
    const kept = [];
    let bytes = 0;
    for (let i = rows.length - 1; i >= 0 && kept.length < MAX_ROWS; i -= 1) {
      const line = `${JSON.stringify(rows[i])}\n`;
      if (bytes + line.length > TARGET_BYTES) break;
      bytes += line.length;
      kept.push(rows[i]);
    }
    kept.reverse();
    writePrivateFileSync(
      deps.dataRoot,
      file,
      kept.map((row) => `${JSON.stringify(row)}\n`).join(""),
    );
  }

  return {
    file,
    /** 记录一个 builder 子会话 id（重复 id 不追加）。 @param {string} sessionId */
    record(sessionId) {
      const id = String(sessionId ?? "").trim();
      if (id === "") return;
      if (readIds(file).has(id)) return;
      appendPrivateFileSync(
        deps.dataRoot,
        file,
        `${JSON.stringify({ sessionId: id, at: new Date().toISOString() })}\n`,
      );
      compact();
    },
    compact,
    list() {
      return readIds(file);
    },
  };
}
