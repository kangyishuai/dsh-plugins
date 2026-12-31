// @ts-check
// **项目内 JSONL 记录**：证据 / 结论 / 功能 / 未知项 / 义务 / 检查 / 构建 / 验证 / 归属 ——
// 每种一种文件，全部 append-only（可在 git 里 diff）。
//
// 为什么单独一个模块：这里的规则有两条很容易写歪——
//   ① **文件表是唯一权威**（`RECORD_FILES`）：名字写错就是静默读到空数组；
//   ② **同一 id 后者胜**：更新 = 追加同 id 的新行，读的时候按 id 折叠（文件仍保持 append-only）。
// 原先它们和回收站/审计/产物/会话索引挤在同一个 store 文件里，规则读不出来。
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { appendPrivateFileSync, assertPrivateReadableSync } from "../private-storage.js";

/** 每个项目的 JSONL 文件表（**唯一权威**：新增记录类型只改这里）。 */
export const RECORD_FILES = /** @type {const} */ ({
  evidence: "evidence.jsonl",
  claims: "claims.jsonl",
  features: "features.jsonl",
  unknowns: "unknowns.jsonl",
  obligations: "obligations.jsonl",
  checks: "checks.jsonl",
  builds: "builds.jsonl",
  verifications: "verifications.jsonl",
  attestations: "attestations.jsonl",
});

/**
 * @param {unknown} value
 * @returns {value is Record<string, any>}
 */
function isRecord(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * 建一个记录门面。
 * @param {{
 *   root: string,
 *   projectDir: (projectId: string) => string,
 *   logger: any,
 * }} deps
 * @returns {{
 *   appendRecord: (projectId: string, name: keyof typeof RECORD_FILES, record: Record<string, any>) => void,
 *   readRecords: (projectId: string, name: keyof typeof RECORD_FILES) => Record<string, any>[],
 *   readAll: (projectId: string) => Record<string, Record<string, any>[]>,
 * }}
 */
export function createRecords(deps) {
  return {
    /**
     * 追加一行 JSONL。
     * @param {string} projectId
     * @param {keyof typeof RECORD_FILES} name
     * @param {Record<string, any>} record
     */
    appendRecord(projectId, name, record) {
      const file = join(deps.projectDir(projectId), RECORD_FILES[name]);
      appendPrivateFileSync(deps.root, file, `${JSON.stringify(record)}\n`);
    },
    /**
     * 读一个 JSONL 文件（跳过空行与坏行；同一 id 后者胜）。
     * @param {string} projectId
     * @param {keyof typeof RECORD_FILES} name
     * @returns {Record<string, any>[]}
     */
    readRecords(projectId, name) {
      const file = join(deps.projectDir(projectId), RECORD_FILES[name]);
      if (!assertPrivateReadableSync(deps.root, file)) return [];
      /** @type {Map<string, Record<string, any>>} */
      const byId = new Map();
      for (const line of readFileSync(file, "utf8").split("\n")) {
        const trimmed = line.trim();
        if (trimmed === "") continue;
        try {
          const parsed = JSON.parse(trimmed);
          if (!isRecord(parsed)) continue;
          const key = typeof parsed.id === "string" ? parsed.id : `__anon_${byId.size}`;
          byId.set(key, parsed);
        } catch (error) {
          deps.logger.warn(`casefile: ${file} 有坏行已跳过：${String(error)}`);
        }
      }
      return [...byId.values()];
    },
    /**
     * 读一个项目的全部记录（键与 `RECORD_FILES` 一一对应）。
     * @param {string} projectId
     * @returns {Record<string, Record<string, any>[]>}
     */
    readAll(projectId) {
      /** @type {Record<string, Record<string, any>[]>} */
      const out = {};
      for (const name of /** @type {(keyof typeof RECORD_FILES)[]} */ (Object.keys(RECORD_FILES))) {
        out[name] = /** @type {any} */ (this).readRecords(projectId, name);
      }
      return out;
    },
  };
}
