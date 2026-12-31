// @ts-check
// 审计日志（`audit.jsonl`，append-only）：谁在什么时候做了什么、失败了什么原因。
//
// 为什么单独一个模块：审计是**取证面**——写失败不能让业务失败（由调用方决定降级），
// 读要能容忍坏行（历史文件可能是旧版本写的）。它与回溯/回收站的业务语义无关。

import path from "node:path";

import { errorCode, PRIVATE_FILE_MODE } from "./store-io.js";

/** 审计文件上限：超过就滚动到 `audit.jsonl.1`（旧 `.1` 被覆盖）。取证面也不能无界增长。 */
export const AUDIT_MAX_BYTES = 2 * 1024 * 1024;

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
  const rolledPath = `${auditPath}.1`;
  /** 进程内写串行：并发 append 可能让两行 JSON 交错，读侧只能整行丢弃（取证数据静默丢失）。 */
  let tail = Promise.resolve();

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
    tail = tail.then(async () => {
      await ensureReady();
      // ADR 0027 最小信封：新记录一律带 `ts`（ISO）。历史记录用毫秒 `time`，读侧两者都认——
      // 不改名、不迁移，只是让**新**记录能被跨包按同一组字段筛选。
      // 本包的 `action` 必填：client 半按它给时间线分类（历史上 `rewind-flow` 漏写，
      // 导致「被取消的回溯」看成普通回溯）。兜底成 `unknown` 而不抛错——审计失败不该让业务失败。
      /** @type {Record<string, any>} */
      const withEnvelope = {
        ...record,
        action:
          typeof record.action === "string" && record.action !== "" ? record.action : "unknown",
      };
      const withTs =
        typeof withEnvelope.ts === "string"
          ? withEnvelope
          : { ...withEnvelope, ts: new Date().toISOString() };
      const line = `${JSON.stringify(withTs)}\n`;
      // 先补后滚：超上限时把当前文件改名为 `.1`，再从空文件继续写。
      try {
        const stats = await fs.stat(auditPath);
        if (stats.size + line.length > AUDIT_MAX_BYTES) {
          await fs.rm(rolledPath, { force: true }).catch(() => {});
          await fs.rename(auditPath, rolledPath);
        }
      } catch (error) {
        if (errorCode(error) !== "ENOENT") throw error;
      }
      await fs.appendFile(auditPath, line, { mode: PRIVATE_FILE_MODE });
    });
    return tail;
  }

  /**
   * 读取审计记录（按会话过滤，最新在前）。
   * @param {{sessionId?: string, limit?: number}} [request]
   * @returns {Promise<Array<Record<string, any>>>}
   */
  async function readAudit(request = {}) {
    const limit =
      Number.isSafeInteger(request.limit) && (request.limit ?? 0) > 0 ? request.limit : 100;
    // 先读滚动历史再读当前文件：拼起来就是「旧 → 新」，最后 reverse 得到「最新在前」。
    /** @type {string[]} */
    const chunks = [];
    for (const file of [rolledPath, auditPath]) {
      try {
        chunks.push(await fs.readFile(file, "utf8"));
      } catch (error) {
        if (errorCode(error) !== "ENOENT") throw error;
      }
    }
    const text = chunks.join("");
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
