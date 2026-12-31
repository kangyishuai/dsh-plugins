// @ts-check
// **项目库**：项目目录的建/读/改/归档与列表（一个项目 = `<dataRoot>/projects/<id>/project.json`）。
//
// 为什么单独一个模块：这些动作共享一套「写入即原子、更新走锁、列表要能降级」的规则，原先和
// 回收站/审计/产物/会话索引挤在同一个 store 文件里。搬出来后：
//   ① 项目的生命周期（创建 → 更新 → 归档）在一个地方读得完整；
//   ② 依赖由调用方注入（读/写/锁/审计/路径），本模块不 import 宿主、不碰 ctx；
//   ③ 「最近打开」这类**提示性**状态与项目本体放在一起，避免再散到 service 层。
import { join } from "node:path";

import {
  assertPrivateReadableSync,
  ensurePrivateDirSync,
  readdirPrivateSync,
} from "../private-storage.js";

import { CaseStoreError } from "./errors.js";

import {
  CasefileInputError,
  ID_RE,
  normalizeProjectInput,
  nowIso,
  SCHEMA_VERSION,
  slugify,
} from "./model.js";

/**
 * 建一个项目库门面。
 * @param {{
 *   dataRoot: string,
 *   logger: any,
 *   projectDir: (projectId: string) => string,
 *   readJson: (file: string) => any,
 *   writeJson: (file: string, value: any) => void,
 *   updateJson: (file: string, mutate: (current: any) => any) => any,
 *   withLock: (key: string, fn: () => any) => any,
 *   audit: (projectId: string, entry: Record<string, any>) => void,
 * }} deps
 * @returns {any}
 */
export function createProjectRepo(deps) {
  /**
   * 列出磁盘上的项目 id。
   * @returns {string[]}
   */
  function listProjectIds() {
    const dir = join(deps.dataRoot, "projects");
    return readdirPrivateSync(deps.dataRoot, dir)
      .filter((entry) => entry.isDirectory() && ID_RE.test(entry.name))
      .map((entry) => entry.name)
      .sort();
  }

  /**
   * 记「最近打开的项目」（跨会话/UI 共用；只用于提示，不代替会话指针）。
   * @param {string} projectId
   */
  function markLastOpened(projectId) {
    const id = String(projectId ?? "");
    if (!ID_RE.test(id)) return;
    // 「最近打开」只用于缺 projectId 时的提示；数据根只读/磁盘写满时写不进去，
    // 不能因此让纯读动作（get/list）失败（复审 F6）。
    try {
      deps.writeJson(join(deps.dataRoot, "last-opened.json"), {
        version: 1,
        projectId: id,
        at: nowIso(),
      });
    } catch (error) {
      deps.logger.warn(`casefile: 记「最近打开」失败（忽略，不影响本次读取）：${String(error)}`);
    }
  }

  /**
   * 读「最近打开的项目」id；文件不存在/读坏返回 null。
   * @returns {string | null}
   */
  function lastOpenedProjectId() {
    const value = deps.readJson(join(deps.dataRoot, "last-opened.json"));
    const id = value?.projectId;
    return typeof id === "string" && ID_RE.test(id) ? id : null;
  }

  /**
   * 建项目（不覆盖已有）。
   * @param {Record<string, any>} input
   * @returns {Record<string, any>}
   */
  function createProject(input) {
    const normalized = normalizeProjectInput(input);
    const dir = deps.projectDir(normalized.id);
    if (assertPrivateReadableSync(deps.dataRoot, join(dir, "project.json"))) {
      throw new CaseStoreError("project-exists", `项目已存在：${normalized.id}`);
    }
    const now = nowIso();
    const project = {
      version: SCHEMA_VERSION,
      id: normalized.id,
      title: normalized.title,
      target: normalized.target,
      authTier: normalized.authTier,
      scope: normalized.scope,
      reaVersion: normalized.reaVersion,
      capabilityHash: normalized.capabilityHash,
      state: "investigating",
      createdAt: now,
      updatedAt: now,
    };
    ensurePrivateDirSync(deps.dataRoot, dir);
    deps.writeJson(join(dir, "project.json"), project);
    deps.audit(project.id, {
      actor: "user",
      action: "project/create",
      target: project.id,
      detail: { title: project.title, authTier: project.authTier, scope: project.scope },
    });
    return project;
  }

  /**
   * 读项目；不存在返回 null。
   * @param {string} projectId
   * @returns {Record<string, any> | null}
   */
  function getProject(projectId) {
    return deps.readJson(join(deps.projectDir(projectId), "project.json"));
  }

  /**
   * 归档：状态改为 archived，文件保留。误建/待整理的项目用它收起来。
   * @param {string} projectId
   * @param {string} [reason]
   * @returns {Record<string, any>}
   */
  function archiveProject(projectId, reason) {
    const project = getProject(projectId);
    if (!project) throw new CaseStoreError("project-not-found", `项目不存在：${projectId}`);
    const next = {
      ...project,
      state: "archived",
      archivedAt: new Date().toISOString(),
      archiveReason: reason == null ? "" : String(reason).slice(0, 500),
    };
    deps.writeJson(join(deps.projectDir(projectId), "project.json"), next);
    return next;
  }

  /**
   * 局部更新项目字段。
   * @param {string} projectId
   * @param {Record<string, any>} patch
   * @returns {Record<string, any>}
   */
  function updateProject(projectId, patch) {
    const project = getProject(projectId);
    if (!project) throw new CaseStoreError("project-not-found", `项目不存在：${projectId}`);
    const next = { ...project };
    if (patch.title != null) next.title = String(patch.title).slice(0, 200);
    if (patch.authTier != null) {
      if (!["owned", "authorized", "research"].includes(String(patch.authTier))) {
        throw new CasefileInputError("invalid-input", `非法授权档：${patch.authTier}`);
      }
      next.authTier = String(patch.authTier);
    }
    if (patch.scope != null) {
      if (!["all", "selected"].includes(String(patch.scope))) {
        throw new CasefileInputError("invalid-input", `非法范围：${patch.scope}`);
      }
      next.scope = String(patch.scope);
    }
    if (patch.state != null) next.state = String(patch.state).slice(0, 32);
    if (patch.reaVersion != null) next.reaVersion = String(patch.reaVersion).slice(0, 64);
    if (patch.autonomy != null && typeof patch.autonomy === "object") {
      next.autonomy = {
        level: String(patch.autonomy.level ?? "L2").slice(0, 4),
        unlockedAt: patch.autonomy.unlockedAt ?? null,
        budget: patch.autonomy.budget ?? null,
      };
    }
    if (patch.capabilityHash != null)
      next.capabilityHash = String(patch.capabilityHash).slice(0, 128);
    next.updatedAt = nowIso();
    deps.writeJson(join(deps.projectDir(projectId), "project.json"), next);
    deps.audit(projectId, {
      actor: "user",
      action: "project/update",
      target: projectId,
      detail: { patch: Object.keys(patch) },
    });
    return next;
  }

  /**
   * 只更新 updatedAt，不写审计（记录追加时用）。
   * 走 updateJson 的进程内锁：连续的 add 不会互相覆盖 project.json（AUD-CASEFILE-07）。
   * @param {string} projectId
   * @returns {Promise<Record<string, any> | null>}
   */
  function touch(projectId) {
    const file = join(deps.projectDir(projectId), "project.json");
    return deps.updateJson(file, (project) => ({ ...project, updatedAt: nowIso() }));
  }

  /**
   * 由标题推导一个未被占用的 id（`foo`、`foo-2`…）。
   * @param {string} title
   * @returns {string}
   */
  function uniqueProjectId(title) {
    const base = slugify(title);
    let candidate = base;
    let n = 2;
    while (
      assertPrivateReadableSync(
        deps.dataRoot,
        join(deps.dataRoot, "projects", candidate, "project.json"),
      )
    ) {
      candidate = `${base.slice(0, 56)}-${n}`;
      n += 1;
    }
    return candidate;
  }

  /**
   * 项目列表（跳过坏项目并告警）。
   * @returns {Record<string, any>[]}
   */
  function listProjects() {
    const projects = [];
    for (const id of listProjectIds()) {
      try {
        const project = getProject(id);
        if (project) projects.push(project);
      } catch (error) {
        deps.logger.warn(`casefile: 项目 ${id} 读取失败已跳过：${String(error)}`);
      }
    }
    return projects.sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
  }

  return {
    listProjectIds,
    markLastOpened,
    lastOpenedProjectId,
    createProject,
    getProject,
    archiveProject,
    updateProject,
    touch,
    uniqueProjectId,
    listProjects,
  };
}
