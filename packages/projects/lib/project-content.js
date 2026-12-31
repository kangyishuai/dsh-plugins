// @ts-check
// **项目内容（常设规则 / 记忆 / 审计尾巴）的读写**：`instructions.md`、`MEMORY.md` 与审计查询。
//
// 为什么单独一个模块（ADR 0028 判据 1）：这四个方法只依赖「取 store」与「数据根」两个能力，
// 不碰服务的其它状态；它们原先散在 4,600 行的 service 里，与挂载、事件、RPC 混在一起。
// 抽出来后「项目内容由哪些文件组成」集中在一处（此前 readProjectFiles / parseMemoryBlocks /
// listMemoryFiles 的调用点隔着几百行）。所有读写/删除都经 private-storage.js 守卫：
// 目录 0700、文件 0600，符号链接/越界/非普通文件 fail-closed，写入拒绝硬链接。

import { dirname } from "node:path";

import { appendEntry, parseMemoryBlocks } from "./memory.js";
import { instructionsPath, memoryIndexPath } from "./memory-layout.js";
import {
  ensurePrivateDirSync,
  readPrivateFileSync,
  removePrivateFileSync,
  writePrivateFileAtomicSync,
} from "./private-storage.js";
import { INSTRUCTION_CHAR_LIMIT, listMemoryFiles, readProjectFiles } from "./project-files.js";

/**
 * 建项目内容门面。
 * @param {{
 *   requireStore: () => any,
 *   dataRoot: string,
 *   listMemoryFragments: (projectId: string) => any,
 * }} deps
 * @returns {any}
 */
export function createProjectContent(deps) {
  /**
   * 项目内容文件（只读）：常设规则与记忆索引。
   * @param {string} projectId
   */
  function getProjectContent(projectId) {
    const store = deps.requireStore();
    if (!store.getProject(projectId)) throw new Error(`projects: unknown project ${projectId}`);
    const files = readProjectFiles(deps.dataRoot, projectId);
    const memory = deps.listMemoryFragments(projectId);
    return {
      instructions: files.instructions,
      memoryIndex: files.memoryIndex,
      // F37：碎片列表 + 索引拆块（UI 的「逐条 forget / 预览」用）
      entries: parseMemoryBlocks(files.memoryIndex),
      fragments: memory.fragments,
      memoryChars: files.memoryIndex.length,
      instructionsChars: files.instructions.length,
      // M5：Memory 两层呈现（Claude 的 instructions 计数 / MEMORY.md 更新于 / Memory files 列表）
      instructionsLimit: INSTRUCTION_CHAR_LIMIT,
      instructionsUpdatedAt: files.instructionsStat?.updatedAt ?? null,
      memoryUpdatedAt: files.memoryStat?.updatedAt ?? null,
      memoryFiles: listMemoryFiles(deps.dataRoot, projectId),
    };
  }

  /**
   * 保存项目常设规则（instructions.md）。走查发现「记忆」页签只读，用户没法自己写规则。
   * 有上限（20k 字符）：这个文件每次请求都会注入，太长会持续吃上下文。
   * 目录/文件都走私有守卫；空文本 = 守卫删除文件（绝不删符号链接目标）。
   * @param {{ projectId?: string, text?: string }} [options]
   */
  function setProjectInstructions(options) {
    const store = deps.requireStore();
    const projectId = String(options?.projectId ?? "");
    if (!store.getProject(projectId)) throw new Error(`projects: unknown project ${projectId}`);
    const text = String(options?.text ?? "");
    const MAX = 20_000;
    if (text.length > MAX) {
      store.appendAudit({ action: "project/instructions-rejected", projectId, reason: "too-long" });
      store.save();
      return { ok: false, reason: "too-long", limit: MAX };
    }
    const file = instructionsPath(deps.dataRoot, projectId);
    ensurePrivateDirSync(deps.dataRoot, dirname(file));
    if (text.trim() === "") {
      // 清空 = 删文件：留一个空文件会让"有没有规则"变得难以判断
      removePrivateFileSync(deps.dataRoot, file);
      store.appendAudit({ action: "project/instructions-cleared", projectId });
      store.save();
      return { ok: true, chars: 0 };
    }
    writePrivateFileAtomicSync(deps.dataRoot, file, text.endsWith("\n") ? text : `${text}\n`);
    store.appendAudit({ action: "project/instructions-saved", projectId, chars: text.length });
    store.save();
    // 无需刷新挂载：上下文条目是函数，宿主每次请求都会重新读（见 attach.js）
    return { ok: true, chars: text.length };
  }

  /**
   * 往项目记忆里追加一条（幂等、有上限；写盘后写审计）。
   * 索引读取与写入都走私有守卫（0700/0600、符号链接/硬链接 fail-closed）。
   * @param {string} projectId
   * @param {string} text
   */
  function appendMemory(projectId, text) {
    const store = deps.requireStore();
    if (!store.getProject(projectId)) throw new Error(`projects: unknown project ${projectId}`);
    const file = memoryIndexPath(deps.dataRoot, projectId);
    const existing = readPrivateFileSync(deps.dataRoot, file) ?? "";
    const result = appendEntry(existing, text, { at: new Date().toISOString() });
    if (!result.ok) {
      store.appendAudit({ action: "memory/rejected", projectId, reason: result.reason });
      store.save();
      return { ok: false, reason: result.reason, added: false };
    }
    if (result.added) {
      ensurePrivateDirSync(deps.dataRoot, dirname(file));
      writePrivateFileAtomicSync(deps.dataRoot, file, result.text);
      store.appendAudit({ action: "memory/appended", projectId, chars: result.text.length });
      store.save();
      // 无需刷新挂载：上下文条目是函数，宿主每次请求都会重新渲染（见 attach.js）
    }
    return {
      ok: true,
      added: result.added,
      ...(result.reason ? { reason: result.reason } : {}),
    };
  }

  /**
   * 审计尾巴（只读）：默认返回全局最近 100 条，给了 projectId 就只返回该项目的。
   * @param {string|undefined} projectId
   */
  function listAudit(projectId) {
    const store = deps.requireStore();
    const entries = Array.isArray(store.state?.audit) ? store.state.audit : [];
    const filtered = projectId
      ? entries.filter((/** @type {any} */ entry) => entry.projectId === projectId)
      : entries;
    return filtered.slice(-100);
  }
  return { getProjectContent, setProjectInstructions, appendMemory, listAudit };
}
