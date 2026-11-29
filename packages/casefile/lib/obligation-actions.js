// @ts-check
// **义务与检查**（M1：只落账；检查的执行由 `core/checks.js` 的 checker 负责）：
// 义务的增改、检查结果的记录、关闭/重开闸门、以及陈旧义务的刷新。
//
// 为什么单独一个模块（ADR 0028）：这一段原先在 `actions.js` 的 `createActions` 里，占 200 行；
// 它只依赖 `store` / `requireProject` / 两个错误类型与三个纯函数，**不碰 actions 的其它状态**。
// 抽出来后：① `actions.js` 只剩装配与模型 CRUD；② 关闭闸门的判据（`blockers`）集中在一处；
// ③ autonomy 驱动构建时注入的两个端口（`closeObligation` / `refreshStaleness`）来源更清楚。

import { evaluateObligationClosure } from "./core/closure.js";
import { CasefileActionError, CaseStoreError } from "./core/errors.js";
import { CasefileInputError, newId, normalizeObligation, nowIso } from "./core/model.js";
import { findStaleObligations, latestBuild } from "./core/runs.js";

/**
 * @param {{
 *   store: any,
 *   requireProject: (projectId: string) => any,
 * }} deps
 * @returns {{
 *   addObligation: (projectId: string, input: Record<string, any>) => Promise<Record<string, any>>,
 *   listObligations: (projectId: string) => Promise<Record<string, any>[]>,
 *   addCheck: (projectId: string, input: Record<string, any>) => Promise<Record<string, any>>,
 *   listChecks: (projectId: string, obligationId?: string) => Promise<Record<string, any>[]>,
 *   closeObligation: (projectId: string, obligationId: string, input?: Record<string, any>) => Promise<Record<string, any>>,
 *   reopenObligation: (projectId: string, obligationId: string, note?: string) => Promise<Record<string, any>>,
 *   refreshStaleness: (projectId: string) => Promise<Record<string, any>[]>,
 * }}
 */
export function createObligationActions(deps) {
  const { store, requireProject } = deps;

  /**
   * @param {string} projectId
   * @param {Record<string, any>} input
   * @returns {Promise<Record<string, any>>}
   */
  async function addObligation(projectId, input) {
    const project = requireProject(projectId);
    const record = normalizeObligation(input);
    store.appendRecord(project.id, "obligations", record);
    await store.touch(project.id);
    store.audit(project.id, {
      actor: "agent",
      action: "obligation/add",
      target: record.id,
      detail: { kind: record.kind, authorityRequired: record.authorityRequired },
    });
    return record;
  }

  /**
   * @param {string} projectId
   * @returns {Promise<any[]>}
   */
  async function listObligations(projectId) {
    requireProject(projectId);
    return store.readRecords(projectId, "obligations");
  }

  /**
   * 记录一次检查结果（M1 只落账；执行 checkers 是 M2）。
   * @param {string} projectId
   * @param {Record<string, any>} input
   * @returns {Promise<Record<string, any>>}
   */
  async function addCheck(projectId, input) {
    const project = requireProject(projectId);
    const verdict = String(input?.verdict ?? "");
    if (!["pass", "fail", "unknown"].includes(verdict)) {
      throw new CasefileInputError(
        "invalid-input",
        `verdict 必须是 pass | fail | unknown，收到 ${JSON.stringify(input?.verdict)}`,
      );
    }
    const record = {
      id: newId("check"),
      obligationId: String(input?.obligationId ?? ""),
      checker: String(input?.checker ?? "manual"),
      checkerVersion: String(input?.checkerVersion ?? "1"),
      verdict,
      implementationDigest:
        input?.implementationDigest == null ? null : String(input.implementationDigest),
      originalDigest: input?.originalDigest == null ? null : String(input.originalDigest),
      evidenceFetchedAt:
        input?.evidenceFetchedAt == null ? nowIso() : String(input.evidenceFetchedAt),
      detail: input?.detail == null ? "" : String(input.detail).slice(0, 2000),
      at: nowIso(),
    };
    store.appendRecord(project.id, "checks", record);
    await store.touch(project.id);
    store.audit(project.id, {
      actor: "agent",
      action: "check/add",
      target: record.id,
      detail: { obligationId: record.obligationId, verdict },
    });
    return record;
  }

  /**
   * @param {string} projectId
   * @param {string} [obligationId]
   * @returns {Promise<any[]>}
   */
  async function listChecks(projectId, obligationId) {
    requireProject(projectId);
    const rows = store.readRecords(projectId, "checks");
    return obligationId == null
      ? rows
      : rows.filter((/** @type {any} */ item) => item.obligationId === obligationId);
  }

  /**
   * 关闭义务的硬门（spec/03-acceptance.md §1.3）：
   * 必须有 fresh 的 PASS 检查，且实现/原件 digest 与义务绑定的一致。
   * @param {string} projectId
   * @param {string} obligationId
   * @param {{ checkId?: string, note?: string }} [input]
   * @returns {Promise<Record<string, any>>}
   */
  async function closeObligation(projectId, obligationId, input = {}) {
    const project = requireProject(projectId);
    const obligations = store.readRecords(project.id, "obligations");
    const obligation = obligations.find((/** @type {any} */ item) => item.id === obligationId);
    if (!obligation) {
      throw new CaseStoreError("not-found", `义务不存在：${obligationId}`);
    }
    if (obligation.status === "pass") return obligation;
    const checks = store
      .readRecords(project.id, "checks")
      .filter((/** @type {any} */ item) => item.obligationId === obligationId);
    // 判定逻辑见 core/closure.js（纯函数，可单测）。
    const { blockers, chosen } = evaluateObligationClosure({
      obligation,
      checks,
      checkId: input.checkId,
    });
    if (blockers.length > 0) {
      throw new CasefileActionError(
        "obligationTooTall",
        `义务 ${obligationId} 还不能关闭：${blockers.join("、")}`,
      );
    }
    /** @type {any} */
    if (!chosen) throw new CasefileActionError("obligationTooTall", "缺少可用检查");
    /** @type {any} */
    const next = {
      ...obligation,
      status: "pass",
      checkIds: [...(obligation.checkIds ?? []), chosen.id],
      closedBy: "agent",
      closedAt: nowIso(),
      note: input.note == null ? "" : String(input.note).slice(0, 2000),
      version: Number(obligation.version ?? 1) + 1,
    };
    store.appendRecord(project.id, "obligations", next);
    await store.touch(project.id);
    store.audit(project.id, {
      actor: "agent",
      action: "obligation/close",
      target: next.id,
      detail: { checkId: chosen.id },
    });
    return next;
  }

  /**
   * @param {string} projectId
   * @param {string} obligationId
   * @param {string} [note]
   * @returns {Promise<Record<string, any>>}
   */
  async function reopenObligation(projectId, obligationId, note) {
    const project = requireProject(projectId);
    const obligations = store.readRecords(project.id, "obligations");
    const obligation = obligations.find((/** @type {any} */ item) => item.id === obligationId);
    if (!obligation) throw new CaseStoreError("not-found", `义务不存在：${obligationId}`);
    /** @type {any} */
    const next = {
      ...obligation,
      status: "open",
      note: note == null ? (obligation.note ?? "") : String(note).slice(0, 2000),
      version: Number(obligation.version ?? 1) + 1,
    };
    store.appendRecord(project.id, "obligations", next);
    await store.touch(project.id);
    store.audit(project.id, { actor: "agent", action: "obligation/reopen", target: next.id });
    return next;
  }

  // ---------- 构建 / 验收 ----------

  /**
   * 依据最新构建 digest 重开已失效的已关闭义务。
   * @param {string} projectId
   * @returns {Promise<any[]>}
   */
  async function refreshStaleness(projectId) {
    const project = requireProject(projectId);
    const data = store.readAll(project.id);
    const current = latestBuild(data.builds);
    const stale = findStaleObligations({
      obligations: data.obligations,
      checks: data.checks,
      implementationDigest: current?.implementationDigest ?? null,
      originalDigest: project.capabilityHash ?? null,
    });
    /** @type {any[]} */
    const reopened = [];
    for (const entry of stale) {
      const obligation = data.obligations.find(
        (/** @type {any} */ item) => item.id === entry.obligationId,
      );
      if (!obligation) continue;
      const next = {
        ...obligation,
        status: "open",
        note: `stale: ${entry.reasons.join(",")}`,
        version: Number(obligation.version ?? 1) + 1,
      };
      store.appendRecord(project.id, "obligations", next);
      reopened.push({ obligationId: next.id, reasons: entry.reasons });
      store.audit(project.id, {
        actor: "agent",
        action: "obligation/stale",
        target: next.id,
        detail: { reasons: entry.reasons },
      });
    }
    if (reopened.length > 0) await store.touch(project.id);
    return reopened;
  }

  return {
    addObligation,
    listObligations,
    addCheck,
    listChecks,
    closeObligation,
    reopenObligation,
    refreshStaleness,
  };
}
