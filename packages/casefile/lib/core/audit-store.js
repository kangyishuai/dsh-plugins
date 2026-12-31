// @ts-check
// **审计落盘**：项目内 `audit.jsonl` 与数据根级 `audit.jsonl` 的唯一读写处（ADR 0002 §4）。
//
// 为什么单独一个模块：
//   - 两种审计（项目内 / 数据根级）**写法和读法完全相同**，只差一个路径。原先在 store 里各写一遍，
//     连容错（坏行跳过）都手抄了两次——形状复制不会报错，只会让两边的容错口径慢慢分叉；
//   - 「项目目录被移进回收站后就写不进项目内审计，必须写数据根级」这条规则，写在这里比散在 store 里更清楚。
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { appendPrivateFileSync, assertPrivateReadableSync } from "../private-storage.js";

/**
 * 建一个审计落盘门面。
 * @param {{ dataRoot: string, projectDir: (projectId: string) => string }} deps
 * @returns {{
 *   audit: (projectId: string, entry: Record<string, any>) => void,
 *   auditRoot: (entry: Record<string, any>) => void,
 *   readAuditRoot: () => Record<string, any>[],
 *   readAudit: (projectId: string) => Record<string, any>[],
 *   rootAuditFile: () => string,
 * }}
 */
export function createAuditStore(deps) {
  /** 数据根级审计文件（项目目录被移走后仍可写）。 @returns {string} */
  function rootAuditFile() {
    return join(deps.dataRoot, "audit.jsonl");
  }

  /**
   * 追加一行审计（append-only；目录不存在就建）。
   * @param {string} file
   * @param {Record<string, any>} entry
   */
  function appendLine(file, entry) {
    appendPrivateFileSync(
      deps.dataRoot,
      file,
      `${JSON.stringify({ at: new Date().toISOString(), ...entry })}\n`,
    );
  }

  /**
   * 读一个审计文件；坏行跳过（审计是取证面，不能因为一行损坏就整体失败）。
   * @param {string} file
   * @returns {Record<string, any>[]}
   */
  function readLines(file) {
    if (!assertPrivateReadableSync(deps.dataRoot, file)) return [];
    /** @type {Record<string, any>[]} */
    const rows = [];
    for (const line of readFileSync(file, "utf8").split("\n")) {
      const trimmed = line.trim();
      if (trimmed === "") continue;
      try {
        const parsed = JSON.parse(trimmed);
        if (parsed !== null && typeof parsed === "object") rows.push(parsed);
      } catch {
        /* 坏行跳过 */
      }
    }
    return rows;
  }

  return {
    rootAuditFile,
    /**
     * 写项目内审计。
     * @param {string} projectId
     * @param {Record<string, any>} entry
     */
    audit(projectId, entry) {
      appendLine(join(deps.projectDir(projectId), "audit.jsonl"), entry);
    },
    /**
     * 写数据根级审计（项目目录已进回收站时的唯一落点）。
     * @param {Record<string, any>} entry
     */
    auditRoot(entry) {
      appendLine(rootAuditFile(), entry);
    },
    readAuditRoot() {
      return readLines(rootAuditFile());
    },
    /**
     * 读项目内审计。
     * @param {string} projectId
     */
    readAudit(projectId) {
      return readLines(join(deps.projectDir(projectId), "audit.jsonl"));
    },
  };
}
