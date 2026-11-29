// @ts-check
// **回收站**：把案子移入回收站（可还原）、列出、还原、彻底清空。
//
// 为什么从 actions.js 抽出来：这一组是「破坏性操作」的唯一实现（ADR 0002）——
// 默认进回收站、带影响面、写审计、可还原；抽出来之后「谁能删、删到哪、怎么还原」集中在一处。
//
// 依赖面：`store`（案子数据）、`requireProject`（未知项目一律抛）；审计来源判定统一走
// `core/audit-origin.js`（工具 → agent、UI → user、未传 → unknown）。

import { auditOriginOf } from "./core/audit-origin.js";
import { CasefileActionError } from "./core/errors.js";
import { CaseStoreError } from "./core/store.js";

/**
 * @param {{
 *   store: import("./core/store.js").CaseStore,
 *   requireProject: (projectId: string) => any,
 * }} input
 * @returns {{
 *   archiveProject: (projectId: string, options?: any) => Promise<any>,
 *   dropProject: (projectId: string, options?: any) => Promise<any>,
 *   listTrash: () => Promise<any[]>,
 *   restoreTrash: (name: string, options?: any) => Promise<any>,
 *   purgeTrash: (options?: any) => Promise<any>,
 * }}
 */
export function createTrashActions(input) {
  const { store, requireProject } = input;

  /**
   * 归档项目（非破坏性）：误建或暂存的项目收起来，文件都在。
   * @param {string} projectId
   * @param {{ reason?: string }} [options]
   * @returns {Promise<Record<string, any>>}
   */
  async function archiveProject(projectId, options = {}) {
    const project = store.archiveProject(projectId, options?.reason);
    store.audit(project.id, {
      actor: "agent",
      action: "project/archive",
      target: project.id,
      detail: { reason: String(options?.reason ?? "").slice(0, 200) },
    });
    return { project };
  }

  /**
   * 丢弃项目：整个目录移进 dataRoot/trash（可恢复）。
   * ADR 0002：默认进回收站、必须显式 confirm、支持 dry-run 且给出影响面、写数据根审计。
   * @param {string} projectId
   * @param {{ confirm?: boolean, dryRun?: boolean, actor?: unknown,
   *   sessionId?: unknown }} [options]
   * @returns {Promise<Record<string, any>>}
   */
  async function dropProject(projectId, options = {}) {
    const project = requireProject(projectId);
    const impact = store.trash.projectImpact(project.id);
    // 预览路径每次取当前时间戳，**不是**最终落点：真正 drop 时会重新生成目录名（F5）。
    const previewTrashPath = store.trash.expectedTrashPath(project.id);
    if (options?.dryRun === true) {
      return {
        dryRun: true,
        projectId: project.id,
        projects: 1,
        bytes: impact.bytes,
        files: impact.files,
        trashRoot: store.trash.trashRoot(),
        previewTrashPath,
        recoverable: true,
        summary: `将把项目 ${project.id}（${impact.files} 个文件 / ${impact.bytes} 字节）移进 ${store.trash.trashRoot()}/（预览路径 ${previewTrashPath}；实际落点会带新的时间戳，可在回收站恢复）`,
      };
    }
    if (options?.confirm !== true) {
      throw new CasefileActionError(
        "confirm-required",
        `丢弃项目会把 projects/${project.id}（${impact.files} 个文件 / ${impact.bytes} 字节）整个移进 trash（可在回收站恢复，不会硬删）。确认请传 confirm: true。`,
      );
    }
    const result = store.trash.dropProject(project.id);
    const origin = auditOriginOf(options);
    store.auditRoot({
      actor: origin.actor,
      action: "project/drop",
      target: project.id,
      sessionId: origin.sessionId,
      detail: {
        trashedTo: result.trashedTo,
        bytes: impact.bytes,
        files: impact.files,
        recoverable: true,
      },
    });
    return {
      trashedTo: result.trashedTo,
      project: result.project,
      bytes: impact.bytes,
      files: impact.files,
    };
  }

  /**
   * 列回收站（ADR 0002「影响」条：回收站要能查看/清空）。
   * @returns {Promise<Record<string, any>[]>}
   */
  async function listTrash() {
    return store.trash.scanTrash().entries;
  }

  /**
   * 从回收站恢复一个项目。
   * @param {string} name
   * @param {{ actor?: unknown, sessionId?: unknown }} [options] 来源（复审 A2）
   * @returns {Promise<Record<string, any>>}
   */
  async function restoreTrash(name, options = {}) {
    const origin = auditOriginOf(options);
    /** @type {{ project: Record<string, any>, restoredTo: string }} */
    let result;
    try {
      result = store.trash.restoreTrash(name);
    } catch (error) {
      // 坏条目/不一致条目会被拒绝且**留在回收站**；失败也留痕，别让审计链断在这里（F3）。
      // 审计本身写不进去（只读/写满的数据根）时只告警：不能把 not-found 顶成 EACCES（N3）。
      try {
        store.auditRoot({
          actor: origin.actor,
          action: "project/restore-failed",
          target: String(name ?? ""),
          sessionId: origin.sessionId,
          detail: {
            code: String(/** @type {any} */ (error)?.code ?? "unknown"),
            message: String(/** @type {any} */ (error)?.message ?? error).slice(0, 300),
          },
        });
      } catch (auditError) {
        store.logger.warn?.(`casefile: 恢复失败审计写入失败：${String(auditError)}`);
      }
      throw error;
    }
    store.auditRoot({
      actor: origin.actor,
      action: "project/restore",
      target: String(name ?? ""),
      sessionId: origin.sessionId,
      detail: { projectId: result.project.id, restoredTo: result.restoredTo },
    });
    return {
      project: result.project,
      restoredTo: result.restoredTo,
      summary: `已恢复项目 ${result.project.id}`,
    };
  }

  /**
   * 清空回收站（显式硬删）：必须 confirm；dry-run 只给影响面；来历不明的条目保留。
   * @param {{ names?: string[], confirm?: boolean, dryRun?: boolean,
   *   actor?: unknown, sessionId?: unknown }} [options]
   * @returns {Promise<Record<string, any>>}
   */
  async function purgeTrash(options = {}) {
    const scan = store.trash.scanTrash();
    const names = Array.isArray(options?.names) ? options.names.map(String) : null;
    const selected =
      names == null ? scan.entries : scan.entries.filter((entry) => names.includes(entry.name));
    if (names != null && selected.length === 0) {
      throw new CaseStoreError("not-found", `回收站里没有这些条目：${names.join("、")}`);
    }
    const bytes = selected.reduce((sum, entry) => sum + (Number(entry.bytes) || 0), 0);
    /** @type {Record<string, any>} */
    const impact = {
      count: selected.length,
      bytes,
      names: selected.map((entry) => entry.name),
      skipped: scan.unknown.length,
      trashRoot: store.trash.trashRoot(),
      recoverable: false,
    };
    if (options?.dryRun === true) return { dryRun: true, ...impact };
    if (options?.confirm !== true) {
      throw new CasefileActionError(
        "confirm-required",
        `清空回收站会硬删 ${impact.count} 个条目（${impact.bytes} 字节，不可恢复）；来历不明的条目会保留。确认请传 confirm: true。`,
      );
    }
    const result = store.trash.purgeTrash(names ?? null);
    const origin = auditOriginOf(options);
    store.auditRoot({
      actor: origin.actor,
      action: "trash/purge",
      target: result.names.join(","),
      sessionId: origin.sessionId,
      detail: { purged: result.purged, bytes: result.bytes, skipped: result.skipped },
    });
    return {
      ...result,
      ...impact,
      count: result.purged,
      summary: `已清空 ${result.purged} 个回收站条目（${result.bytes} 字节，不可恢复）`,
    };
  }

  return { archiveProject, dropProject, listTrash, restoreTrash, purgeTrash };
}
