// @ts-check
// **projects 的元数据模型层**：校验、归一、（组/线程/策略/视图/通知/预算/规则/提醒/例程/路由）形状定义，
// 以及 `normalize()`（磁盘 JSON → 内存 state）与 `newProjectId()`。**全部是纯函数**：没有 fs、没有实例状态。
//
// 为什么单独一个模块（ADR 0028）：这些函数与 `ProjectStore` 的**持久化/变更**逻辑原先同处一个 1,762 行文件，
// 读的人分不清哪些会写盘。拆开后依赖方向是单向的：
//
//     projects-model.js（纯） ← store.js（有状态） ← service / attach / project-trash
//
import { BUDGET_FIELDS, DEFAULT_BUDGET } from "./budget.js";
import { normalizeArtifactRef } from "./library.js";
import { DEFAULT_NOTIFY_PREFS } from "./notify.js";
import { REPLAY_EVENT_CAP, THREAD_STATES } from "./overview.js";
import { DEFAULT_REMINDER_MODE, normalizeReminder } from "./reminders.js";
import { normalizeRoutine } from "./routines.js";
import { defaultRules } from "./routing.js";
import { normalizeViews } from "./views.js";

export const FORMAT_VERSION = 1;

/**
 * @typedef {object} ProjectPolicy
 * @property {'L0'|'L1'|'L2'|'L3'} autonomy
 * @property {readonly string[]} preapprove
 * @property {Record<string, boolean>} danger 危险动作开关，默认全 false
 * @property {{ rules: any[], fallback: boolean }} routing 路由规则（扁平结构）与是否允许模型兜底
 * @property {string} persona 协调器人格；空串表示用内置默认人格
 * @property {Record<string, true>} repoGrants 直推保护分支的 per-repo 首次授予
 * @property {{minApprovals:number, maxDiffFiles:number, maxDiffLines:number}} merge 合并门槛
 * @property {{tier:'off'|'draft'|'ready'|'auto-merge'}} pr PR 档位（F21/F22；per-project opt-out）
 */

/** 项目 Context 的上限（F2/F35）。宿主侧没有目录数配额，这个上限是产品约束 + 防误贴一大串路径。 */
export const MAX_DIRS = 10;

export const MAX_PROJECT_NAME = 200;
/** 单个项目目录字符串上限。 */
const MAX_DIR_CHARS = 1024;

// 审批队列的常量与状态机归 lib/approvals.js；这里 re-export 保持既有导入面。
export { APPROVAL_CLAIM_TTL_MS, MAX_APPROVALS } from "./approvals.js";

/**
 * 写入口的目录校验：必须是绝对路径、不能含 `..` 段、长度有上限。
 * 相对路径/`/etc` 之类的目录会让后续 git/gh 跑到错误位置（审查实测）。
 * @param {string[]} dirs
 */
export function assertSafeDirs(dirs) {
  for (const raw of Array.isArray(dirs) ? dirs : []) {
    const path = String(raw ?? "").trim();
    if (path === "") continue;
    if (!path.startsWith("/")) {
      throw new Error(`projects: project dirs must be absolute paths (got ${path.slice(0, 120)})`);
    }
    if (path.split("/").includes("..")) {
      throw new Error("projects: project dirs must not contain '..' segments");
    }
    if (path.length > MAX_DIR_CHARS) {
      throw new Error(`projects: project dir path exceeds ${MAX_DIR_CHARS} characters`);
    }
  }
}

/**
 * 项目/线程 id 的安全形状：会被拼进数据根路径，绝不允许路径分隔符、`..` 或控制字符。
 * @param {string} id
 * @returns {boolean}
 */
export function isSafeRecordKey(id) {
  const value = String(id ?? "");
  if (value === "" || value === "." || value === ".." || value.length > 120) return false;
  if (value.includes("/") || value.includes("\\")) return false;
  for (const ch of value) {
    const code = ch.codePointAt(0) ?? 0;
    if (code < 0x20 || code === 0x7f) return false;
  }
  return true;
}
/** 项目可关联的 GitHub 仓库上限（F2 的 Context 多选里的「仓库」维度）。 */
export const MAX_REPOS = 10;
/** 图标是短标记（emoji 或一两个字符），不是图片路径。 */
const MAX_ICON_LENGTH = 8;

/** F39：goal 上限（对齐 Claude Projects 的 8,000 字符）。 */
export const MAX_GOAL_CHARS = 8_000;

/**
 * 右栏可隐藏的视图（Threads 始终显示）。Claude 的 `Views` 就是这组开关。
 */
export const PANEL_VIEWS = ["library", "routines"];

/**
 * 收敛 `visibleViews`：只保留已知 id、按固定顺序、去重；非数组 → 全开。
 * 旧数据没有这个字段时全开，避免升级后视图突然消失。
 * @param {unknown} value
 * @returns {string[]}
 */
export function normalizeVisibleViews(value) {
  const list = Array.isArray(value) ? value : PANEL_VIEWS;
  const out = [];
  for (const id of PANEL_VIEWS) if (list.indexOf(id) >= 0) out.push(id);
  return out;
}

/** F23：线程标题上限（右键重命名）。 */
export const MAX_THREAD_TITLE_CHARS = 120;

/**
 * F42：线程默认 effort 的**上限**（只防超长垃圾，不做枚举白名单）。
 *
 * 为什么没有白名单：`reasoningEffort` 是**部署与模型给的枚举**，不是宿主的固定三档。
 * 本机实测默认档是 `max`，另有 `xhigh` / `off`；以前写死 ["low","medium","high"]
 * 会把这些值**静默清空**（normalizeThreadDefaults 丢值），而 UI 还提示「已保存」。
 * 合法性由写路径对照 modelCatalog.reasoning.efforts 校验（拿不到目录时按非空即收）。
 */
const MAX_EFFORT_LENGTH = 40;

/**
 * 线程记录里允许持久化的 state 词表。
 *
 * 六态词表只有一份：`overview.js` 的 `THREAD_STATES`（`waiting-user` 带连字符）。
 * 这里另外接受 `waiting` / `done` 两个**旧数据 / 事件层原始态**：前者是 B1 之前写进去的
 * 历史拼写，后者是 `reduce()` 内部「一轮正常跑完」的原始事实（对外一律收敛成 idle）。
 * B1 审查 P0-2：以前白名单写的是 `waiting`，而 `deriveState()` 产出 `waiting-user`，
 * 于是「等你」永远写不进去；两端统一到这份词表后，写→回读才闭环。
 */
const THREAD_STATE_VALUES = Object.freeze([...THREAD_STATES, "waiting", "done"]);

/** @param {unknown} value @returns {boolean} */
export function isThreadState(value) {
  return typeof value === "string" && THREAD_STATE_VALUES.includes(value);
}

/**
 * @typedef {object} ProjectRecord
 * @property {string} id
 * @property {string} name
 * @property {string} goal
 * @property {string} icon 项目图标（F1；短标记，默认空串 = 不显示）
 * @property {'active'|'paused'|'archived'} state
 * @property {string|null} archivedAt 归档时间（F1；未归档为 null）
 * @property {string[]} dirs 项目目录（F35：≤10，全部生效）
 * @property {string[]} repos 关联仓库 owner/repo（F2）
 * @property {number|null} autoResolveDays 自动 resolve 天数（F29；B1 只占位，B6 才执行）
 * @property {string|null} coordinatorSessionId
 * @property {ProjectPolicy} policy
 * @property {{dailyTokens:number|null, maxThreadsPerDay:number|null, maxStepsPerThread:number|null}} budget
 * @property {boolean} pinned 收藏（个人视图状态；只影响列表排序，不触发其它动作）
 * @property {string|null} preset F52 线程权限档位名（null = 继承宿主默认；**存名字不存 spec**）
 * @property {any[]} artifactRefs F33 项目产物的自存引用（id/标题/类型/版本/字节/时间/来源）
 * @property {'timer'|'schedule'} reminderDefault F30 新提醒的默认模式
 * @property {any[]} routines F36 定时任务（本地记录 + scheduleId 指向宿主条目）
 * @property {any[]} reminders F30 提醒（timer 落盘自恢复；schedule 记宿主 id）
 * @property {string} createdAt
 * @property {string} updatedAt
 */

/**
 * @typedef {object} ThreadRecord
 * @property {string} projectId
 * @property {'idle'|'working'|'waiting-user'|'waiting'|'done'|'failed'|'resolved'|'archived'} state
 *   六态里 resolved/archived 是插件域（宿主无原语），其余由事件回写。
 * @property {string|null} resolvedAt 手动 resolve 时间（F29）
 * @property {boolean} unread 手动标记的未读（F31；宿主无 read 概念，只能插件存）
 * @property {{total:number, done:number}|null} todos 最近一次 todo/write 快照（F27）
 * @property {string} subtitle 最近一条 tool/call 的可读摘要（F27；空串 = 没有，不编）
 * @property {string|null} lastActivityAt 最近活动时间（ISO；重启后仍能算时长）
 * @property {string|null} dir 该线程实际使用的项目目录（F35 多目录）
 * @property {string|null} branch
 * @property {string|null} lastPushedSha
 * @property {string|null} baseSha
 * @property {string|null} worktree
 * @property {number} seq
 * @property {Array<{type: string, at?: number, data?: any}>} events 可回放的持久事件（P0-2；只存 reduce 认的字段）
 */

/** 危险动作开关的默认值：全部关闭（"归档"是可逆动作，由 state 表达，不在此列）。 */
export const DEFAULT_DANGER = Object.freeze({
  forcePushOwnBranch: false,
  pushProtectedBranch: false,
  autoMerge: false,
  trashAuto: false,
  purgeAfterRetention: false,
  editProfile: false,
});

/** @returns {ProjectPolicy} */
export function defaultPolicy() {
  return {
    autonomy: "L1",
    preapprove: [],
    danger: { ...DEFAULT_DANGER },
    // 路由：扁平规则数组 + 是否允许模型兜底（兜底也只能提议，不能直接执行危险动作）
    routing: { rules: defaultRules(), fallback: true },
    // 协调器人格；空串表示用内置默认人格
    persona: "",
    // 直推保护分支的 per-repo 首次授予：只有显式 true 的仓库才允许
    repoGrants: {},
    // 合并门槛（规格 §7.5 行 3 的 ④⑤）：默认要求 1 个人批过
    merge: { minApprovals: 1, maxDiffFiles: 20, maxDiffLines: 600 },
    // F21：PR/CI 轮询档位。**以前全仓没有这个字段**，`pollPrs` 读 `policy.pr.tier` 永远拿到
    // undefined 再退回 "draft"——写进策略也改不了行为，等于没有 per-project opt-out。
    // off = 这个项目完全不轮询（也挡住 Create PR 的自动开档）；默认 draft。
    pr: { tier: "draft" },
  };
}

/**
 * 把任意 policy 收敛成合法形状（缺失补齐、类型纠正、危险开关默认关）。
 * normalize() 与 updateProject() 共用，避免两套规则漂移。
 * @param {any} raw
 * @param {any} [fallbackPolicy] 未指定的字段从这里继承
 */
export function normalizePolicy(raw, fallbackPolicy) {
  const policy = raw && typeof raw === "object" ? raw : {};
  const previous = fallbackPolicy && typeof fallbackPolicy === "object" ? fallbackPolicy : {};
  const routingRaw = policy.routing ?? previous.routing ?? {};
  const levels = ["L0", "L1", "L2", "L3"];
  return {
    autonomy: levels.includes(policy.autonomy)
      ? policy.autonomy
      : levels.includes(previous.autonomy)
        ? previous.autonomy
        : "L1",
    preapprove: Array.isArray(policy.preapprove)
      ? policy.preapprove
      : Array.isArray(previous.preapprove)
        ? previous.preapprove
        : [],
    danger: {
      ...DEFAULT_DANGER,
      ...(previous.danger && typeof previous.danger === "object" ? previous.danger : {}),
      ...(policy.danger && typeof policy.danger === "object" ? policy.danger : {}),
    },
    routing: {
      rules: Array.isArray(routingRaw?.rules) ? routingRaw.rules : [],
      fallback: routingRaw?.fallback !== false,
    },
    persona:
      typeof policy.persona === "string"
        ? policy.persona
        : typeof previous.persona === "string"
          ? previous.persona
          : "",
    // M6：失败自动重试（语义=线程以失败结束时重发一句「继续」，最多 2 次；默认关）
    autoRetry:
      policy.autoRetry === true ||
      (typeof policy.autoRetry !== "boolean" && previous.autoRetry === true),
    // F55：本地文件夹授权记录（path → {mode, at, used}）。只收敛已知 mode，其余原样丢弃。
    folderAuth: (() => {
      var merged = {
        ...(previous.folderAuth && typeof previous.folderAuth === "object"
          ? previous.folderAuth
          : {}),
        ...(policy.folderAuth && typeof policy.folderAuth === "object" ? policy.folderAuth : {}),
      };
      /** @type {Record<string, any>} */
      var out = {};
      /** @type {Record<string, any>} */
      var mergedAny = merged;
      /** @type {any} */
      var record = null;
      for (var key of Object.keys(mergedAny)) {
        record = mergedAny[key];
        if (!record || typeof record !== "object") continue;
        if (!["deny", "default", "once"].includes(record.mode)) continue;
        out[key] = {
          mode: record.mode,
          at: typeof record.at === "string" ? record.at : "",
          used: record.used === true,
        };
      }
      return out;
    })(),
    merge: (() => {
      const raw = policy.merge ?? previous.merge ?? {};
      const num = (/** @type {any} */ value, /** @type {number} */ fallback) =>
        Number.isFinite(value) ? Math.max(0, Number(value)) : fallback;
      return {
        minApprovals: num(raw.minApprovals, 1),
        maxDiffFiles: num(raw.maxDiffFiles, 20),
        maxDiffLines: num(raw.maxDiffLines, 600),
      };
    })(),
    // 只接受显式 true 的仓库授权；其它写法一律当没授权。
    // AUD-PROJ-03：这里必须区分「**没提供**该字段」和「显式提供空对象」——
    // 以前是「新值非空才用，否则回落上一份」，于是撤销最后一个仓库授权永远不生效
    // （安全控制收不回来：`push-protected-branch` 的 per-repo 授权一旦授予就永久开着）。
    // 现在：policy 里**有**这个键就以新值为准（含 `{}`）；只有完全没这个键时才继承。
    repoGrants: (() => {
      const pick = (/** @type {any} */ source) =>
        source && typeof source === "object" && !Array.isArray(source)
          ? Object.fromEntries(
              Object.entries(source).filter(
                ([key, value]) => typeof key === "string" && value === true,
              ),
            )
          : {};
      if (Object.hasOwn(policy, "repoGrants")) return pick(policy.repoGrants);
      return pick(previous.repoGrants);
    })(),
    // F21：PR 档位。只接受四档词表里的值；非法值落回上一份合法值，再不行才 draft。
    pr: (() => {
      const tiers = ["off", "draft", "ready", "auto-merge"];
      const pick = (/** @type {any} */ value) =>
        tiers.includes(String(value ?? "")) ? String(value) : "";
      const tier = pick(policy.pr?.tier) || pick(previous.pr?.tier) || "draft";
      return { tier };
    })(),
  };
}

/** @param {number} [now] */
export function iso(now = Date.now()) {
  return new Date(now).toISOString();
}

// >>> canonical:start local-date-key
/**
 * 本地时区的 `YYYY-MM-DD` 日键（**唯一权威**：日桶、日限、周起点都按本地日算）。
 * 不要用 `toISOString().slice(0, 10)`——那是 UTC，UTC+8 下每天 0–8 点会被算到前一天。
 * @param {Date | number} [value]
 * @returns {string}
 */
export function localDateKey(value = Date.now()) {
  const date = value instanceof Date ? value : new Date(value);
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${date.getFullYear()}-${month}-${day}`;
}
// <<< canonical:end local-date-key

/**
 * 旧版桶键（UTC 日期）：**只用于读旧数据**，新写入一律用 `localDateKey`。
 * @param {number} now
 * @returns {string}
 */
export function utcDateKey(now) {
  return new Date(now).toISOString().slice(0, 10);
}

/**
 * 目录列表**形状收敛**：只留字符串、去空、去重，**不截断**。
 *
 * 为什么不在 load 时截断（B1 审查 P0-3）：`projects.json` 是用户数据，load 时静默砍掉第 11+
 * 个目录，会在下一次 save 后永久丢失——违反硬性约定 1（不认识的条目保留，不整段丢）。
 * 上限只在**写入口**拒绝（`createProject` / `updateProject`），那里能给用户报错。
 * @param {unknown} value
 * @returns {string[]}
 */
export function filterDirs(value) {
  if (!Array.isArray(value)) return [];
  /** @type {string[]} */
  const out = [];
  for (const item of value) {
    if (typeof item !== "string") continue;
    const path = item.trim();
    if (path === "" || out.includes(path)) continue;
    out.push(path);
  }
  return out;
}

/**
 * 目录列表收敛（形状收敛 + 上限截断）。
 *
 * 注意：**写入口不再用它兜底截断**（P2 复审）。`filterDirs` 的注释承诺「上限只在写入口拒绝」，
 * 但 `createProject` 曾经悄悄只留前 10 个——用户贴 12 个目录会静默丢 2 个，而 `updateProject`
 * 是显式报错的，两条入口说法不一致。现在 `createProject` 也显式拒绝；这个函数只给
 * 「已经校验过数量」的调用方做形状收敛，单测仍覆盖它的截断行为。
 * @param {unknown} value
 * @returns {string[]}
 */
export function normalizeDirs(value) {
  return filterDirs(value).slice(0, MAX_DIRS);
}

/**
 * 仓库列表**形状收敛**：只认 `owner/repo`，去重，**不截断**（load 用；理由同 filterDirs）。
 * @param {unknown} value
 * @returns {string[]}
 */
function filterRepos(value) {
  if (!Array.isArray(value)) return [];
  /** @type {string[]} */
  const out = [];
  for (const item of value) {
    if (typeof item !== "string") continue;
    const name = item
      .trim()
      .replace(/^https?:\/\/github\.com\//u, "")
      .replace(/\/+$/u, "");
    if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/u.test(name)) continue;
    if (out.includes(name)) continue;
    out.push(name);
  }
  return out;
}

/**
 * 仓库列表收敛（写入口用）：形状收敛 + 上限截断（F2）。
 * @param {unknown} value
 * @returns {string[]}
 */
export function normalizeRepos(value) {
  return filterRepos(value).slice(0, MAX_REPOS);
}

/**
 * 图标收敛：短标记（emoji / 一两个字符）；空串表示不显示。
 * @param {unknown} value
 * @returns {string}
 */
export function normalizeIcon(value) {
  if (typeof value !== "string") return "";
  return value.trim().slice(0, MAX_ICON_LENGTH);
}

/** @param {unknown} value @returns {number|null} */
export function normalizeAutoResolveDays(value) {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  const days = Math.trunc(value);
  if (days < 1 || days > 365) return null;
  return days;
}

/** @param {string} path @returns {any} */
export function emptyState(path) {
  return {
    format: FORMAT_VERSION,
    root: path,
    projects: {},
    threads: {},
    audit: [],
    approvals: [],
  };
}

/**
 * F58：通知偏好归一。只认三个已知键，非布尔值回落默认值。
 * @param {unknown} value
 * @returns {Record<string, boolean>}
 */
export function normalizeNotifyPrefs(value) {
  const source = value && typeof value === "object" ? /** @type {any} */ (value) : {};
  /** @type {Record<string, boolean>} */
  const out = { ...DEFAULT_NOTIFY_PREFS };
  for (const key of Object.keys(DEFAULT_NOTIFY_PREFS)) {
    if (typeof source[key] === "boolean") out[key] = source[key];
  }
  return out;
}

/**
 * 线程默认模型/effort 归一：只认字符串；effort 非空即收（部署枚举，不写死档位）。
 * @param {unknown} value
 * @returns {{ provider: string, model: string, reasoningEffort: string }}
 */
export function normalizeThreadDefaults(value) {
  const source = value && typeof value === "object" ? /** @type {any} */ (value) : {};
  const provider = typeof source.provider === "string" ? source.provider.trim() : "";
  const model = typeof source.model === "string" ? source.model.trim() : "";
  const effort =
    typeof source.reasoningEffort === "string"
      ? source.reasoningEffort.trim().slice(0, MAX_EFFORT_LENGTH)
      : "";
  return {
    provider,
    model,
    // 非空即收：白名单会丢部署特有的档位（max/xhigh/off）；空串 = 继承宿主默认。
    reasoningEffort: effort,
  };
}

/**
 * 把任意输入收敛成合法状态；不认识的字段保留（前向兼容），缺失的补齐。
 * @param {any} raw
 * @param {string} root
 * @returns {any}
 */
export function normalize(raw, root) {
  const state = emptyState(root);
  if (!raw || typeof raw !== "object") return state;
  const format = Number.isInteger(raw.format) ? raw.format : 0;
  if (format > FORMAT_VERSION) {
    throw new Error(
      `projects: metadata format ${format} is newer than supported ${FORMAT_VERSION}`,
    );
  }
  state.format = Math.max(FORMAT_VERSION, format === 0 ? FORMAT_VERSION : format);
  if (raw.projects && typeof raw.projects === "object") {
    for (const [id, value] of Object.entries(raw.projects)) {
      if (!value || typeof value !== "object") continue;
      // 损坏/被手改的 id 会被拼进路径（delete/restore 会搬走数据根外的目录）：直接跳过
      if (!isSafeRecordKey(id)) continue;
      const project = /** @type {any} */ (value);
      state.projects[id] = {
        ...project,
        id,
        name: typeof project.name === "string" ? project.name : id,
        goal: typeof project.goal === "string" ? project.goal : "",
        icon: normalizeIcon(project.icon),
        state: ["active", "paused", "archived"].includes(project.state) ? project.state : "active",
        // 归档时间：旧数据没有就补 null；state=archived 但没有时间的老数据也补 null（不伪造时间）
        archivedAt:
          project.state === "archived" && typeof project.archivedAt === "string"
            ? project.archivedAt
            : null,
        // load 只做类型过滤、**不截断**：用户数据不能在下一次 save 后永久丢失（P0-3）。
        // 上限由写入口拒绝（createProject/updateProject）。
        dirs: filterDirs(project.dirs),
        repos: filterRepos(project.repos),
        autoResolveDays: normalizeAutoResolveDays(project.autoResolveDays),
        coordinatorSessionId:
          typeof project.coordinatorSessionId === "string" ? project.coordinatorSessionId : null,
        policy: normalizePolicy(project.policy),
        // F22：新项目带默认预算；老记录里**显式写过的 null** 保持 null（升级不改变已有项目行为），
        // 整段 budget 缺失（更早的数据）才补默认值。
        // AUD-PROJ-04：weeklyTokens 以前不在白名单里 → 手改 projects.json 写入的值 load 时被丢、
        // 下一次 save 就从文件消失。现在它与其它预算字段同口径收敛；**未知字段保留**（硬性约定 1）。
        budget:
          project.budget && typeof project.budget === "object"
            ? {
                ...Object.fromEntries(
                  Object.entries(project.budget).filter(([key]) => !BUDGET_FIELDS.includes(key)),
                ),
                ...Object.fromEntries(
                  BUDGET_FIELDS.map((key) => [
                    key,
                    typeof project.budget[key] === "number" ? project.budget[key] : null,
                  ]),
                ),
              }
            : { ...DEFAULT_BUDGET },
        // F58：按项目的通知开关（失败/等你默认开，完成默认关）
        notifyPrefs: normalizeNotifyPrefs(project.notifyPrefs),
        // F42：新建线程的默认模型 / effort（空串 = 继承宿主的默认模型）
        threadDefaults: normalizeThreadDefaults(project.threadDefaults),
        // 协调者默认模型/effort：与线程**分开**（视频里 Coordination 与 Thread 是两个旋钮）。
        // 旧数据没有这个字段 → 空 = 继承宿主默认，不改写用户已存的线程默认。
        coordinatorDefaults: normalizeThreadDefaults(project.coordinatorDefaults),
        // F52：权限档位名（空串 = 继承宿主）。名字的合法性由写入口 `catalog()` 校验，
        // 读盘只收敛类型——部署换了 preset 名字，旧记录也不该让整份数据读不出来。
        preset: typeof project.preset === "string" && project.preset !== "" ? project.preset : null,
        // F30：新提醒默认模式（timer 免费；schedule 计费）
        reminderDefault: ["timer", "schedule"].includes(project.reminderDefault)
          ? project.reminderDefault
          : DEFAULT_REMINDER_MODE,
        // 自定义视图（Claude 的 Add view）：只存筛选条件，非法条目丢弃
        views: normalizeViews(project.views),
        // D1：右栏可见性（Threads 常驻；library/routines 可关）
        visibleViews: normalizeVisibleViews(project.visibleViews),
        // F33：产物引用（自存映射）。旧数据缺失即空数组；非法条目丢弃，不让整份数据读不出来。
        artifactRefs: (Array.isArray(project.artifactRefs) ? project.artifactRefs : [])
          .map((/** @type {any} */ item) => normalizeArtifactRef(item))
          .filter(Boolean),
        // F36/F30：本地记录数组。**只收敛已知形状、保留未知字段**，旧数据缺失即空数组。
        routines: (Array.isArray(project.routines) ? project.routines : [])
          .map((/** @type {any} */ item) => normalizeRoutine(item))
          .filter(Boolean),
        reminders: (Array.isArray(project.reminders) ? project.reminders : [])
          .map((/** @type {any} */ item) => normalizeReminder(item))
          .filter(Boolean),
        // 旧数据没有 pinned：缺失即 false（不 bump formatVersion——纯增量可选字段，
        // 老版本读到 pinned 也只是忽略，两个方向都能读；破坏性变更才需要迁移步骤）。
        pinned: project.pinned === true,
        createdAt: typeof project.createdAt === "string" ? project.createdAt : iso(),
        updatedAt: typeof project.updatedAt === "string" ? project.updatedAt : iso(),
      };
    }
  }
  if (raw.threads && typeof raw.threads === "object") {
    for (const [sessionId, value] of Object.entries(raw.threads)) {
      if (!isSafeRecordKey(sessionId)) continue;
      const thread = /** @type {any} */ (value);
      if (!thread || typeof thread.projectId !== "string") continue;
      state.threads[sessionId] = {
        ...thread,
        projectId: thread.projectId,
        // 六态词表统一（P0-2）：`waiting-user` 必须能读回来，否则重启后「等你」变 idle。
        state: isThreadState(thread.state) ? thread.state : "idle",
        resolvedAt: typeof thread.resolvedAt === "string" ? thread.resolvedAt : null,
        unread: thread.unread === true,
        todos:
          thread.todos && Number.isFinite(thread.todos.total) && Number.isFinite(thread.todos.done)
            ? {
                total: Math.max(0, Math.trunc(thread.todos.total)),
                done: Math.max(0, Math.trunc(thread.todos.done)),
              }
            : null,
        subtitle: typeof thread.subtitle === "string" ? thread.subtitle.slice(0, 120) : "",
        // F23：右键「重命名」写回的人工标题；空串 = 用宿主投影的标题
        title:
          typeof thread.title === "string" ? thread.title.slice(0, MAX_THREAD_TITLE_CHARS) : "",
        lastActivityAt: typeof thread.lastActivityAt === "string" ? thread.lastActivityAt : null,
        dir: typeof thread.dir === "string" ? thread.dir : null,
        branch: typeof thread.branch === "string" ? thread.branch : null,
        lastPushedSha: typeof thread.lastPushedSha === "string" ? thread.lastPushedSha : null,
        baseSha: typeof thread.baseSha === "string" ? thread.baseSha : null,
        worktree: typeof thread.worktree === "string" ? thread.worktree : null,
        // F21：PR 的 CI 状态与 head sha（轮询写回；旧数据缺字段就是 null，不伪造）
        ciState: ["passing", "failing", "pending", "none"].includes(thread.ciState)
          ? thread.ciState
          : null,
        headRefOid: typeof thread.headRefOid === "string" ? thread.headRefOid : null,
        seq: Number.isInteger(thread.seq) ? thread.seq : 0,
        // P0-2：重启后靠这串事件重建 Overview。只收敛已知形状（type 字符串 + 可选数字 at），
        // 不认识/损坏的条目丢弃——它们是缓存性质的事实，丢了顶多视图旧一点，不能让整份数据读不出来。
        events: (Array.isArray(thread.events) ? thread.events : [])
          .filter(
            (/** @type {any} */ item) =>
              item && typeof item === "object" && typeof item.type === "string" && item.type !== "",
          )
          .slice(-REPLAY_EVENT_CAP)
          .map((/** @type {any} */ item) => ({
            type: item.type,
            ...(Number.isFinite(item.at) ? { at: Number(item.at) } : {}),
            ...(item.data && typeof item.data === "object" ? { data: item.data } : {}),
          })),
        createdAt: typeof thread.createdAt === "string" ? thread.createdAt : iso(),
        lastWakeTurn: Number.isInteger(thread.lastWakeTurn) ? thread.lastWakeTurn : 0,
        autoFixRound: Number.isInteger(thread.autoFixRound) ? thread.autoFixRound : 0,
        autoFixSignature:
          typeof thread.autoFixSignature === "string" ? thread.autoFixSignature : "",
        autoFixChanged: Array.isArray(thread.autoFixChanged) ? thread.autoFixChanged : [],
      };
    }
  }
  if (Array.isArray(raw.audit)) state.audit = raw.audit.slice(-5000);
  state.approvals = Array.isArray(raw.approvals) ? raw.approvals : [];
  state.usage = raw.usage && typeof raw.usage === "object" ? raw.usage : {};
  return state;
}

/** 稳定的短 id（不引入依赖：时间戳 + 随机段）。 */
export function newProjectId(/** @type {number} */ now = Date.now()) {
  const random = Math.random().toString(36).slice(2, 10);
  return `prj_${now.toString(36)}${random}`;
}
