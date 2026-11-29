// @ts-check
// actions.js：casefile 的全部业务动作（纯 Node，不 import 宿主包，可单测）。
//
// 分工：service.js 只做「数据根解析 + Remote 声明 + 会话记忆」；本文件承载
// 项目/证据/结论/功能/未知项/规格包的实际逻辑，tools.js 与 Remote 共用同一份实现。

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { createAutonomyActions } from "./autonomy-actions.js";
import { parseArchitectures, summarizeAppBundle } from "./core/app-bundle.js";
import { normalizeAutonomy } from "./core/autonomy.js";
import { createCheckers } from "./core/checks.js";
import { evaluateObligationClosure } from "./core/closure.js";
import { CasefileActionError } from "./core/errors.js";
import { awaitLogin } from "./core/login-wait.js";
import { gradeCapabilities } from "./core/manifest.js";
import {
  CasefileInputError,
  newId,
  normalizeClaim,
  normalizeEvidence,
  normalizeFeature,
  normalizeObligation,
  normalizeUnknown,
  nowIso,
  projectStats,
} from "./core/model.js";
import { buildOverview, summarizeOverview } from "./core/overview.js";
import { evaluateClose } from "./core/report.js";
import { findStaleObligations, latestBuild } from "./core/runs.js";
import { CaseStoreError } from "./core/store.js";
import { createSpecActions } from "./spec-actions.js";
import { createTrashActions } from "./trash-actions.js";

/**
 * 造一组动作（项目/证据/结论/功能/未知项/义务 + 规格包导出与摄入）。
 *
 * 动作集合由 `baseActions`（本文件）与 `specActions`（lib/spec-actions.js）合并而成；
 * 后者有显式返回类型，所以合并后的类型仍然逐个方法可见。
 * @param {{
 *   store: import("./core/store.js").CaseStore,
 *   currentProject?: Map<string, string>,
 *   dataRoot?: string,
 *   runner?: (command: string, options?: Record<string, any>) => Promise<Record<string, any>>,
 *   onWaitChange?: (state: Record<string, any> | null) => void,
 *   provenance?: () => { reaVersion?: string | null, capabilityHash?: string | null, toolNames?: readonly string[] } | null,
 *   sessions?: {
 *     create(input: { cwd: string }): Promise<{ sessionId: string }>,
 *     prompt(input: { sessionId: string, text: string }): Promise<void>,
 *     wait(input: { sessionId: string, timeoutMs?: number }): Promise<{ reason: string, output?: any }>,
 *   },
 * }} options
 */
export function createActions(options) {
  const store = options.store;
  const currentProject = options.currentProject ?? new Map();
  const dataRoot = options.dataRoot ?? store.rootDir;
  const sessions = options.sessions;
  const onWaitChange = options.onWaitChange;
  const runner = options.runner ?? null;
  const provenance = options.provenance ?? null;

  // 会话 → 项目的指针落盘（AUD-CASEFILE-01）：重启后同一个会话仍能 recall。
  // 只存「会话 → 项目 id」的轻量索引；项目数据本身仍在 projects/<id>/。
  const pointerFile = join(dataRoot, "session-pointers.json");
  const MAX_POINTERS = 200;
  let pointersLoaded = false;
  /** 懒加载：第一次 recall/remember 时才读盘，避免每个会话启动都摸文件。 */
  const loadPointers = () => {
    if (pointersLoaded) return;
    pointersLoaded = true;
    /** @type {any} */
    let value;
    try {
      value = store.readJson(pointerFile);
    } catch (error) {
      // 更高版本的指针文件（降级场景）或坏文件：指针只是加速提示，读不了就按「没有」处理，
      // 不能让所有省略 projectId 的工具调用一起失败（复审 F7）。
      store.logger.warn?.(`casefile: 会话指针读不了（按无指针处理）：${String(error)}`);
      return;
    }
    const pointers = value?.pointers;
    if (pointers == null || typeof pointers !== "object") return;
    for (const [sessionId, projectId] of Object.entries(pointers)) {
      if (typeof sessionId === "string" && typeof projectId === "string") {
        currentProject.set(sessionId, projectId);
      }
    }
  };
  const persistPointers = () => {
    /** @type {Record<string, string>} */
    const pointers = {};
    for (const [sessionId, projectId] of currentProject) pointers[sessionId] = projectId;
    // Map 尾部是最近使用过的会话（remember 会先 delete 再 set）；超上限时丢最久没用的。
    const keys = Object.keys(pointers);
    for (const key of keys.slice(0, Math.max(0, keys.length - MAX_POINTERS))) {
      delete pointers[key];
    }
    // 落盘只影响「重启后还能 recall」；写失败（只读数据根/磁盘写满）只告警，
    // 不拖垮 remember 及调用它的工具动作（复审 F6）。
    try {
      store.writeJson(pointerFile, { version: 1, updatedAt: nowIso(), pointers });
    } catch (error) {
      store.logger.warn?.(`casefile: 会话指针落盘失败（仅本次进程内有效）：${String(error)}`);
    }
  };
  // checker 需要固定形状的 runner；外层 runner 更宽松，这里做一次归一。
  const checkerRunner =
    runner == null
      ? undefined
      : async (/** @type {string} */ command, /** @type {any} */ runOptions) => {
          const result = await runner(command, runOptions);
          return {
            exitCode:
              typeof result?.exitCode === "number"
                ? result.exitCode
                : typeof result?.code === "number"
                  ? result.code
                  : 0,
            stdout: String(result?.stdout ?? ""),
            stderr: String(result?.stderr ?? ""),
          };
        };
  const checkers = createCheckers({ runner: checkerRunner });

  /**
   * 把 Info.plist（XML 或二进制）转成 JSON 对象。
   * @param {string} plistPath
   * @returns {Promise<Record<string, any>>}
   */
  const readPlistAsJson = async (/** @type {string} */ plistPath) => {
    if (runner != null) {
      const result = await runner(`plutil -convert json -o - ${JSON.stringify(plistPath)}`);
      const text = String(result?.stdout ?? "").trim();
      if (text !== "") return JSON.parse(text);
    }
    // 没有 runner 或 plutil 没输出：只在文件本身就是 JSON 形式时接受
    const raw = readFileSync(plistPath, "utf8").trim();
    if (raw.startsWith("{")) return JSON.parse(raw);
    throw new CasefileInputError(
      "invalid-input",
      "无法解析 Info.plist：它可能是 XML 或二进制，需要在 macOS 上用 plutil 转换（runner 不可用）",
    );
  };

  /**
   * @param {string} projectId
   * @returns {Record<string, any>}
   */
  const requireProject = (projectId) => {
    const id = String(projectId ?? "");
    const project = store.getProject(id);
    if (!project) throw new CaseStoreError("project-not-found", `项目不存在：${id || "(空)"}`);
    return project;
  };

  /**
   * @param {any} exec
   * @returns {string | undefined}
   */
  const sessionOf = (exec) => {
    const id = exec?.agent?.id;
    return typeof id === "string" && id !== "" ? id : undefined;
  };

  const baseActions = {
    // ---------- 会话记忆 ----------

    /**
     * 记住「本会话当前项目」，并落盘（重启后仍可 recall）。
     * 任何拿到显式 projectId 的工具调用都会走到这里，不再只依赖 open。
     * @param {any} exec
     * @param {string} projectId
     */
    remember(exec, projectId) {
      const sessionId = sessionOf(exec);
      const id = String(projectId ?? "");
      if (sessionId === undefined || id === "") return;
      // 先删后设：让刚用过的会话排到 Map 尾部，淘汰时先丢最久没用的（LRU，不是 FIFO）。
      currentProject.delete(sessionId);
      currentProject.set(sessionId, id);
      persistPointers();
    },

    /**
     * 取「本会话当前项目」；项目已不存在时自清理悬空指针。
     * @param {any} exec
     * @returns {string | undefined}
     */
    recall(exec) {
      loadPointers();
      const sessionId = sessionOf(exec);
      if (sessionId === undefined) return undefined;
      const id = currentProject.get(sessionId);
      if (typeof id !== "string" || id === "") return undefined;
      try {
        if (!store.getProject(id)) {
          currentProject.delete(sessionId);
          persistPointers();
          return undefined;
        }
      } catch {
        // 读不了（高版本文件 / 非法 id）时保持指针，让下一步动作自己报稳定错误码。
        return id;
      }
      return id;
    },

    // ---------- 项目 ----------

    /** @returns {Promise<any[]>} */
    async listProjects() {
      return store.listProjects().map((project) => {
        const data = store.readAll(project.id);
        return projectStats(project, data);
      });
    },

    /**
     * 打开项目：显式 id 命中已有项目时直接打开它（不再报 project-exists），
     * 否则新建。两种情况都会建立「本会话当前项目」指针。
     * @param {Record<string, any>} input
     * @param {any} [exec]
     * @returns {Promise<Record<string, any>>}
     */
    async openProject(input, exec) {
      const wantedId = input?.id == null ? null : String(input.id);
      if (wantedId != null && wantedId !== "") {
        const existing = store.getProject(wantedId);
        if (existing) {
          store.markLastOpened(existing.id);
          if (exec) this.remember(exec, existing.id);
          // 不重写 project.json：打开已有项目不应改它的标题/授权档/工具锚点。
          return { ...existing, reopened: true };
        }
      }
      const project = store.createProject(input ?? {});
      // 把"当时用的哪套工具"锚进项目：REA 版本 + 工具面哈希。
      const probe = typeof provenance === "function" ? provenance() : null;
      const anchored = probe
        ? store.updateProject(project.id, {
            reaVersion: probe.reaVersion ?? undefined,
            capabilityHash: probe.capabilityHash,
          })
        : project;
      store.markLastOpened(anchored.id);
      if (exec) this.remember(exec, anchored.id);
      return anchored;
    },

    /**
     * @param {string} projectId
     * @returns {Promise<Record<string, any>>}
     */
    async detail(projectId) {
      const project = requireProject(projectId);
      // UI 选中项目走的也是这条：记「最近打开」，供缺失 projectId 时的提示使用。
      store.markLastOpened(project.id);
      const data = store.readAll(project.id);
      return {
        project,
        // 面板要显示当前自主性级别（L3 是危险状态，必须看得见）
        autonomy: normalizeAutonomy(project.autonomy),
        stats: projectStats(project, data),
        claims: data.claims,
        evidence: data.evidence,
        features: data.features,
        unknowns: data.unknowns,
        obligations: data.obligations,
        builds: data.builds,
        checks: data.checks,
        attestations: data.attestations,
      };
    },

    /**
     * @param {string} projectId
     * @param {Record<string, any>} patch
     * @returns {Promise<Record<string, any>>}
     */
    async updateProject(projectId, patch) {
      return store.updateProject(projectId, patch ?? {});
    },

    /**
     * @param {string} projectId
     * @param {ReturnType<typeof import("./core/manifest.js").diffCapabilities>} capabilities
     * @returns {Promise<Record<string, any>>}
     */
    async status(projectId, capabilities) {
      const detail = await this.detail(projectId);
      return { ...detail, capabilities: gradeCapabilities(capabilities) };
    },

    /**
     * @param {ReturnType<typeof import("./core/manifest.js").diffCapabilities>} capabilities
     * @returns {Promise<Record<string, any>>}
     */
    async diagnose(capabilities) {
      return {
        dataRoot,
        projects: store.listProjects().length,
        rea: {
          availableTools: capabilities.availableReaTools,
          present: capabilities.present,
          missingRequired: capabilities.missingRequired,
          missingOptional: capabilities.missingOptional,
          capabilityHash: capabilities.capabilityHash,
        },
        grade: gradeCapabilities(capabilities),
      };
    },

    // ---------- 证据 ----------

    /**
     * @param {string} projectId
     * @param {Record<string, any>} input
     * @param {any} [exec]
     * @returns {Promise<Record<string, any>>}
     */
    async addEvidence(projectId, input, exec) {
      const project = requireProject(projectId);
      const record = normalizeEvidence({
        ...input,
        // 外部摄入时，同一份报告可以同时是多条证据的出处：允许直接传入已归档对象。
        artifact: input?.artifact ?? null,
        sessionId: input?.sessionId ?? sessionOf(exec) ?? null,
      });
      // 先校验后归档：其余字段校验失败时不应该先把文件复制进项目目录（AUD-CASEFILE-06 孤儿产物）。
      // 产物接管：/tmp 里的东西会被清理，清了 sha256 就无法复算，项目只能停在 investigating。
      if (typeof input?.artifactPath === "string" && input.artifactPath.trim() !== "") {
        record.artifact = store.archiveArtifact(project.id, input.artifactPath);
      }
      store.appendRecord(project.id, "evidence", record);
      await store.touch(project.id);
      store.audit(project.id, {
        actor: "agent",
        action: "evidence/add",
        target: record.id,
        detail: { kind: record.kind, confidence: record.confidence },
      });
      return record;
    },

    /**
     * @param {string} projectId
     * @param {Record<string, any>} [filter]
     * @returns {Promise<any[]>}
     */
    async listEvidence(projectId, filter = {}) {
      requireProject(projectId);
      return store.readRecords(projectId, "evidence").filter((item) => {
        if (filter?.kind && item.kind !== filter.kind) return false;
        if (filter?.confidence && item.confidence !== filter.confidence) return false;
        if (filter?.claimId && !(item.claimIds ?? []).includes(filter.claimId)) return false;
        return true;
      });
    },

    /**
     * @param {string} projectId
     * @param {string} evidenceId
     * @returns {Promise<Record<string, any>>}
     */
    async showEvidence(projectId, evidenceId) {
      requireProject(projectId);
      const found = store.readRecords(projectId, "evidence").find((item) => item.id === evidenceId);
      if (!found) throw new CaseStoreError("not-found", `证据不存在：${evidenceId}`);
      return found;
    },

    // ---------- 结论 ----------

    /**
     * @param {string} projectId
     * @param {Record<string, any>} input
     * @returns {Promise<Record<string, any>>}
     */
    async addClaim(projectId, input) {
      const project = requireProject(projectId);
      const record = normalizeClaim(input);
      store.appendRecord(project.id, "claims", record);
      await store.touch(project.id);
      store.audit(project.id, {
        actor: "agent",
        action: "claim/add",
        target: record.id,
        detail: { kind: record.kind, status: record.status },
      });
      return record;
    },

    /**
     * @param {string} projectId
     * @param {Record<string, any>} [filter]
     * @returns {Promise<any[]>}
     */
    async listClaims(projectId, filter = {}) {
      requireProject(projectId);
      return store.readRecords(projectId, "claims").filter((item) => {
        if (typeof filter?.selected === "boolean" && item.selected !== filter.selected)
          return false;
        if (filter?.status && item.status !== filter.status) return false;
        if (filter?.featureId && !(item.featureIds ?? []).includes(filter.featureId)) return false;
        return true;
      });
    },

    /**
     * @param {string} projectId
     * @param {string} query
     * @returns {Promise<any[]>}
     */
    async searchClaims(projectId, query) {
      requireProject(projectId);
      const needle = String(query ?? "").toLowerCase();
      if (needle === "") return [];
      return store.readRecords(projectId, "claims").filter((item) => {
        const haystack = `${item.text ?? ""} ${(item.limitations ?? []).join(" ")}`.toLowerCase();
        return haystack.includes(needle);
      });
    },

    /**
     * 勾选/取消结论（append-only：追加同 id 的新记录，读时后者胜）。
     * @param {string} projectId
     * @param {string[]} claimIds
     * @param {boolean} selected
     * @returns {Promise<any[]>}
     */
    async selectClaims(projectId, claimIds, selected) {
      const project = requireProject(projectId);
      const wanted = new Set((Array.isArray(claimIds) ? claimIds : []).map(String));
      if (wanted.size === 0) {
        throw new CasefileInputError("invalid-input", "claimIds 不能为空");
      }
      const rows = store.readRecords(project.id, "claims");
      /** @type {any[]} */
      const updated = [];
      for (const claim of rows) {
        if (!wanted.has(claim.id)) continue;
        const next = { ...claim, selected: selected === true };
        store.appendRecord(project.id, "claims", next);
        updated.push(next);
      }
      if (updated.length === 0) {
        throw new CaseStoreError("not-found", `没有匹配的结论：${[...wanted].join("、")}`);
      }
      await store.touch(project.id);
      store.audit(project.id, {
        actor: "agent",
        action: "claim/select",
        target: [...wanted].join(","),
        detail: { selected: selected === true, count: updated.length },
      });
      return updated;
    },

    // ---------- 功能 / 未知项 ----------

    /**
     * @param {string} projectId
     * @param {Record<string, any>} input
     * @returns {Promise<Record<string, any>>}
     */
    async addFeature(projectId, input) {
      const project = requireProject(projectId);
      const record = normalizeFeature(input);
      store.appendRecord(project.id, "features", record);
      await store.touch(project.id);
      store.audit(project.id, {
        actor: "agent",
        action: "feature/add",
        target: record.id,
        detail: { name: record.name },
      });
      return record;
    },

    /**
     * @param {string} projectId
     * @returns {Promise<any[]>}
     */
    async listFeatures(projectId) {
      requireProject(projectId);
      return store.readRecords(projectId, "features");
    },

    /**
     * @param {string} projectId
     * @param {Record<string, any>} input
     * @returns {Promise<Record<string, any>>}
     */
    async addUnknown(projectId, input) {
      const project = requireProject(projectId);
      const record = normalizeUnknown(input);
      store.appendRecord(project.id, "unknowns", record);
      await store.touch(project.id);
      store.audit(project.id, {
        actor: "agent",
        action: "unknown/add",
        target: record.id,
        detail: { severity: record.severity },
      });
      return record;
    },

    /**
     * @param {string} projectId
     * @returns {Promise<any[]>}
     */
    async listUnknowns(projectId) {
      requireProject(projectId);
      return store.readRecords(projectId, "unknowns");
    },

    /**
     * @param {string} projectId
     * @param {string} unknownId
     * @param {string} [note]
     * @returns {Promise<Record<string, any>>}
     */
    async resolveUnknown(projectId, unknownId, note) {
      const project = requireProject(projectId);
      const found = store.readRecords(project.id, "unknowns").find((item) => item.id === unknownId);
      if (!found) throw new CaseStoreError("not-found", `未知项不存在：${unknownId}`);
      /** @type {any} */
      const next = {
        ...found,
        status: "resolved",
        note: note == null ? (found.note ?? "") : String(note).slice(0, 2000),
        resolvedAt: nowIso(),
      };
      store.appendRecord(project.id, "unknowns", next);
      await store.touch(project.id);
      store.audit(project.id, { actor: "agent", action: "unknown/resolve", target: next.id });
      return next;
    },

    // ---------- 义务与检查 ----------

    /**
     * @param {string} projectId
     * @param {Record<string, any>} input
     * @returns {Promise<Record<string, any>>}
     */
    async addObligation(projectId, input) {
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
    },

    /**
     * @param {string} projectId
     * @returns {Promise<any[]>}
     */
    async listObligations(projectId) {
      requireProject(projectId);
      return store.readRecords(projectId, "obligations");
    },

    /**
     * 记录一次检查结果（M1 只落账；执行 checkers 是 M2）。
     * @param {string} projectId
     * @param {Record<string, any>} input
     * @returns {Promise<Record<string, any>>}
     */
    async addCheck(projectId, input) {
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
    },

    /**
     * @param {string} projectId
     * @param {string} [obligationId]
     * @returns {Promise<any[]>}
     */
    async listChecks(projectId, obligationId) {
      requireProject(projectId);
      const rows = store.readRecords(projectId, "checks");
      return obligationId == null
        ? rows
        : rows.filter((item) => item.obligationId === obligationId);
    },

    /**
     * 关闭义务的硬门（spec/03-acceptance.md §1.3）：
     * 必须有 fresh 的 PASS 检查，且实现/原件 digest 与义务绑定的一致。
     * @param {string} projectId
     * @param {string} obligationId
     * @param {{ checkId?: string, note?: string }} [input]
     * @returns {Promise<Record<string, any>>}
     */
    async closeObligation(projectId, obligationId, input = {}) {
      const project = requireProject(projectId);
      const obligations = store.readRecords(project.id, "obligations");
      const obligation = obligations.find((item) => item.id === obligationId);
      if (!obligation) {
        throw new CaseStoreError("not-found", `义务不存在：${obligationId}`);
      }
      if (obligation.status === "pass") return obligation;
      const checks = store
        .readRecords(project.id, "checks")
        .filter((item) => item.obligationId === obligationId);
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
    },

    /**
     * @param {string} projectId
     * @param {string} obligationId
     * @param {string} [note]
     * @returns {Promise<Record<string, any>>}
     */
    async reopenObligation(projectId, obligationId, note) {
      const project = requireProject(projectId);
      const obligations = store.readRecords(project.id, "obligations");
      const obligation = obligations.find((item) => item.id === obligationId);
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
    },

    // ---------- 构建 / 验收 ----------

    /**
     * 依据最新构建 digest 重开已失效的已关闭义务。
     * @param {string} projectId
     * @returns {Promise<any[]>}
     */
    async refreshStaleness(projectId) {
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
    },

    /**
     * 读审计日志（只读）。
     * @param {string} projectId
     * @returns {any[]}
     */
    readAudit(projectId) {
      const project = requireProject(projectId);
      return store.readAudit(project.id);
    },

    /** @param {string} projectId */
    readRunData(projectId) {
      const data = store.readAll(projectId);
      return { builds: data.builds, checks: data.checks, obligations: data.obligations };
    },

    // ---------- 自动循环（M3） ----------

    // ---------- builder 会话（M2.5） ----------

    // ---------- 跨项目总览（M4） ----------

    /**
     * 所有项目的只读总览。
     * @returns {Promise<Record<string, any>>}
     */
    async overview() {
      const projects = store.listProjects();
      /** @type {Record<string, any>} */
      const dataById = {};
      for (const project of projects) {
        dataById[project.id] = store.readAll(project.id);
      }
      const overview = buildOverview(projects, dataById);
      return { ...overview, summary: summarizeOverview(overview) };
    },

    // ---------- 外部报告摄入 ----------

    // ---------- 自主性阶梯 ----------

    // ---------- 等登录（人机协作） ----------

    /**
     * 轮询等用户完成登录。带超时，不假装成功。
     * @param {string} projectId
     * @param {{
     *   endpoint: string, urlPrefix?: string, readyJs?: string,
     *   pollMs?: number, timeoutMs?: number,
     * }} input
     * @returns {Promise<Record<string, any>>}
     */
    async awaitLogin(projectId, input) {
      const project = requireProject(projectId);
      const startedAt = nowIso();
      const endpoint = String(input?.endpoint ?? "").trim();
      if (endpoint === "") {
        throw new CasefileInputError(
          "invalid-input",
          "endpoint 不能为空（形如 http://127.0.0.1:9223）",
        );
      }
      onWaitChange?.({
        active: true,
        projectId: project.id,
        endpoint,
        startedAt,
        hint: "请在弹出的浏览器窗口里完成登录；就绪后会自动继续。",
      });
      let result;
      try {
        result = await awaitLogin({
          endpoint,
          urlPrefix: input?.urlPrefix,
          readyJs: input?.readyJs,
          pollMs: input?.pollMs,
          timeoutMs: input?.timeoutMs,
        });
      } finally {
        onWaitChange?.(null);
      }
      store.audit(project.id, {
        actor: "agent",
        action: "access/await-login",
        target: endpoint,
        detail: { status: result.status, attempts: result.attempts, waitedMs: result.waitedMs },
      });
      return result;
    },

    // ---------- 覆盖率 / 关闭 / 报告（M3 收尾） ----------

    /**
     * macOS .app 勘察第一跳：读 Info.plist + 可执行架构，给一屏摘要。
     * 依赖 runner 调 plutil / lipo（都是系统自带）；拿不到就标 null，不猜。
     * @param {{ path: string }} input
     * @returns {Promise<Record<string, any>>}
     */
    async inspectAppBundle(input) {
      const appPath = String(input?.path ?? "").trim();
      if (appPath === "") {
        throw new CasefileInputError(
          "invalid-input",
          "path 不能为空（形如 /Applications/Foo.app）",
        );
      }
      const plistPath = join(appPath, "Contents", "Info.plist");
      if (!existsSync(plistPath)) {
        throw new CasefileInputError("invalid-input", `不是 macOS 应用包：缺 ${plistPath}`);
      }
      // Info.plist 可能是 XML（实测 Bob.app 就是），也可能是二进制；统一交给 plutil 转 JSON。
      // 直接 JSON.parse 会在 XML 上炸——真实使用一轮就踩到了。
      const plist = await readPlistAsJson(plistPath);
      const executableName =
        typeof plist.CFBundleExecutable === "string" ? plist.CFBundleExecutable : null;
      const executablePath =
        executableName == null ? null : join(appPath, "Contents", "MacOS", executableName);
      /** @type {string[]} */
      let architectures = [];
      if (executablePath != null && runner != null && existsSync(executablePath)) {
        try {
          const result = await runner(`lipo -archs ${JSON.stringify(executablePath)}`, {
            timeoutMs: 15000,
          });
          const out = typeof result?.stdout === "string" ? result.stdout : "";
          architectures = parseArchitectures(out);
        } catch {
          architectures = [];
        }
      }
      return summarizeAppBundle(plist, {
        architectures,
        executablePath: executablePath ?? undefined,
        infoPlistPath: plistPath,
      });
    },

    /**
     * 项目覆盖率与关闭闸门状态（只读预览，不写状态）。
     * @param {string} projectId
     * @param {{ minCoverage?: number, maxCheckAgeMs?: number }} [options]
     * @returns {Promise<Record<string, any>>}
     */
    async closePreview(projectId, options = {}) {
      const project = requireProject(projectId);
      const data = store.readAll(project.id);
      const current = latestBuild(data.builds);
      const verdict = evaluateClose({
        obligations: data.obligations,
        unknowns: data.unknowns,
        checks: data.checks,
        implementationDigest: current?.implementationDigest ?? null,
        minCoverage: options.minCoverage,
        maxCheckAgeMs: options.maxCheckAgeMs,
      });
      return { project: project.id, ...verdict };
    },

    /**
     * 关闭项目（硬门不通过就拒绝，且写审计）。
     * @param {string} projectId
     * @param {{ minCoverage?: number, note?: string }} [options]
     * @returns {Promise<Record<string, any>>}
     */
    async closeProject(projectId, options = {}) {
      const project = requireProject(projectId);
      if (project.state === "closed") return { project, alreadyClosed: true };
      const preview = await this.closePreview(project.id, options);
      if (!preview.ok) {
        throw Object.assign(new Error(`项目还不能关闭：${preview.blockers.join("、")}`), {
          code: "coverage-not-met",
          blockers: preview.blockers,
        });
      }
      const next = {
        ...project,
        state: "closed",
        closedAt: nowIso(),
        coverage: preview.coverage,
        note: options?.note == null ? "" : String(options.note).slice(0, 2000),
      };
      store.writeJson(join(store.projectDir(project.id), "project.json"), next);
      store.audit(project.id, {
        actor: "agent",
        action: "project/close",
        target: project.id,
        detail: { coverage: preview.coverage.ratio.toFixed(2) },
      });
      return { project: next, coverage: preview.coverage };
    },

    // ---------- 规格包 ----------
  };

  // 规格包 / 报告 / 打包 / 摄入另立模块（见 lib/spec-actions.js）：它们要调用证据/结论/未知项的
  // 写入动作，所以这里把已建好的动作作为端口传进去，避免两个模块各自实现一遍。
  return {
    ...baseActions,
    ...createSpecActions({
      store,
      dataRoot,
      requireProject,
      addEvidence: baseActions.addEvidence,
      addClaim: baseActions.addClaim,
      addUnknown: baseActions.addUnknown,
    }),
    // 回收站（破坏性操作的唯一实现，见 lib/trash-actions.js）。
    ...createTrashActions({ store, requireProject }),
    // 自主度 / 构建者 / 构建循环（见 lib/autonomy-actions.js）：会驱动宿主会话，
    // 所以要复用本文件里已建好的几项能力作为端口。
    ...createAutonomyActions({
      store,
      requireProject,
      sessions,
      checkers,
      closeObligation: baseActions.closeObligation,
      refreshStaleness: baseActions.refreshStaleness,
      readRunData: baseActions.readRunData,
    }),
  };
}

/** @typedef {ReturnType<typeof createActions>} CasefileActions */
