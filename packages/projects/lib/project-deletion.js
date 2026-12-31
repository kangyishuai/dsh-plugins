// @ts-check
// **删除项目**：预览影响面 + 事务化的删除（进回收站，可还原）。
//
// 为什么整块抽出：这是全插件**最危险**的操作，正确性全靠「顺序」——
//   ① 先做所有可能失败的校验（预览、在跑的线程）→ ② 动宿主定时（删不掉就拒绝删除）→
//   ③ 写 manifest（moved:false）→ ④ 搬内容 → ⑤ 改 manifest → ⑥ 删记录；
//   任一步失败都要回滚已搬的内容。顺序与回滚分散在 5000 行 service 里时，
//   任何一处改动都可能悄悄破坏「数据不丢」这条底线。
//
// 依赖面全部是端口：取 store、数据根、线程实时状态/忙判定、宿主定时的项目级对账、解绑上下文。
// 所有路径都走 private-storage.js 守卫：preview 不跟随 content/workspace 符号链接，
// dirSize 跳过符号链接（不统计外部 inode），trash 创建/manifest/搬移/回滚都只在私有根内
// 且拒绝符号链接；正常删除仍是「先进回收站、可恢复」。

import { lstatSync, readdirSync } from "node:fs";
import { projectWorkspaceDir } from "./paths.js";
import {
  ensurePrivateDirSync,
  lstatPrivateEntrySync,
  movePrivateEntrySync,
  ProjectsStorageError,
  removePrivateEntrySync,
  writePrivateFileSync,
} from "./private-storage.js";
import { collectHostSchedules } from "./schedules.js";
import { impactOf, trashDirFor } from "./trash.js";

/**
 * 递归统计目录体积（只用于影响面展示，不追求精确到字节）。
 * 不跟随符号链接：目录本身/任何子项是符号链接都跳过，绝不统计外部 inode。
 * @param {string} dir
 * @returns {number}
 */
function dirSize(dir) {
  let rootInfo;
  try {
    rootInfo = lstatSync(dir);
  } catch {
    return 0;
  }
  if (rootInfo.isSymbolicLink() || !rootInfo.isDirectory()) return 0;
  let total = 0;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = `${dir}/${entry.name}`;
    try {
      const child = lstatSync(path);
      if (child.isSymbolicLink()) continue;
      if (child.isDirectory()) total += dirSize(path);
      else if (child.isFile()) total += child.size;
    } catch {
      /* 读不到就跳过，不因为统计失败阻断删除 */
    }
  }
  return total;
}

/**
 * 删除/预览的目标必须是真实非 symlink 目录（缺失返回 null，符号链接/非目录 fail-closed）。
 * @param {string} root
 * @param {string} target
 * @param {string} label
 * @returns {import("node:fs").Stats | null}
 */
function privateDirectoryOrNull(root, target, label) {
  const info = lstatPrivateEntrySync(root, target);
  if (info === null) return null;
  if (info.isSymbolicLink()) {
    throw new ProjectsStorageError(
      "projects-storage-symlink",
      `refusing symlinked private storage directory: ${target}`,
    );
  }
  if (!info.isDirectory()) {
    throw new ProjectsStorageError(
      "projects-storage-not-directory",
      `private storage ${label} is not a directory: ${target}`,
    );
  }
  return info;
}

/**
 * @param {{
 *   getStore: () => any,
 *   dataRoot: string | (() => string),
 *   liveSessionFacts: (force: boolean, sessionIds: string[]) => Promise<any>,
 *   isThreadBusy: (thread: any, states: Map<string, any>, sessionId: string) => boolean,
 *   reconcileSchedules: (projectId: string, action: any) => Promise<any>,
 *   detachSession: (sessionId: string) => boolean,
 * }} input
 */
export function createProjectDeletion(input) {
  const { getStore, liveSessionFacts, isThreadBusy, reconcileSchedules, detachSession } = input;
  // dataRoot 必须**惰性**读：service 构造 createProjectDeletion 时 this.dataRoot 还是 ""，
  // 到 init() 才赋真值；按值捕获会让每一次删除都抛 `trashDirFor requires dataRoot`。
  const rootOf = () => {
    const value = typeof input.dataRoot === "function" ? input.dataRoot() : input.dataRoot;
    return String(value ?? "");
  };

  /**
   * dry-run：删除这个项目会影响什么（数量/体积/是否在跑/能否恢复）。
   * contentDir/workspaceDir 是符号链接时 fail-closed（不跟随、不计外部体积）。
   * @param {unknown} id
   */
  async function previewDeleteProject(id) {
    const store = getStore();
    const project = store.getProject(id);
    if (!project) throw new Error(`projects: unknown project ${id}`);
    const threads = store.listThreads(id);
    const contentDir = `${rootOf()}/${id}`;
    let contentBytes = 0;
    let hasContentDir = false;
    const contentInfo = privateDirectoryOrNull(rootOf(), contentDir, "content");
    if (contentInfo !== null) {
      hasContentDir = true;
      contentBytes = dirSize(contentDir);
    }
    // 无目录项目的会话 cwd 在 dataRoot/workspaces/<id>：也是插件资产，随删除一起进回收站
    // AUD-PROJ-01：路径只有一个出口（`projectWorkspaceDir`），删/恢复/新建不会各写一份。
    const workspaceDir = projectWorkspaceDir(rootOf(), id);
    const workspaceInfo = privateDirectoryOrNull(rootOf(), workspaceDir, "workspace");
    const hasWorkspaceDir = workspaceInfo?.isDirectory() === true;
    // worktree 不会随删除消失：把它们列进影响面，别让用户以为点了删除就清空了磁盘
    const worktrees = threads
      .filter((/** @type {any} */ thread) => String(thread?.worktree ?? "") !== "")
      .map((/** @type {any} */ thread) => ({
        sessionId: String(thread.sessionId ?? ""),
        branch: String(thread.branch ?? ""),
        worktree: String(thread.worktree),
      }));
    // 与 deleteProject 同源的 live busy：预览说「0 个在跑」、点删除却被拒，是复审实测的 P2。
    const live = await liveSessionFacts(
      false,
      threads.map((/** @type {any} */ thread) => String(thread.sessionId ?? "")).filter(Boolean),
    );
    const liveBusy = threads.filter((/** @type {any} */ thread) =>
      isThreadBusy(thread, live.states, String(thread?.sessionId ?? "")),
    ).length;
    // 复审 F2：影响面要写出「会删几条宿主定时任务」（删除它们不可从回收站恢复）。
    // 计数只读项目记录（`collectHostSchedules` 是纯函数），不碰宿主、不产生副作用。
    const hostSchedules = collectHostSchedules(project);
    const impact = impactOf({
      threads,
      contentBytes,
      hasContentDir,
      name: project.name,
      worktrees,
      hostScheduleCount: hostSchedules.length,
    });
    impact.liveThreadCount = liveBusy;
    if (liveBusy > 0) {
      impact.summary += ` · ${liveBusy} 个在跑/等你（删除会被拒绝）`;
    }
    if (hasWorkspaceDir) {
      impact.summary += " · 插件工作区（无目录线程的 cwd）会一起移入回收站";
    }
    return {
      projectId: id,
      name: project.name,
      impact,
      worktrees,
      threads: threads.map((/** @type {any} */ thread) => ({
        sessionId: thread.sessionId,
        state: thread.state,
      })),
      contentDir,
      workspaceDir,
      hasWorkspaceDir,
      hostSchedules: hostSchedules.map((entry) => ({
        scheduleId: entry.scheduleId,
        kind: entry.kind,
        id: entry.id,
      })),
    };
  }

  /**
   * 删除项目：记录与内容文件移入回收站（会话日志不动），写审计。
   * 调用方应先跑 previewDeleteProject 把影响面展示给用户。
   * @param {any} id
   */
  async function deleteProject(id) {
    const store = getStore();
    // 顺序（复审 F2）：**先做所有可能失败的校验**（preview/busy），再动宿主定时。
    // 以前先删宿主条目：删除被 busy/preview 拒绝时项目还在，但 routines/提醒的宿主条目
    // 已经被静默删掉且没有任何地方可恢复。
    const preview = await previewDeleteProject(id);
    // 在跑的线程：删掉记录后 agent 的结果无法回写，用户会以为任务还在跑（审查实测）
    const previewThreads = store.listThreads(id);
    const live = await liveSessionFacts(
      false,
      previewThreads
        .map((/** @type {any} */ thread) => String(thread.sessionId ?? ""))
        .filter(Boolean),
    );
    const busy = previewThreads.filter((/** @type {any} */ thread) =>
      isThreadBusy(thread, live.states, String(thread?.sessionId ?? "")),
    );
    if (busy.length > 0) {
      throw new Error(
        `projects: project has ${busy.length} running/waiting thread(s); stop them before deleting`,
      );
    }
    // 校验都过了才开始动宿主定时：删不掉就**拒绝删除**——记录没了以后就没有入口再去停
    // 那批还在到点投递（= 花 token）的条目。宿主根本没有 schedule 服务时不存在投递机制，
    // 按「无可停」处理并写审计，不让项目卡成不可删（复审 F6a/F7）。
    const schedules = await reconcileSchedules(id, "delete");
    if (schedules.failures.length > 0) {
      throw new Error(
        `projects: ${schedules.failures.length} host scheduled task(s) could not be removed (open the host's Automation tasks page to stop them), then retry deleting this project`,
      );
    }
    if ((schedules.unavailable ?? 0) > 0) {
      store.appendAudit({
        action: "project/schedules-unavailable",
        projectId: id,
        entries: Number(schedules.unavailable),
      });
      store.save();
    }
    const trashDir = trashDirFor({ dataRoot: rootOf(), projectId: id });
    const projectRecord = store.getProject(id);
    const threadRecords = store.listThreads(id);
    // 守卫创建回收站条目（trash/ 与条目目录都收紧为 0700，不跟随符号链接）。
    ensurePrivateDirSync(rootOf(), trashDir);
    // 事务顺序（审查指出：以前先 removeProject 再搬内容，搬失败就"记录没了、内容还在"）：
    // ① 先写 manifest（moved:false，崩溃也能从回收站看懂）→ ② 搬内容 → ③ 改 manifest → ④ 删记录。
    const manifest = (/** @type {boolean} */ moved) =>
      `${JSON.stringify(
        {
          format: 1,
          deletedAt: new Date().toISOString(),
          project: projectRecord,
          threads: threadRecords,
          worktrees: preview.worktrees,
          contentDir: preview.contentDir,
          workspaceDir: preview.workspaceDir ?? null,
          // AUD-PROJ-10：removeProject 会把 token 用量桶一起清掉；写进 manifest 才能在
          // restore 时放回去（桶里是「已删项目的花费」，删了就不该假装从没花过）。
          usage: store.state?.usage?.[id] ?? null,
          moved,
          summary: preview.impact.summary,
        },
        null,
        2,
      )}\n`;
    const manifestFile = `${trashDir}/manifest.json`;
    writePrivateFileSync(rootOf(), manifestFile, manifest(false));
    const hasContent = preview.impact.hasContentDir === true;
    const hasWorkspace = preview.hasWorkspaceDir === true;
    /** @type {Array<{ from: string, to: string }>} */
    const movedMoves = [];
    const rollbackMoves = () => {
      // 只把**本次已搬进回收站**的目录搬回原位，再删回收站里的 manifest/空目录。
      // 以前 catch 里直接 rmSync(trashDir)，会把已经搬成功的 content 一起删掉（复审 P1）。
      for (const move of movedMoves.reverse()) {
        try {
          if (lstatPrivateEntrySync(rootOf(), move.to) !== null) {
            movePrivateEntrySync(rootOf(), move.to, move.from);
          }
        } catch {
          /* 单项回滚失败时保留在回收站，至少没删 */
        }
      }
      try {
        removePrivateEntrySync(rootOf(), trashDir);
      } catch {
        /* ignore */
      }
    };
    const moveInto = (
      /** @type {string} */ from,
      /** @type {string} */ to,
      /** @type {string} */ label,
    ) => {
      try {
        // 搬移前复核：源必须是真实非 symlink 目录（符号链接 fail-closed，不搬入回收站）。
        if (privateDirectoryOrNull(rootOf(), from, label) === null) return false;
        movePrivateEntrySync(rootOf(), from, to);
        movedMoves.push({ from, to });
        return true;
      } catch (error) {
        rollbackMoves();
        throw new Error(
          `projects: ${label} move failed (${String(/** @type {any} */ (error)?.message ?? error)})`,
        );
      }
    };
    const movedContent = hasContent
      ? moveInto(preview.contentDir, `${trashDir}/content`, "content")
      : false;
    const movedWorkspace = hasWorkspace
      ? moveInto(preview.workspaceDir, `${trashDir}/workspace`, "workspace")
      : false;
    writePrivateFileSync(rootOf(), manifestFile, manifest(true));
    /** @type {any} */
    let removed;
    try {
      removed = store.removeProject(id);
    } catch (error) {
      // 删记录失败：把内容搬回去、删掉回收站残留，保持"项目还在、内容也在"
      try {
        if (movedContent && lstatPrivateEntrySync(rootOf(), `${trashDir}/content`) !== null) {
          movePrivateEntrySync(rootOf(), `${trashDir}/content`, preview.contentDir);
        }
        if (movedWorkspace && lstatPrivateEntrySync(rootOf(), `${trashDir}/workspace`) !== null) {
          movePrivateEntrySync(rootOf(), `${trashDir}/workspace`, preview.workspaceDir);
        }
        removePrivateEntrySync(rootOf(), trashDir);
      } catch {
        /* 回滚失败时保留回收站目录，至少内容没丢 */
      }
      throw error;
    }
    for (const thread of removed.threads) detachSession(thread.sessionId);
    store.appendAudit({
      action: "project/deleted",
      projectId: id,
      reason: "trash",
      trashDir,
      schedulesRemoved: schedules.handled.length,
    });
    store.save();
    return { deleted: true, trashDir, summary: preview.impact.summary, schedules };
  }

  return { previewDeleteProject, deleteProject };
}
