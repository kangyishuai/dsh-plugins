// @ts-check
// 审计日志：append-only JSONL，一次操作一行。进程内串行写入，单行保持在 4KB 内，
// 保证多窗口并发时不会出现交错的半行（POSIX 上 O_APPEND 的小写入是原子的）。
import { auditPath } from "./paths.js";
import {
  appendPrivateFile,
  inspectPrivateFile,
  readPrivateFile,
  renamePrivateFile,
} from "./private-storage.js";

/** 单行上限：超过就把自由文本字段截断，避免破坏原子写与可读性。 */
const MAX_LINE = 4096;

/** 文件上限：超过就滚动到 `audit.jsonl.1`（旧 `.1` 覆盖）。取证面也不能无界增长。 */
export const AUDIT_MAX_BYTES = 2 * 1024 * 1024;

/**
 * @typedef {object} AuditEntry
 * @property {"plan" | "trash" | "restore" | "purge" | "reconcile" | "health" | "recover"} action
 * @property {"ok" | "refused" | "failed"} result
 * @property {string} [sessionId]
 * @property {string} [entryId]
 * @property {string} [operator] ui / agent / system
 * @property {string} [detail]
 * @property {string} [ts]
 */

/**
 * @param {unknown} value
 * @returns {string}
 */
function clip(value) {
  if (typeof value !== "string") return "";
  return value.length > 200 ? `${value.slice(0, 197)}...` : value;
}

/**
 * @param {string} dataRoot
 * @returns {{ append: (entry: AuditEntry & Record<string, unknown>) => Promise<{ ok: boolean, error?: string }>, read: (limit?: number) => Promise<AuditEntry[]> }}
 */
export function createAudit(dataRoot) {
  const file = auditPath(dataRoot);
  /** @type {Promise<unknown>} */
  let chain = Promise.resolve();

  /**
   * @param {AuditEntry & Record<string, unknown>} entry
   * @returns {Promise<{ ok: boolean, error?: string }>}
   */
  function append(entry) {
    const record = {
      ts: new Date().toISOString(),
      operator: "ui",
      ...entry,
      detail: clip(entry.detail),
    };
    let line = JSON.stringify(record);
    if (line.length > MAX_LINE)
      line = JSON.stringify({ ...record, detail: clip(record.detail).slice(0, 80) });
    const rolled = `${file}.1`;
    const job = chain.then(async () => {
      // 守卫 session-trash 根与 audit.log（拒绝符号链接/非普通/硬链接）。
      const stats = await inspectPrivateFile(dataRoot, file);
      // 超上限先滚动：把当前文件改名（原子替换）为 `.1`，再从空文件追加（不把刚写的这行留在外面）。
      // 源/目标任一为符号链接或硬链接时 renamePrivateFile fail-closed，绝不 rm 外部目标。
      if (stats !== null && stats.size + line.length + 1 > AUDIT_MAX_BYTES) {
        await renamePrivateFile(dataRoot, file, rolled);
      }
      // O_NOFOLLOW + O_APPEND + 0600，打开后按 fd 复查普通文件与 nlink === 1。
      await appendPrivateFile(dataRoot, file, `${line}\n`);
      return { ok: true };
    });
    chain = job.catch(() => undefined);
    return job.catch((error) => ({
      ok: false,
      error: String(error instanceof Error ? error.message : error),
    }));
  }

  /**
   * 读取最近的审计条目（新的在后）。
   * @param {number} [limit]
   * @returns {Promise<AuditEntry[]>}
   */
  async function read(limit = 100) {
    let text = "";
    try {
      // 先读滚动历史再读当前文件：拼起来就是「旧 → 新」，与「新的在后」的约定一致。
      // 守卫读取：缺失按空；符号链接/非普通文件 fail-closed，绝不跟随链接目标。
      const chunks = [];
      for (const target of [`${file}.1`, file]) {
        const chunk = await readPrivateFile(dataRoot, target);
        if (chunk !== null) chunks.push(chunk);
      }
      text = chunks.join("");
    } catch {
      // 缺失/损坏/不安全路径（符号链接等）：按空审计返回，不跟随链接目标。
      return [];
    }
    const lines = text.split("\n").filter((line) => line.trim().length > 0);
    const slice = lines.slice(Math.max(0, lines.length - Math.max(1, limit)));
    /** @type {AuditEntry[]} */
    const out = [];
    for (const line of slice) {
      try {
        out.push(JSON.parse(line));
      } catch {
        // 坏行跳过，审计读取不应因为一行损坏而整体失败。
      }
    }
    return out;
  }

  return { append, read };
}
