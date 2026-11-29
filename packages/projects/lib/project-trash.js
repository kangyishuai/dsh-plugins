// @ts-check
// **项目回收站**：看（listTrash）/ 清单条（deleteTrashEntry）/ 还原（restoreTrash）/ 按保留期清理（purgeTrash）。
//
// 为什么从 service.js 抽出来：这是 ADR 0002（破坏性操作）的落地形态——默认 dry-run、
// 真删要显式 confirm、必须能看能还原。四个动作共享同一套「trash 目录 + manifest」知识，
// 与项目/线程/审批的业务逻辑无关。依赖只有「取 store + 数据根 + 目录体积统计」。

import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";

import { projectWorkspaceDir } from "./paths.js";
import { buildPurgeManifest, DEFAULT_RETENTION_DAYS, selectExpired } from "./purge.js";
import { isSafeRecordKey } from "./store.js";
import { TRASH_DIR, trashProjectIdOf } from "./trash.js";

/**
 * @param {{
 *   getStore: () => any,
 *   dataRoot: string,
 *   sizeOf: (target: string) => number,
 * }} input
 */
export function createProjectTrash(input) {
  const { getStore, dataRoot, sizeOf } = input;

  /**
   * 回收站里有哪些项目（规格 §7.5 行 4a 的可恢复性：**能删就要能看、能还原**）。
   * 直接扫数据根下的 `trash/`，每个子目录读 manifest.json。
   */
  function listTrash() {
    const root = join(dataRoot, TRASH_DIR);
    if (!existsSync(root)) return { entries: [] };
    /** @type {any[]} */
    const entries = [];
    for (const name of readdirSync(root)) {
      const dir = join(root, name);
      const manifestPath = join(dir, "manifest.json");
      if (!existsSync(manifestPath)) continue;
      try {
        const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
        const deletedAt = Date.parse(String(manifest?.deletedAt ?? "")) || 0;
        const project = manifest?.project ?? {};
        entries.push({
          entryId: name,
          projectId: String(project.id ?? ""),
          name: String(project.name ?? "(未命名)"),
          deletedAt,
          threadCount: Array.isArray(manifest?.threads) ? manifest.threads.length : 0,
          sizeBytes: sizeOf(dir),
          restorable: String(project.id ?? "") !== "",
        });
      } catch {
        // 认不出的条目保留在列表里并标不可恢复，绝不静默忽略（约定 1）
        entries.push({
          entryId: name,
          projectId: "",
          name,
          deletedAt: 0,
          threadCount: 0,
          sizeBytes: 0,
          restorable: false,
        });
      }
    }
    entries.sort((a, b) => b.deletedAt - a.deletedAt);
    return { entries };
  }

  /**
   * 彻底删除**一个**回收站条目（不可恢复）。ADR 0002：必须显式 confirm，并写审计。
   * 与 purgeTrash 的区别：那个只清「超过保留期」的，这个是用户主动清"刚删错又不想留"的。
   * @param {{ entryId?: string, confirm?: boolean }} [options]
   */
  function deleteTrashEntry(options) {
    const input = options ?? {};
    const entryId = String(input.entryId ?? "");
    if (
      !/^[A-Za-z0-9_.-]+$/u.test(entryId) ||
      entryId === "." ||
      entryId === ".." ||
      entryId.includes("..")
    ) {
      throw new Error("projects: invalid trash entry");
    }
    const dir = join(dataRoot, TRASH_DIR, entryId);
    if (!existsSync(dir)) throw new Error(`projects: trash entry not found ${entryId}`);
    if (input.confirm !== true) {
      // 不确认时只报影响面，不动手（与 purgeTrash 的 dry-run 同款语义）
      return { ok: false, reason: "confirm-required", entryId, bytes: sizeOf(dir) };
    }
    const bytes = sizeOf(dir);
    rmSync(dir, { recursive: true, force: true });
    const store = getStore();
    store.appendAudit({ action: "trash/entry-deleted", entryId, bytes });
    store.save();
    return { ok: true, entryId, bytes };
  }

  /**
   * 从回收站恢复一个项目（把 manifest 里的元数据放回仓储，内容目录搬回去）。
   * @param {string} entryId 回收站子目录名（不接受路径分隔符）
   */
  function restoreTrash(entryId) {
    const store = getStore();
    const id = String(entryId ?? "");
    if (!/^[A-Za-z0-9_.-]+$/u.test(id) || id.includes("..")) {
      throw new Error("projects: invalid trash entry");
    }
    const dir = join(dataRoot, TRASH_DIR, id);
    const manifestPath = join(dir, "manifest.json");
    if (!existsSync(manifestPath)) throw new Error(`projects: trash entry not found ${id}`);
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
    const project = manifest?.project;
    if (!project?.id) throw new Error("projects: trash manifest has no project");
    // AUD-PROJ-11：manifest 是**回收站里的文件**，可能被本地改坏/改过。它里面的 project.id
    // 会被拼进 `<dataRoot>/<id>` 与 `<dataRoot>/workspaces/<id>` 做 rename 目标：
    // 以前只校验回收站**目录名**，manifest 里改成 `../../x` 就能把内容搬出数据根。
    // 与 store.load 同口径（isSafeRecordKey）再拒一次，纵深防御。
    if (!isSafeRecordKey(String(project.id))) {
      store.appendAudit({
        action: "project/restore-refused",
        entryId: id,
        reason: "unsafe-project-id",
      });
      store.save();
      throw new Error("projects: trash manifest has an unsafe project id");
    }

    // 同一 sessionId 可能已被挂到别的项目：恢复时不能静默覆盖那条线程（复审 P2）。
    const restoredThreads = (Array.isArray(manifest.threads) ? manifest.threads : []).filter(
      (/** @type {any} */ thread) => {
        const sessionId = String(thread?.sessionId ?? "");
        if (sessionId === "") return false;
        const current = store.state?.threads?.[sessionId];
        return !current || String(current.projectId ?? "") === String(project.id);
      },
    );
    const skippedThreads =
      (Array.isArray(manifest.threads) ? manifest.threads : []).length - restoredThreads.length;
    const restored = store.restoreProject({
      project,
      threads: restoredThreads,
      usage: manifest?.usage ?? null,
    });
    // 内容目录与 workspace 都搬回原位（失败则报错，元数据已恢复但数据留在回收站，可再试）
    const restoreDir = (
      /** @type {string} */ name,
      /** @type {string} */ target,
      /** @type {string} */ label,
    ) => {
      const source = join(dir, name);
      if (!existsSync(source)) return;
      try {
        mkdirSync(dirname(target), { recursive: true, mode: 0o700 });
        renameSync(source, target);
      } catch (error) {
        store.appendAudit({
          action: "project/restore-content-failed",
          projectId: project.id,
          reason: `${label}: ${String(/** @type {any} */ (error)?.message ?? error)}`.slice(0, 160),
        });
        store.save();
        throw new Error(
          `projects: ${label} restore failed (${String(/** @type {any} */ (error)?.message ?? error)})`,
        );
      }
    };
    restoreDir("content", join(dataRoot, String(project.id)), "content");
    // 无目录项目的线程 cwd 在 dataRoot/workspaces/<id>：删除时搬进回收站，恢复必须搬回去
    restoreDir("workspace", projectWorkspaceDir(dataRoot, project.id), "workspace");
    rmSync(dir, { recursive: true, force: true });
    store.appendAudit({
      action: "project/restored",
      projectId: project.id,
      entryId: id,
      threadCount: restored.threadCount,
      ...(skippedThreads > 0 ? { skippedThreads } : {}),
    });
    store.save();
    return {
      ok: true,
      projectId: project.id,
      name: restored.project.name,
      threadCount: restored.threadCount,
    };
  }

  /**
   * 回收站保留期清理（规格 §7.5 行 4c）。
   * 三道硬前提：开关 `purgeAfterRetention` 打开、调用方显式确认、只处理**超保留期**的条目。
   * 默认 dry-run：只报告「会删什么」，不真删。
   * @param {{ dryRun?: boolean, confirm?: string, retentionDays?: number, projectId?: string }} [options]
   * @returns {{ ok: boolean, reason?: string, eligible: any[], kept: number, purged: string[], manifestPath: string|null }}
   */
  function purgeTrash(options) {
    const store = getStore();
    const input = options ?? {};
    const dryRun = input.dryRun !== false; // 省略时按 dry-run 处理，删东西必须是显式选择

    /** @type {any[]} */
    const entries = [];
    const onlyProjectId = input.projectId ? String(input.projectId) : "";
    const dir = join(dataRoot, TRASH_DIR);
    if (dir) {
      /** @type {string[]} */
      let names = [];
      try {
        names = readdirSync(dir, { withFileTypes: true })
          .filter((entry) => entry.isDirectory())
          .map((entry) => entry.name);
      } catch {
        names = [];
      }
      for (const name of names) {
        // 目录名是 `<projectId>-<ISO 时间戳>`；projectId 不含 "-"（prj_xxx）
        const projectId = trashProjectIdOf(name);
        if (onlyProjectId !== "" && projectId !== onlyProjectId) continue;
        const full = join(dir, name);
        entries.push({ name, projectId, path: full, bytes: sizeOf(full) });
      }
    }
    // 开关语义：按项目过滤时看该项目的开关；全局清理时"任一项目打开"即可（旧口径）
    const projects = onlyProjectId
      ? [store.getProject(onlyProjectId)].filter(Boolean)
      : store.listProjects();

    const retentionDays = Number.isFinite(input.retentionDays)
      ? Number(input.retentionDays)
      : DEFAULT_RETENTION_DAYS;
    const { eligible, kept } = selectExpired(entries, { retentionDays });

    if (dryRun) {
      return { ok: true, eligible, kept, purged: [], manifestPath: null };
    }

    // 真删：开关 + 显式确认
    const switchOn = projects.some(
      (/** @type {any} */ project) => project?.policy?.danger?.purgeAfterRetention === true,
    );
    if (!switchOn) {
      store.appendAudit({ action: "trash/purge-refused", reason: "switch-off" });
      store.save();
      return { ok: false, reason: "switch-off", eligible, kept, purged: [], manifestPath: null };
    }
    if (String(input.confirm ?? "").trim() !== "purge") {
      store.appendAudit({ action: "trash/purge-refused", reason: "confirm-required" });
      store.save();
      return {
        ok: false,
        reason: "confirm-required",
        eligible,
        kept,
        purged: [],
        manifestPath: null,
      };
    }

    // ② 执行前生成可恢复清单
    const purgedAt = new Date().toISOString();
    const manifest = buildPurgeManifest({ purgedAt, retentionDays, entries: eligible });
    const manifestPath = join(dataRoot, "trash", `purge-${purgedAt.replace(/[:.]/gu, "-")}.md`);
    try {
      mkdirSync(join(dataRoot, "trash"), { recursive: true });
      writeFileSync(manifestPath, manifest, { mode: 0o600 });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      store.appendAudit({ action: "trash/purge-refused", reason: `manifest-failed: ${message}` });
      store.save();
      return {
        ok: false,
        reason: "manifest-failed",
        eligible,
        kept,
        purged: [],
        manifestPath: null,
      };
    }

    const purged = [];
    for (const entry of eligible) {
      try {
        rmSync(entry.path, { recursive: true, force: true });
        purged.push(entry.name);
      } catch {
        /* 单个失败不影响其它；下面审计里会体现数量差异 */
      }
    }
    store.appendAudit({
      action: "trash/purged",
      count: purged.length,
      eligible: eligible.length,
      kept,
      retentionDays,
      manifestPath,
    });
    store.save();
    return { ok: true, eligible, kept, purged, manifestPath };
  }

  return { listTrash, deleteTrashEntry, restoreTrash, purgeTrash };
}
