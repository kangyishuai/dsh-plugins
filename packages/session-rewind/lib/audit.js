// @ts-check
// 审计日志（`audit.jsonl`，append-only）：谁在什么时候做了什么、失败了什么原因。
//
// 为什么单独一个模块：审计是**取证面**——写失败不能让业务失败（由调用方决定降级），
// 读要能容忍坏行（历史文件可能是旧版本写的）。它与回溯/回收站的业务语义无关。

import path from "node:path";

import { errorCode } from "./store-io.js";

/**
 * @param {{
 *   fs: any,
 *   home: string,
 *   io: ReturnType<typeof import("./store-io.js").createStoreIo>,
 * }} input
 */
export function createAuditLog(input) {
  const { fs, home, io } = input;
  const { ensureReady } = io;
  const auditPath = path.join(home, "audit.jsonl");

  /** @param {unknown} value @returns {value is Record<string, any>} */
  function isRecord(value) {
    return typeof value === "object" && value !== null;
  }

  /**
   * 追加审计记录（`audit.jsonl`，append-only）。
   * @param {Record<string, any>} record
   * @returns {Promise<void>}
   */
  async function appendAudit(record) {
    await ensureReady();
    await fs.appendFile(path.join(home, "audit.jsonl"), `${JSON.stringify(record)}\n`);
  }

  /**
   * 读取审计记录（按会话过滤，最新在前）。
   * @param {{sessionId?: string, limit?: number}} [request]
   * @returns {Promise<Array<Record<string, any>>>}
   */
  async function readAudit(request = {}) {
    const limit =
      Number.isSafeInteger(request.limit) && (request.limit ?? 0) > 0 ? request.limit : 100;
    let text;
    try {
      text = await fs.readFile(path.join(home, "audit.jsonl"), "utf8");
    } catch (error) {
      if (errorCode(error) === "ENOENT") return [];
      throw error;
    }
    /** @type {Array<Record<string, any>>} */
    const records = [];
    for (const line of text.split("\n")) {
      const trimmed = line.trim();
      if (trimmed.length === 0) continue;
      let parsed;
      try {
        parsed = JSON.parse(trimmed);
      } catch {
        continue;
      }
      if (!isRecord(parsed)) continue;
      if (typeof request.sessionId === "string" && parsed.sessionId !== request.sessionId) continue;
      records.push(parsed);
    }
    return records.reverse().slice(0, limit);
  }

  return { appendAudit, readAudit, auditPath };
}
