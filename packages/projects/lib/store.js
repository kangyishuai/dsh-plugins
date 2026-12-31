// @ts-check
// 项目仓储：元数据的唯一真源。
// 为什么不用 ctx.storage.domain：M1 阶段元数据需要「人可读 + 可测试 + 可导出」，
// 先用带原子写的 JSON 仓储，把 schema 版本与迁移握在自己手里；M2 再评估迁到 storageDomain
// （届时用同一套 spec 形状，迁移点集中在 load/save 两处）。

import { join } from "node:path";
import {
  appendApproval as appendApprovalIn,
  claimApproval as claimApprovalIn,
  listApprovals as listApprovalsIn,
  markApprovalExecuted as markApprovalExecutedIn,
  releaseApproval as releaseApprovalIn,
  releaseStaleApprovals as releaseStaleApprovalsIn,
  resolveApproval as resolveApprovalIn,
} from "./approvals.js";
import { DEFAULT_BUDGET } from "./budget.js";
import { mergeArtifactRefs, normalizeArtifactRef } from "./library.js";
import { DEFAULT_NOTIFY_PREFS } from "./notify.js";
import { REPLAY_EVENT_CAP } from "./overview.js";
import {
  ensurePrivateDirSync,
  movePrivateEntrySync,
  readPrivateFileSync,
  removePrivateRootSync,
  writePrivateFileAtomicSync,
} from "./private-storage.js";
import {
  APPROVAL_CLAIM_TTL_MS,
  assertSafeDirs,
  DEFAULT_DANGER,
  defaultPolicy,
  emptyState,
  FORMAT_VERSION,
  filterDirs,
  iso,
  isSafeRecordKey,
  isThreadState,
  localDateKey,
  MAX_APPROVALS,
  MAX_DIRS,
  MAX_GOAL_CHARS,
  MAX_PROJECT_NAME,
  MAX_REPOS,
  MAX_THREAD_TITLE_CHARS,
  newProjectId,
  normalize,
  normalizeAutoResolveDays,
  normalizeDirs,
  normalizeIcon,
  normalizeNotifyPrefs,
  normalizePolicy,
  normalizeRepos,
  normalizeThreadDefaults,
  normalizeVisibleViews,
  PANEL_VIEWS,
  utcDateKey,
} from "./projects-model.js";
import { DEFAULT_REMINDER_MODE, normalizeReminder } from "./reminders.js";
import { MAX_ROUTINES, normalizeRoutine } from "./routines.js";
import { MAX_VIEWS, nextViewId, normalizeView, normalizeViews } from "./views.js";

// 对外导出面保持不变：调用方继续从 store.js 取这些符号（定义已搬到 projects-model.js）。
export {
  APPROVAL_CLAIM_TTL_MS,
  assertSafeDirs,
  DEFAULT_DANGER,
  defaultPolicy,
  FORMAT_VERSION,
  filterDirs,
  isSafeRecordKey,
  localDateKey,
  MAX_APPROVALS,
  MAX_DIRS,
  MAX_GOAL_CHARS,
  MAX_PROJECT_NAME,
  MAX_REPOS,
  newProjectId,
  normalize,
  normalizeDirs,
  normalizeIcon,
  normalizePolicy,
  normalizeRepos,
  normalizeThreadDefaults,
  normalizeVisibleViews,
  PANEL_VIEWS,
  utcDateKey,
};

/** 当前元数据格式版本。任何不兼容变更都要 +1 并在 migrate() 里补一步。 */
/** 项目名上限（RPC 输入不能无上限；200k 字符的名字以前也能落盘）。 */
export class ProjectStore {
  /** @type {any} */
  state;

  /**
   * @param {{root: string, now?: () => number}} options
   */
  constructor(options) {
    if (!options || typeof options.root !== "string" || options.root === "") {
      throw new Error("projects: store requires an injectable data root");
    }
    this.root = options.root;
    this.file = join(options.root, "projects.json");
    this.now = options.now ?? (() => Date.now());
    /** 待写盘定时器（saveSoon 合并用）；null 表示没有排队中的写。 @type {any} */
    this.saveTimer = null;
    /** 最近一次合并写盘失败的消息（供 describe/日志暴露，不再静默）。 */
    this.lastSaveError = "";
    /** 可选回调：写盘失败时通知宿主（service 接到 logger.warn）。 @type {any} */
    this.onSaveError = null;
    /** @type {any} */
    this.state = emptyState(this.root);
  }

  load() {
    // 守卫读：缺失 → 空状态并确保私有根 0700；符号链接/越界/非普通文件 fail-closed，
    // 绝不读取链接目标（readPrivateFileSync 用 O_NOFOLLOW + fd fstat 复核）。
    const text = readPrivateFileSync(this.root, this.file);
    if (text === null) {
      ensurePrivateDirSync(this.root, this.root);
      this.state = emptyState(this.root);
      return this;
    }
    /** @type {any} */
    let raw;
    try {
      raw = JSON.parse(text);
    } catch (_error) {
      // 不认识的/损坏的文件不删：改名隔离后从空状态起步（硬性约定 1：保留而非 rm -rf）
      const quarantine = `${this.file}.corrupt-${this.now()}`;
      try {
        // 隔离搬移走守卫：符号链接/越界 fail-closed，不跟随也不搬出私有根。
        movePrivateEntrySync(this.root, this.file, quarantine);
      } catch {
        /* 隔离失败就保留原文件 */
      }
      throw new Error(`projects: metadata is not valid JSON, quarantined to ${quarantine}`);
    }
    this.state = normalize(raw, this.root);
    return this;
  }

  save() {
    if (this.saveTimer !== null) {
      clearTimeout(this.saveTimer);
      this.saveTimer = null;
    }
    // 紧凑 JSON：pretty 版本实测大 57%（2.36MB 时单次写 6ms），落盘体积/耗时都是纯浪费。
    // 写前经守卫收紧父目录并拒绝符号链接/非普通/硬链接；原子写原语见 ./fs-atomic.js
    //（唯一临时名 + rename + 失败清理；mode:0600 由守卫封装传入）。
    writePrivateFileAtomicSync(this.root, this.file, `${JSON.stringify(this.state)}\n`);
    this.lastSaveError = "";
    return this;
  }

  /**
   * 合并短时间内的多次写盘（事件流里每条 tool/call 都 save 一次，实测 6ms/次）。
   * 崩溃窗口 = delayMs；`dispose`/显式 `save` 会立即落盘。
   * @param {number} [delayMs]
   * @returns {this}
   */
  saveSoon(delayMs = 250) {
    if (this.saveTimer !== null) return this;
    this.saveTimer = setTimeout(
      () => {
        this.saveTimer = null;
        try {
          this.save();
        } catch (error) {
          // 磁盘满/权限变化时以前完全静默：事件在内存里更新、重启全丢，调用方毫不知情
          this.lastSaveError = String(/** @type {any} */ (error)?.message ?? error).slice(0, 200);
          try {
            this.onSaveError?.(error);
          } catch {
            /* ignore */
          }
        }
      },
      Math.max(0, Number(delayMs) || 0),
    );
    this.saveTimer.unref?.();
    return this;
  }

  /** 立即落盘并清掉待写定时器（dispose 用）。 */
  flush() {
    if (this.saveTimer !== null) {
      clearTimeout(this.saveTimer);
      this.saveTimer = null;
    }
    return this.save();
  }

  /** @param {string} name @param {{goal?: string, icon?: string, dirs?: string[], repos?: string[], autoResolveDays?: number|null, template?: boolean}} [input] */
  createProject(name, input = {}) {
    const trimmed = String(name ?? "").trim();
    if (trimmed === "") throw new Error("projects: project name is required");
    if (trimmed.length > MAX_PROJECT_NAME) {
      throw new Error(`projects: project name exceeds ${MAX_PROJECT_NAME} characters`);
    }
    const goal = typeof input.goal === "string" ? input.goal : "";
    if (goal.length > MAX_GOAL_CHARS) {
      throw new Error(`projects: goal exceeds ${MAX_GOAL_CHARS} characters (got ${goal.length})`);
    }
    const id = newProjectId(this.now());
    const stamp = iso(this.now());
    // P2 复审：与 updateProject 同口径——超上限就明确拒绝，不再静默截断（静默丢用户数据）
    const dirs = filterDirs(input.dirs);
    assertSafeDirs(dirs);
    if (dirs.length > MAX_DIRS) {
      throw new Error(`projects: at most ${MAX_DIRS} project dirs (got ${dirs.length})`);
    }
    this.state.projects[id] = {
      id,
      name: trimmed,
      goal,
      icon: normalizeIcon(input.icon),
      state: "active",
      archivedAt: null,
      dirs,
      repos: normalizeRepos(input.repos),
      autoResolveDays: normalizeAutoResolveDays(input.autoResolveDays),
      coordinatorSessionId: null,
      pinned: false,
      policy: defaultPolicy(),
      // F22：默认预算（日线程 20 / 并发 2 / 步数 60 / token 不限），不再是"全 null = 闸门不生效"
      budget: { ...DEFAULT_BUDGET },
      notifyPrefs: { ...DEFAULT_NOTIFY_PREFS },
      threadDefaults: { provider: "", model: "", reasoningEffort: "" },
      coordinatorDefaults: { provider: "", model: "", reasoningEffort: "" },
      preset: null,
      reminderDefault: DEFAULT_REMINDER_MODE,
      // F33：项目产出的产物引用（我们自存的 projectId↔artifactId 映射；artifacts meta 不保证有）
      artifactRefs: [],
      views: [],
      visibleViews: [...PANEL_VIEWS],
      routines: [],
      reminders: [],
      createdAt: stamp,
      updatedAt: stamp,
    };
    return { ...this.state.projects[id] };
  }

  /** @param {string} id */
  getProject(id) {
    const found = this.state.projects[id];
    return found ? { ...found } : undefined;
  }

  listProjects() {
    return Object.values(this.state.projects).map((/** @type {any} */ p) => ({ ...p }));
  }

  /**
   * 保存一个自定义视图（最多 MAX_VIEWS 个，超出报错而不是静默丢弃）。
   * @param {string} projectId
   * @param {{ name: unknown, filter?: unknown, query?: unknown }} input
   * @param {number} [now]
   */
  addView(projectId, input, now) {
    const current = this.state.projects[projectId];
    if (!current) throw new Error(`projects: unknown project ${projectId}`);
    const views = normalizeViews(current.views);
    if (views.length >= MAX_VIEWS) throw new Error(`projects: too many views (max ${MAX_VIEWS})`);
    const source = /** @type {{ name?: unknown, filter?: unknown, query?: unknown }} */ (
      input && typeof input === "object" ? input : {}
    );
    // 与既有 views 比对后再写入：极低概率的随机重复（或旧数据遗留重复）会重新取 id，
    // 绝不让重复 id 在 normalizeViews 去重时把上限检查架空（静默丢视图）。
    /** @type {{ id: string, name: string, filter: string, query: string } | null} */
    let view = null;
    for (let attempt = 0; attempt < 4 && view === null; attempt += 1) {
      const candidate = normalizeView({
        id: nextViewId(now ? () => now : undefined),
        name: source.name,
        filter: source.filter,
        query: source.query,
      });
      if (!candidate) throw new Error("projects: view name is required");
      if (!views.some((item) => item.id === candidate.id)) view = candidate;
    }
    if (view === null) throw new Error("projects: could not allocate a unique view id");
    views.push(view);
    this.state.projects[projectId] = { ...current, views, updatedAt: iso(this.now()) };
    return view;
  }

  /**
   * 写右栏可见视图（只影响 library/routines；threads 常驻）。
   * @param {string} projectId @param {unknown} views
   * @returns {{ visibleViews: string[] }}
   */
  setVisibleViews(projectId, views) {
    const current = this.state.projects[projectId];
    if (!current) throw new Error(`projects: unknown project ${projectId}`);
    const visibleViews = normalizeVisibleViews(views);
    current.visibleViews = visibleViews;
    current.updatedAt = iso(this.now());
    return { visibleViews };
  }

  /**
   * 删除一个视图（不存在就报错，便于 UI 如实回执）。
   * @param {string} projectId
   * @param {string} viewId
   * @returns {Array<{ id: string, name: string, filter: string, query: string }>}
   */
  deleteView(projectId, viewId) {
    const current = this.state.projects[projectId];
    if (!current) throw new Error(`projects: unknown project ${projectId}`);
    const views = normalizeViews(current.views);
    const next = views.filter((view) => view.id !== String(viewId));
    if (next.length === views.length) throw new Error(`projects: unknown view ${viewId}`);
    this.state.projects[projectId] = { ...current, views: next, updatedAt: iso(this.now()) };
    return next;
  }

  /**
   * 更新项目字段（字段白名单见方法体）。
   * @param {string} id
   * @param {any} patch
   */
  updateProject(id, patch) {
    const current = this.state.projects[id];
    if (!current) throw new Error(`projects: unknown project ${id}`);
    const next = { ...current };
    if (typeof patch.name === "string" && patch.name.trim() !== "") {
      if (patch.name.trim().length > MAX_PROJECT_NAME) {
        throw new Error(`projects: project name exceeds ${MAX_PROJECT_NAME} characters`);
      }
      next.name = patch.name.trim();
    }
    if (typeof patch.goal === "string") {
      if (patch.goal.length > MAX_GOAL_CHARS) {
        throw new Error(
          `projects: goal exceeds ${MAX_GOAL_CHARS} characters (got ${patch.goal.length})`,
        );
      }
      next.goal = patch.goal;
    }
    if (typeof patch.icon === "string") next.icon = normalizeIcon(patch.icon);
    if (typeof patch.pinned === "boolean") next.pinned = patch.pinned;
    if (patch.autoResolveDays === null || typeof patch.autoResolveDays === "number") {
      next.autoResolveDays = normalizeAutoResolveDays(patch.autoResolveDays);
    }
    if (["active", "paused", "archived"].includes(String(patch.state))) {
      next.state = patch.state;
      // 归档时间（F1）由状态迁移自动维护：进归档记时间，离开归档清掉。
      if (next.state === "archived") {
        next.archivedAt =
          typeof current.archivedAt === "string" ? current.archivedAt : iso(this.now());
      } else {
        next.archivedAt = null;
      }
    }
    if (Array.isArray(patch.visibleViews)) {
      next.visibleViews = normalizeVisibleViews(patch.visibleViews);
    }
    // 远程调用走逗号串（数组参数过 Typert 网关不可靠）
    if (typeof patch.visibleViewsText === "string") {
      next.visibleViews = normalizeVisibleViews(
        patch.visibleViewsText
          .split(",")
          .map((/** @type {string} */ item) => item.trim())
          .filter(Boolean),
      );
    }
    if (Array.isArray(patch.dirs)) {
      const requested = patch.dirs.filter(
        (/** @type {unknown} */ d) => typeof d === "string" && d.trim() !== "",
      );
      if (requested.length > MAX_DIRS) {
        throw new Error(`projects: at most ${MAX_DIRS} project dirs (got ${requested.length})`);
      }
      assertSafeDirs(requested);
      next.dirs = normalizeDirs(patch.dirs);
    }
    if (Array.isArray(patch.repos)) {
      const requested = patch.repos.filter(
        (/** @type {unknown} */ r) => typeof r === "string" && r.trim() !== "",
      );
      if (requested.length > MAX_REPOS) {
        throw new Error(`projects: at most ${MAX_REPOS} repos (got ${requested.length})`);
      }
      next.repos = normalizeRepos(patch.repos);
    }
    if (patch.coordinatorSessionId === null || typeof patch.coordinatorSessionId === "string") {
      next.coordinatorSessionId = patch.coordinatorSessionId;
    }
    if (patch.policy && typeof patch.policy === "object") {
      next.policy = normalizePolicy(patch.policy, current.policy);
    }
    if (typeof patch.persona === "string") {
      next.policy = normalizePolicy(
        { ...(next.policy ?? current.policy), persona: patch.persona },
        current.policy,
      );
    }
    if (patch.budget && typeof patch.budget === "object") {
      next.budget = { ...(current.budget ?? {}), ...patch.budget };
    }
    next.updatedAt = iso(this.now());
    this.state.projects[id] = next;
    return { ...next };
  }

  /**
   * 收藏 / 取消收藏：只改 pinned 一个字段。
   * 为什么不复用 updateProject：收藏是「个人视图状态」，不该顺手改别的字段；
   * 单独一个方法让调用点无法误传 policy/dirs。
   * @param {string} id @param {boolean} pinned
   */
  setPinned(id, pinned) {
    const current = this.state.projects[id];
    if (!current) throw new Error(`projects: unknown project ${id}`);
    current.pinned = pinned === true;
    // 刻意**不**动 updatedAt：列表按「上次活跃」排序时，收藏不该让一个项目假装刚被用过。
    // 排序里「收藏永远最前」是独立规则（sortProjects），不依赖 updatedAt。
    return { ...current };
  }

  /**
   * 归档是唯一"默认开启"的自动化动作；它可逆，且不删数据。
   * @param {string} id
   */
  archiveProject(id) {
    return this.updateProject(id, { state: "archived" });
  }

  /**
   * 把线程的初始任务写回记录（行标题用它：宿主投影标题可能只是首个工具名）。
   * @param {string} sessionId
   * @param {string} task
   * @returns {any|null}
   */
  setThreadTask(sessionId, task) {
    const thread = this.state.threads[sessionId];
    if (!thread) return null;
    thread.task = String(task ?? "")
      .replace(/\s+/gu, " ")
      .trim()
      .slice(0, 200);
    return { ...thread };
  }

  /**
   * 把会话挂进项目。F15：**线程不可跨项目移动**（Claude Projects 里 thread 属于一个项目，
   * 移来移去会让审计/记忆/PR 归属全部失真）。规则：
   *  - 空槽（没有归属记录）→ 允许挂；
   *  - 已在本项目 → 幂等（保留既有字段）；
   *  - 已在**另一个**项目 → 拒绝，并说清它在哪（要换项目必须先 detach）。
   * 返回 `moved: false` 让调用方知道这不是一次"搬家"。
   * @param {string} sessionId @param {string} projectId
   */
  attachThread(sessionId, projectId) {
    if (!this.state.projects[projectId]) throw new Error(`projects: unknown project ${projectId}`);
    const current = this.state.threads[sessionId];
    if (current && typeof current.projectId === "string" && current.projectId !== projectId) {
      const error = new Error(
        `projects: thread ${sessionId} already belongs to project ${current.projectId}; detach it first`,
      );
      // @ts-expect-error 附加字段：调用方/审计要能拿到"原来在哪"
      error.code = "thread-in-other-project";
      // @ts-expect-error 同上
      error.currentProjectId = current.projectId;
      throw error;
    }
    // 先展开旧记录再覆盖已知字段：以前按白名单重建，会静默丢掉 prNumber/mergedAt/
    // autoRetryCount/title 等字段（重复 attach 时 PR 卡和重试计数会凭空消失）。
    this.state.threads[sessionId] = {
      ...(current && typeof current === "object" ? current : {}),
      projectId,
      state: current?.state ?? "idle",
      resolvedAt: current?.resolvedAt ?? null,
      unread: current?.unread === true,
      todos: current?.todos ?? null,
      subtitle: current?.subtitle ?? "",
      lastActivityAt: current?.lastActivityAt ?? null,
      dir: current?.dir ?? null,
      branch: current?.branch ?? null,
      worktree: current?.worktree ?? null,
      ciState: current?.ciState ?? null,
      headRefOid: current?.headRefOid ?? null,
      seq: current?.seq ?? 0,
      createdAt: current?.createdAt ?? iso(this.now()),
      lastWakeTurn: current?.lastWakeTurn ?? 0,
      autoFixRound: current?.autoFixRound ?? 0,
      autoFixSignature: current?.autoFixSignature ?? "",
      autoFixChanged: current?.autoFixChanged ?? [],
      events: Array.isArray(current?.events) ? current.events : [],
    };
    return { ...this.state.threads[sessionId] };
  }

  /**
   * 删除一个项目记录，并摘掉它的线程归属（**不动会话日志**）。
   * 返回被删内容，供调用方写进回收站清单（AUD-PROJ-10 起带上被清掉的用量桶）。
   * @param {string} id
   * @returns {{ project: any, threads: any[], usage: any }}
   */
  removeProject(id) {
    const project = this.state.projects[id];
    if (!project) throw new Error(`projects: unknown project ${id}`);
    const threads = Object.entries(this.state.threads)
      .filter(([, thread]) => /** @type {any} */ (thread).projectId === id)
      .map(([sessionId, thread]) => ({ sessionId, .../** @type {any} */ (thread) }));
    delete this.state.projects[id];
    for (const thread of threads) delete this.state.threads[thread.sessionId];
    // AUD-PROJ-10：用量桶以前永久保留（真实数据里 100 个桶 vs 1 个现役项目）。
    // 项目删了就没有「本项目的花费」这个概念了——顺手删桶，别让已删项目的花费长期留在盘上。
    // 删除前把总量写进审计（可追溯，不在 projects.json 里继续占位）。
    const usage = this.state.usage?.[id];
    if (usage) {
      delete this.state.usage[id];
    }
    return { project: { ...project }, threads, usage: usage ?? null };
  }

  /**
   * 记录线程的 worktree 归属（建 worktree 成功后调用）。
   * @param {string} sessionId
   * @param {{ branch?: string|null, worktree?: string|null, baseSha?: string|null, lastPushedSha?: string|null, state?: string, prNumber?: number, mergedAt?: string|null, autoRetryCount?: number }} patch
   */
  setThreadWorktree(sessionId, patch) {
    const current = this.state.threads[sessionId];
    if (!current) throw new Error(`projects: unknown thread ${sessionId}`);
    if (typeof patch.branch === "string" || patch.branch === null) current.branch = patch.branch;
    if (typeof patch.lastPushedSha === "string" || patch.lastPushedSha === null) {
      current.lastPushedSha = patch.lastPushedSha;
    }
    if (typeof patch.worktree === "string" || patch.worktree === null)
      current.worktree = patch.worktree;
    if (typeof patch.baseSha === "string" || patch.baseSha === null)
      current.baseSha = patch.baseSha;
    if (typeof patch.state === "string") current.state = patch.state;
    // 线程 ↔ PR 关联：合并成功时据此标记，回收判据才敢放行 squash 合并的分支
    if (Number.isFinite(patch.prNumber)) current.prNumber = Number(patch.prNumber);
    if (typeof patch.mergedAt === "string" || patch.mergedAt === null)
      current.mergedAt = patch.mergedAt;
    // M6：失败自动重试已用次数（成功/非失败状态会归零）
    if (Number.isFinite(patch.autoRetryCount))
      current.autoRetryCount = Math.max(0, Number(patch.autoRetryCount));
    return { ...current };
  }

  /**
   * 写回 PR 的 CI 状态（F21 轮询结果）。只接受四态，其余保持不变。
   * @param {string} sessionId
   * @param {{ ciState?: string, headRefOid?: string, prNumber?: number }} patch
   */
  setThreadCi(sessionId, patch) {
    const current = this.state.threads[sessionId];
    if (!current) throw new Error(`projects: unknown thread ${sessionId}`);
    const allowed = ["passing", "failing", "pending", "none"];
    if (allowed.includes(String(patch?.ciState ?? ""))) current.ciState = String(patch.ciState);
    if (typeof patch?.headRefOid === "string") current.headRefOid = patch.headRefOid;
    if (Number.isFinite(patch?.prNumber)) current.prNumber = Number(patch.prNumber);
    return { ...current };
  }

  /**
   * 把回收站里的项目放回仓储（规格 §7.5 行 4a 的可恢复性）。
   * 同 id 已存在时拒绝，不覆盖当前项目。
   * @param {{ project: any, threads: any[], usage?: any }} input
   */
  restoreProject(input) {
    const project = input?.project;
    const threads = Array.isArray(input?.threads) ? input.threads : [];
    const id = String(project?.id ?? "");
    if (id === "") throw new Error("projects: restoreProject requires project.id");
    // AUD-PROJ-11：manifest 是**回收站里的文件**，可能被本地改坏/改过。
    // id 会被拼进 `join(dataRoot, id)` / `join(dataRoot, "workspaces", id)`：
    // 以前只判 `id !== ""`，改成 `../../x` 就能把内容 rename 到数据根之外。按 load 同口径拒。
    if (!isSafeRecordKey(id)) {
      throw new Error(`projects: restoreProject rejected unsafe project id ${id.slice(0, 60)}`);
    }
    if (this.state.projects[id]) throw new Error(`projects: project already exists ${id}`);
    // 恢复要**保留原状态**：归档的仍是归档、暂停的仍是暂停，别把用户显式设过的状态抹掉
    const state = ["active", "paused", "archived"].includes(String(project?.state))
      ? String(project.state)
      : "active";
    this.state.projects[id] = { ...project, state };
    for (const thread of threads) {
      const sessionId = String(thread?.sessionId ?? "");
      if (sessionId === "" || !isSafeRecordKey(sessionId)) continue;
      const { sessionId: _ignored, ...rest } = thread;
      this.state.threads[sessionId] = { ...rest, projectId: id };
    }
    // AUD-PROJ-10：删除时把用量桶一起清掉了，恢复时按 manifest 带回来的桶放回去
    // （没有就保持空——不伪造花费）。
    if (input?.usage && typeof input.usage === "object" && !this.state.usage?.[id]) {
      this.state.usage = this.state.usage ?? {};
      this.state.usage[id] = input.usage;
    }
    return { project: { ...this.state.projects[id] }, threadCount: threads.length };
  }

  /**
   * 记 token 用量。**按天分桶**（周预算要跨天求和，单日桶算不出来）。
   * 保留最近 21 天，避免无限增长；兼容旧的 `{date, tokens}` 形状。
   * @param {string} projectId @param {number} tokens @param {number} [now]
   */
  addTokenUsage(projectId, tokens, now = this.now()) {
    const amount = Number.isFinite(tokens) ? Math.max(0, Math.trunc(Number(tokens))) : 0;
    const date = localDateKey(now);
    this.state.usage = this.state.usage ?? {};
    const bucket = this.state.usage[projectId] ?? { days: {} };
    // 旧形状（单日桶）迁移成按天表
    if (!bucket.days) {
      bucket.days = {};
      if (typeof bucket.date === "string") bucket.days[bucket.date] = Number(bucket.tokens ?? 0);
      delete bucket.date;
      delete bucket.tokens;
    }
    bucket.days[date] = (Number(bucket.days[date]) || 0) + amount;
    const keys = Object.keys(bucket.days).sort();
    for (const stale of keys.slice(0, Math.max(0, keys.length - 21))) delete bucket.days[stale];
    this.state.usage[projectId] = bucket;
    return { date, tokens: bucket.days[date] };
  }

  /**
   * 指定日期（本地日）的用量。
   * @param {string} projectId @param {number} [now]
   * @returns {number}
   */
  tokenUsageToday(projectId, now = this.now()) {
    return this.tokenUsageOn(projectId, now);
  }

  /**
   * 某一天的用量。
   * @param {string} projectId @param {number} [now]
   * @returns {number}
   */
  tokenUsageOn(projectId, now = this.now()) {
    const date = localDateKey(now);
    const bucket = this.state.usage?.[projectId];
    if (!bucket) return 0;
    if (bucket.days) {
      if (Number.isFinite(Number(bucket.days[date]))) return Number(bucket.days[date]) || 0;
      // 旧数据：桶键是 UTC 日期（0.10.x 及以前）。同一个时刻算出的 UTC 日期也查一次，
      // 升级当天不把已有花费读丢（新写入一律用本地日期）。
      const legacy = utcDateKey(now);
      return Number(bucket.days[legacy]) || 0;
    }
    const legacyDate = utcDateKey(now);
    if (bucket.date === date || bucket.date === legacyDate) return Number(bucket.tokens) || 0;
    return 0; // 旧形状兜底
  }

  /**
   * 从某个时刻（含）起的累计用量（周预算用）。
   * @param {string} projectId @param {number} [fromMs]
   * @returns {number}
   */
  tokenUsageSince(projectId, fromMs = 0) {
    const bucket = this.state.usage?.[projectId];
    if (!bucket) return 0;
    // 与写入同口径：本地日期（AUD-PROJ-17）。周窗口由 budget.startOfWeek 给 **本地** 周一 00:00，
    // 以前这里再把它转成 UTC 日期串比较，UTC+8 下实际多算了约一天。
    const fromDate = localDateKey(fromMs);
    if (bucket.days) {
      return Object.entries(bucket.days)
        .filter(([date]) => date >= fromDate)
        .reduce((sum, [, value]) => sum + (Number(value) || 0), 0);
    }
    return Number(bucket.tokens) || 0; // 旧形状：只有一天的量
  }

  /**
   * 记录 auto-fix 进度（轮次 / 上次错误签名 / 上次改动文件）。
   * @param {string} sessionId
   * @param {{ round?: number, signature?: string, changedFiles?: string[] }} patch
   */
  setThreadAutoFix(sessionId, patch) {
    const current = this.state.threads[sessionId];
    if (!current) throw new Error(`projects: unknown thread ${sessionId}`);
    if (Number.isInteger(patch.round)) current.autoFixRound = patch.round;
    if (typeof patch.signature === "string") current.autoFixSignature = patch.signature;
    if (Array.isArray(patch.changedFiles)) current.autoFixChanged = patch.changedFiles;
    return { ...current };
  }

  /**
   * 记录线程已经唤醒到第几轮（避免同一轮重复唤醒协调器）。
   * @param {string} sessionId
   * @param {number} turn
   */
  setThreadWakeState(sessionId, turn) {
    const current = this.state.threads[sessionId];
    if (!current) throw new Error(`projects: unknown thread ${sessionId}`);
    current.lastWakeTurn = Number.isInteger(turn) ? turn : (current.lastWakeTurn ?? 0);
    return { ...current };
  }

  /**
   * 事件回写持久状态（F16 的 P0-1 修复）：只有真的变了才返回 changed=true，
   * 调用方据此决定要不要落盘（避免每个事件都写一次 projects.json）。
   * @param {string} sessionId
   * @param {string} state 六态之一
   * @returns {{ changed: boolean, state: string, record: any }}
   */
  setThreadState(sessionId, state) {
    const current = this.state.threads[sessionId];
    if (!current) throw new Error(`projects: unknown thread ${sessionId}`);
    const next = isThreadState(state) ? state : current.state;
    const changed = next !== current.state;
    if (changed) current.state = next;
    // resolvedAt 跟着 resolved 走（P2 复审：注释以前说这里维护，代码却没写）：
    // 进入 resolved 记时间；离开 resolved（重开/又跑起来/归档）就清掉，避免「已 resolve 时间」泄漏。
    if (next === "resolved") {
      if (typeof current.resolvedAt !== "string" || current.resolvedAt === "") {
        current.resolvedAt = iso(this.now());
      }
    } else if (current.resolvedAt != null) {
      current.resolvedAt = null;
    }
    return { changed, state: current.state, record: { ...current } };
  }

  /**
   * 手动 resolve / 重开（F29）。自动 resolve 留给 B6（autoResolveDays 只是占位）。
   * @param {string} sessionId @param {boolean} resolved
   * @returns {any} 回读的线程记录
   */
  setThreadResolved(sessionId, resolved) {
    const current = this.state.threads[sessionId];
    if (!current) throw new Error(`projects: unknown thread ${sessionId}`);
    current.state = resolved ? "resolved" : "idle";
    current.resolvedAt = resolved ? iso(this.now()) : null;
    return { ...current };
  }

  /**
   * F33：记录一条产物引用（projectId↔artifactId 的自存映射）。
   * 发布产物时在项目线程里调用；同 id 后写覆盖前写（版本上涨），最多 MAX_ARTIFACT_REFS 条。
   * @param {string} projectId @param {unknown} ref
   * @returns {{ refs: any[], ref: any } | null} null = 引用不合法（不写盘）
   */
  recordArtifact(projectId, ref) {
    const current = this.state.projects[projectId];
    if (!current) throw new Error(`projects: unknown project ${projectId}`);
    const normalized = normalizeArtifactRef(ref);
    if (normalized === null) return null;
    current.artifactRefs = mergeArtifactRefs(current.artifactRefs, normalized);
    current.updatedAt = iso(this.now());
    return {
      refs: current.artifactRefs.map((/** @type {any} */ item) => ({ ...item })),
      ref: normalized,
    };
  }

  /**
   * F33：读项目的产物引用（按最近更新排序）。
   * @param {string} projectId
   * @returns {any[]}
   */
  listArtifactRefs(projectId) {
    const current = this.state.projects[projectId];
    if (!current) return [];
    return (Array.isArray(current.artifactRefs) ? current.artifactRefs : []).map(
      (/** @type {any} */ item) => ({ ...item }),
    );
  }

  /**
   * 协调者默认模型 / effort（与线程默认分开存）。空串 = 继承宿主默认。
   * @param {string} projectId @param {unknown} patch
   * @returns {{ defaults: { provider: string, model: string, reasoningEffort: string } }}
   */
  setCoordinatorDefaults(projectId, patch) {
    const current = this.state.projects[projectId];
    if (!current) throw new Error(`projects: unknown project ${projectId}`);
    const merged = normalizeThreadDefaults({
      ...normalizeThreadDefaults(current.coordinatorDefaults),
      ...(patch && typeof patch === "object" ? patch : {}),
    });
    current.coordinatorDefaults = merged;
    current.updatedAt = iso(this.now());
    return { defaults: merged };
  }

  /**
   * 写项目级线程默认模型 / effort（空串 = 继承宿主默认）。
   * @param {string} projectId @param {unknown} patch
   * @returns {{ defaults: { provider: string, model: string, reasoningEffort: string } }}
   */
  setThreadDefaults(projectId, patch) {
    const current = this.state.projects[projectId];
    if (!current) throw new Error(`projects: unknown project ${projectId}`);
    const merged = normalizeThreadDefaults({
      ...normalizeThreadDefaults(current.threadDefaults),
      ...(patch && typeof patch === "object" ? patch : {}),
    });
    current.threadDefaults = merged;
    current.updatedAt = iso(this.now());
    return { defaults: merged };
  }

  /**
   * F23：人工线程标题（右键重命名）。空串表示清除，回到宿主投影的标题。
   * @param {string} sessionId @param {string} title
   * @returns {{ sessionId: string, title: string }}
   */
  setThreadTitle(sessionId, title) {
    const current = this.state.threads[sessionId];
    if (!current) throw new Error(`projects: unknown thread ${sessionId}`);
    const value = String(title ?? "")
      .replace(/\s+/gu, " ")
      .trim()
      .slice(0, MAX_THREAD_TITLE_CHARS);
    current.title = value;
    if (value !== "") current.unread = false;
    return { sessionId, title: value };
  }

  /**
   * F58：写项目的通知开关（部分补丁，未提供的键保持原值）。
   * @param {string} projectId @param {unknown} patch
   * @returns {{ project: any, prefs: Record<string, boolean> }}
   */
  setNotifyPrefs(projectId, patch) {
    const current = this.state.projects[projectId];
    if (!current) throw new Error(`projects: unknown project ${projectId}`);
    /** @type {Record<string, boolean>} */
    const clean = {};
    for (const key of Object.keys(DEFAULT_NOTIFY_PREFS)) {
      const value =
        patch && typeof patch === "object" ? /** @type {any} */ (patch)[key] : undefined;
      if (typeof value === "boolean") clean[key] = value;
    }
    const merged = normalizeNotifyPrefs({ ...normalizeNotifyPrefs(current.notifyPrefs), ...clean });
    current.notifyPrefs = merged;
    current.updatedAt = iso(this.now());
    return { project: { ...current }, prefs: merged };
  }

  /**
   * F52：写项目的线程权限档位名（空串/null = 继承宿主默认）。
   * 只做形状收敛；名字是否在本部署的 `catalog()` 里由 service 校验（名字不能写死）。
   * @param {string} projectId @param {unknown} preset
   * @returns {{ project: any, preset: string|null }}
   */
  setProjectPreset(projectId, preset) {
    const current = this.state.projects[projectId];
    if (!current) throw new Error(`projects: unknown project ${projectId}`);
    const value = String(preset ?? "").trim();
    current.preset = value === "" ? null : value;
    current.updatedAt = iso(this.now());
    return { project: { ...current }, preset: current.preset };
  }

  /**
   * F30：写新提醒的默认模式（timer / schedule）。
   * @param {string} projectId @param {unknown} mode
   * @returns {{ project: any, reminderDefault: string }}
   */
  setReminderDefault(projectId, mode) {
    const current = this.state.projects[projectId];
    if (!current) throw new Error(`projects: unknown project ${projectId}`);
    const value = ["timer", "schedule"].includes(String(mode))
      ? String(mode)
      : DEFAULT_REMINDER_MODE;
    current.reminderDefault = value;
    current.updatedAt = iso(this.now());
    return { project: { ...current }, reminderDefault: value };
  }

  /**
   * F36：项目的定时任务列表（副本，调用方改不到仓储里）。
   * @param {string} projectId
   * @returns {any[]}
   */
  listRoutines(projectId) {
    const current = this.state.projects[projectId];
    if (!current) return [];
    return (Array.isArray(current.routines) ? current.routines : []).map(
      (/** @type {any} */ item) => ({
        ...item,
        history: Array.isArray(item.history)
          ? item.history.map((/** @type {any} */ row) => ({ ...row }))
          : [],
      }),
    );
  }

  /**
   * F36：新增一条 routine（上限 `MAX_ROUTINES`，由调用方保证 id 唯一）。
   * @param {string} projectId @param {any} routine
   * @returns {{ routine: any, count: number }}
   */
  addRoutine(projectId, routine) {
    const current = this.state.projects[projectId];
    if (!current) throw new Error(`projects: unknown project ${projectId}`);
    if (!Array.isArray(current.routines)) current.routines = [];
    if (current.routines.length >= MAX_ROUTINES) {
      throw new Error(
        `projects: at most ${MAX_ROUTINES} routines (got ${current.routines.length})`,
      );
    }
    const normalized = normalizeRoutine(routine);
    if (!normalized) throw new Error("projects: invalid routine");
    current.routines.push(normalized);
    current.updatedAt = iso(this.now());
    return { routine: { ...normalized }, count: current.routines.length };
  }

  /**
   * F36：改一条 routine（开关 / lastRunAt / history）。
   * @param {string} projectId @param {string} routineId @param {any} patch
   * @returns {{ routine: any }}
   */
  patchRoutine(projectId, routineId, patch) {
    const current = this.state.projects[projectId];
    if (!current) throw new Error(`projects: unknown project ${projectId}`);
    const list = Array.isArray(current.routines) ? current.routines : [];
    const index = list.findIndex((/** @type {any} */ item) => item?.id === routineId);
    if (index < 0) throw new Error(`projects: unknown routine ${routineId}`);
    const merged = normalizeRoutine({
      ...list[index],
      ...(patch && typeof patch === "object" ? patch : {}),
    });
    if (!merged) throw new Error("projects: invalid routine patch");
    list[index] = merged;
    current.updatedAt = iso(this.now());
    return {
      routine: { ...merged, history: merged.history.map((/** @type {any} */ row) => ({ ...row })) },
    };
  }

  /**
   * F36：删一条 routine。
   * @param {string} projectId @param {string} routineId
   * @returns {{ removed: boolean, count: number }}
   */
  removeRoutine(projectId, routineId) {
    const current = this.state.projects[projectId];
    if (!current) throw new Error(`projects: unknown project ${projectId}`);
    const list = Array.isArray(current.routines) ? current.routines : [];
    const next = list.filter((/** @type {any} */ item) => item?.id !== routineId);
    current.routines = next;
    current.updatedAt = iso(this.now());
    return { removed: next.length !== list.length, count: next.length };
  }

  /**
   * F30：一个项目的提醒列表。
   * @param {string} projectId
   * @returns {any[]}
   */
  listReminders(projectId) {
    const current = this.state.projects[projectId];
    if (!current) return [];
    return (Array.isArray(current.reminders) ? current.reminders : []).map(
      (/** @type {any} */ item) => ({ ...item }),
    );
  }

  /**
   * F30：全部项目的提醒（启动时 arm 用）。
   * @returns {any[]}
   */
  listAllReminders() {
    /** @type {any[]} */
    const out = [];
    for (const [projectId, project] of Object.entries(this.state.projects)) {
      for (const item of Array.isArray(/** @type {any} */ (project).reminders)
        ? /** @type {any} */ (project).reminders
        : []) {
        out.push({ ...item, projectId });
      }
    }
    return out;
  }

  /**
   * F30：新增一条提醒。
   * @param {string} projectId @param {any} reminder
   * @returns {{ reminder: any }}
   */
  addReminder(projectId, reminder) {
    const current = this.state.projects[projectId];
    if (!current) throw new Error(`projects: unknown project ${projectId}`);
    if (!Array.isArray(current.reminders)) current.reminders = [];
    const normalized = normalizeReminder({ ...reminder, projectId });
    if (!normalized) throw new Error("projects: invalid reminder");
    current.reminders.push(normalized);
    current.updatedAt = iso(this.now());
    return { reminder: { ...normalized } };
  }

  /**
   * F30：改一条提醒（fired / notified / cancelled / done）。
   * @param {string} projectId @param {string} reminderId @param {any} patch
   * @returns {{ reminder: any }}
   */
  patchReminder(projectId, reminderId, patch) {
    const current = this.state.projects[projectId];
    if (!current) throw new Error(`projects: unknown project ${projectId}`);
    const list = Array.isArray(current.reminders) ? current.reminders : [];
    const index = list.findIndex((/** @type {any} */ item) => item?.id === reminderId);
    if (index < 0) throw new Error(`projects: unknown reminder ${reminderId}`);
    const merged = normalizeReminder({
      ...list[index],
      ...(patch && typeof patch === "object" ? patch : {}),
    });
    if (!merged) throw new Error("projects: invalid reminder patch");
    list[index] = merged;
    current.updatedAt = iso(this.now());
    return { reminder: { ...merged } };
  }

  /**
   * F30：删一条提醒（取消后清理 / 过期清理）。
   * @param {string} projectId @param {string} reminderId
   * @returns {{ removed: boolean }}
   */
  removeReminder(projectId, reminderId) {
    const current = this.state.projects[projectId];
    if (!current) throw new Error(`projects: unknown project ${projectId}`);
    const list = Array.isArray(current.reminders) ? current.reminders : [];
    const next = list.filter((/** @type {any} */ item) => item?.id !== reminderId);
    current.reminders = next;
    current.updatedAt = iso(this.now());
    return { removed: next.length !== list.length };
  }

  /**
   * 手动标记未读（F31）。宿主没有 read 概念，只能插件自己存。
   * @param {string} sessionId @param {boolean} unread
   */
  setThreadUnread(sessionId, unread) {
    const current = this.state.threads[sessionId];
    if (!current) throw new Error(`projects: unknown thread ${sessionId}`);
    current.unread = unread === true;
    return { ...current };
  }

  /**
   * 记录 todo/write 的整表快照（F27 的步进 n/m）。
   * @param {string} sessionId @param {{total:number, done:number}|null} todos
   */
  setThreadTodos(sessionId, todos) {
    const current = this.state.threads[sessionId];
    if (!current) throw new Error(`projects: unknown thread ${sessionId}`);
    current.todos = todos ?? null;
    return { ...current };
  }

  /**
   * 记录行副标题（最近一条 tool/call 的可读摘要）。空串表示没有，不编。
   * @param {string} sessionId @param {string} subtitle
   */
  setThreadSubtitle(sessionId, subtitle) {
    const current = this.state.threads[sessionId];
    if (!current) throw new Error(`projects: unknown thread ${sessionId}`);
    current.subtitle = String(subtitle ?? "").slice(0, 120);
    return { ...current };
  }

  /**
   * 最近活动时间（ISO）。重启后行时长/`~Nm` 估计要用它。
   * @param {string} sessionId @param {number} at 毫秒时间戳
   */
  setThreadActivity(sessionId, at) {
    const current = this.state.threads[sessionId];
    if (!current) throw new Error(`projects: unknown thread ${sessionId}`);
    if (Number.isFinite(at) && at > 0) current.lastActivityAt = iso(at);
    return { ...current };
  }

  /**
   * 追加一条可回放的持久事件（P0-2）。只留尾部 REPLAY_EVENT_CAP 条，
   * 返回是否真的写了（调用方据此决定要不要落盘）。
   * @param {string} sessionId
   * @param {{ type: string, at?: number, data?: any }} event
   * @returns {boolean}
   */
  appendThreadEvent(sessionId, event) {
    const current = this.state.threads[sessionId];
    if (!current) return false;
    if (!event || typeof event.type !== "string" || event.type === "") return false;
    if (!Array.isArray(current.events)) current.events = [];
    current.events.push(event);
    if (current.events.length > REPLAY_EVENT_CAP) {
      current.events = current.events.slice(-REPLAY_EVENT_CAP);
    }
    return true;
  }

  /**
   * 记录该线程实际使用的项目目录（F35 多目录）。
   * @param {string} sessionId @param {string|null} dir
   */
  setThreadDir(sessionId, dir) {
    const current = this.state.threads[sessionId];
    if (!current) throw new Error(`projects: unknown thread ${sessionId}`);
    current.dir = typeof dir === "string" && dir !== "" ? dir : null;
    return { ...current };
  }

  /**
   * 记录一条待审批的危险动作申请（队列上限/淘汰规则见 lib/approvals.js）。
   * @param {{ projectId: string, action: string, args?: any, reason: string }} request
   * @returns {{ requestId: string }}
   */
  appendApproval(request) {
    return appendApprovalIn(this.state, request, this.now(), iso);
  }

  /**
   * @param {string} [projectId] 省略则返回全部
   * @param {{ limit?: number, offset?: number }} [options] 分页（AUD-PROJ-09）
   * @returns {any[]}
   */
  listApprovals(projectId, options) {
    return listApprovalsIn(this.state, projectId, options);
  }

  /**
   * 占位（claim）：真正执行**之前**先原子占用，防并发重复执行；过期占位可接管。
   * @param {string} requestId
   * @param {{ ttlMs?: number }} [options]
   * @returns {{ requestId: string, recovered?: boolean }}
   */
  claimApproval(requestId, options) {
    return claimApprovalIn(this.state, requestId, this.now(), iso, options);
  }

  /**
   * 收回**所有**超过 TTL 的占位（启动时调用）。
   * @param {{ ttlMs?: number, now?: number }} [options]
   * @returns {any[]} 被收回的申请
   */
  releaseStaleApprovals(options = {}) {
    return releaseStaleApprovalsIn(this.state, this.now(), options);
  }

  /**
   * 释放占位：执行被拒绝或失败时调用，让同一张申请还能重试。
   * @param {string} requestId
   * @returns {boolean} 是否真的释放了
   */
  releaseApproval(requestId) {
    return releaseApprovalIn(this.state, requestId);
  }

  /**
   * @param {string} requestId
   * @param {any} [evidence]
   */
  markApprovalExecuted(requestId, evidence) {
    return markApprovalExecutedIn(this.state, requestId, this.now(), iso, evidence);
  }

  /**
   * 决议一条申请（approved / rejected）。只改状态，**不执行**动作。
   * @param {string} requestId
   * @param {"approved"|"rejected"} status
   */
  resolveApproval(requestId, status) {
    return resolveApprovalIn(this.state, requestId, status, this.now(), iso);
  }

  /** @param {string} sessionId */
  detachThread(sessionId) {
    const existed = Boolean(this.state.threads[sessionId]);
    delete this.state.threads[sessionId];
    return existed;
  }

  /** @param {string} sessionId */
  projectOfSession(sessionId) {
    const thread = this.state.threads[sessionId];
    if (!thread) return undefined;
    return this.getProject(thread.projectId);
  }

  /**
   * 这个会话是不是某个项目的协调器？（F9/F11：协调器不属于任何线程）
   * @param {string} sessionId
   * @returns {any|undefined}
   */
  projectOfCoordinatorSession(sessionId) {
    if (typeof sessionId !== "string" || sessionId === "") return undefined;
    for (const project of Object.values(this.state.projects)) {
      const anyProject = /** @type {any} */ (project);
      if (anyProject.coordinatorSessionId === sessionId) return anyProject;
    }
    return undefined;
  }

  /** @param {string} projectId */
  listThreads(projectId) {
    /** @type {any} */ (this.state);
    const entries = /** @type {Array<[string, any]>} */ (Object.entries(this.state.threads));
    return entries
      .filter(([, thread]) => thread.projectId === projectId)
      .map(([sessionId, thread]) => ({ sessionId, ...thread }));
  }

  /** @param {any} entry */
  appendAudit(entry) {
    this.state.audit.push({ at: iso(this.now()), ...entry });
    if (this.state.audit.length > 5000) this.state.audit.splice(0, this.state.audit.length - 5000);
  }

  /** 清空（仅测试与"删除数据"的显式动作使用）。 */
  destroy() {
    // 仅测试/显式销毁：只删真实非 symlink 的私有根；内部符号链接只 unlink 链接本身。
    removePrivateRootSync(this.root);
  }
}
