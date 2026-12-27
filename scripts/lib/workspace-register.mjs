// @ts-check
// `--deep` 桌面冒烟的测试工作区注册核心：把 `--workspace` 目录写进宿主的
// `<DSH_HOME>/storages/workspace.json`。桌面添加工作区走的是 Electron 原生目录选择器，
// CDP 驱动不了，这是 `pnpm gate:session-rewind --deep` 唯一需要改宿主注册表的前置。
//
// 安全边界（helper 会直接改宿主的持久化文件，所以宁可拒绝也不猜）：
// - 只复用/追加一个工作区记录；兼容读取 `workspace/2` 与 `workspace/3`，已有文件的
//   其它字段和版本原样保留（不迁移、不 `rm`、不重建），符合 AGENTS.md 硬性约定 1；
// - 已有文件先备份 `<file>.bak-<ts>`，再用同目录临时文件 + `rename` 原子写；
// - 路径按 **realpath** 去重与存储：macOS `/tmp` 是 `/private/tmp` 的软链，宿主按真实路径
//   绑定会话 cwd，注册软链路径会让「新建会话」attach 失败（见 docs/testing/session-rewind.md §2.6.1）；
// - 默认拒绝 `$HOME/.dsh` 及其子目录（真实桌面版的数据根），必须显式 `--allow-live`；
// - 支持 dry-run：只算不写。
//
// 宿主在启动时把 workspace.json 读进内存，运行中/退出时可能再写回；所以 live 实例的
// 时序是「先退出桌面版 → 注册 → 再启动」（文档里写明）。
import { randomUUID } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve, sep } from "node:path";

/** 宿主 workspace 存储的当前 `unit` 字段；新建测试夹具统一使用 `workspace/3`。 */
export const WORKSPACE_UNIT = Object.freeze({ name: "workspace", version: 3 });

/**
 * @typedef {{
 *   path: string,
 *   title: string,
 *   sessionIds: string[],
 *   createdAt: string,
 *   updatedAt: string,
 * }} WorkspaceEntryV2
 *
 * @typedef {{
 *   title: string,
 *   defaultEnvironmentId: string,
 *   sessionIds: string[],
 *   createdAt: string,
 *   updatedAt: string,
 * }} WorkspaceEntryV3
 *
 * @typedef {{
 *   resources: { kind: "dir", path: string }[],
 *   createdAt: string,
 *   updatedAt: string,
 * }} EnvironmentEntry
 *
 * @typedef {WorkspaceEntryV2 | WorkspaceEntryV3} WorkspaceEntry
 *
 * @typedef {{
 *   unit: { name: string, version: number },
 *   global: {
 *     initialized: boolean,
 *     workspaceIds: string[],
 *     archivedSessionIds: string[],
 *     pinnedSessionIds: string[],
 *     defaultWorkspaceId: string | null,
 *   },
 *   tables: {
 *     workspaces: Record<string, WorkspaceEntry>,
 *     environments?: Record<string, EnvironmentEntry>,
 *   },
 * }} WorkspaceStore
 *
 * @typedef {{
 *   registered: boolean,
 *   alreadyExisted: boolean,
 *   id: string,
 *   path: string,
 *   title: string,
 *   home: string,
 *   storeFile: string,
 *   backupFile: string | null,
 *   dryRun: boolean,
 *   written: boolean,
 * }} RegisterSummary
 */

/** helper 的拒绝原因：`safety` 是安全闸（CLI 退出码 2），其它是参数/状态问题（退出码 1）。 */
export class WorkspaceRegisterError extends Error {
  /**
   * @param {string} message
   * @param {"usage" | "safety" | "state"} code
   */
  constructor(message, code) {
    super(message);
    this.name = "WorkspaceRegisterError";
    /** @type {"usage" | "safety" | "state"} */
    this.code = code;
  }
}

/**
 * 宿主认可的 workspace 存储骨架。`pnpm new` / web 冒烟脚本里手写的也是这一份格式
 * （见 scripts/smoke-advisor.mjs 的 «只放一个工作区» 段）。
 * @returns {WorkspaceStore}
 */
export function emptyWorkspaceStore() {
  return {
    unit: { ...WORKSPACE_UNIT },
    global: {
      initialized: true,
      workspaceIds: [],
      archivedSessionIds: [],
      pinnedSessionIds: [],
      defaultWorkspaceId: null,
    },
    tables: { workspaces: {}, environments: {} },
  };
}

/**
 * 在临时 DSH_HOME 里**种一个只有一个工作区**的 `workspace/3` 存储（冒烟脚本共用）。
 *
 * 为什么抽出来：6 个冒烟脚本各写一遍这段 JSON（结构相同、变量名不同）。它决定两件事：
 *   1. 宿主的「默认工作区」指向本次临时目录（否则冒烟会往用户真实工作区里写东西）；
 *   2. 目标宿主是 0.4.0-rc.1，工作区拥有默认环境（`defaultEnvironmentId` + `environments`），
 *      写旧的 `path` 记录会让 0.4.0-rc.1 拒绝或迁移，测试夹具不应依赖启动时迁移。
 *
 * @param {{
 *   home: string,
 *   workspaceId: string,
 *   workspacePath: string,
 *   workspaceTitle: string,
 *   sessionIds?: string[],
 *   realHome?: string, // 旧调用方仍可传；目标宿主统一写 workspace/3，不再探测真实 profile 的版本。
 *   now?: string,
 * }} input
 * @returns {string} 写出的文件路径
 */
export function seedTestWorkspace(input) {
  const { home, workspaceId, workspacePath, workspaceTitle, sessionIds, now } = input;
  const stamp = now ?? new Date().toISOString();
  const environmentId = randomUUID();
  const store = {
    unit: { ...WORKSPACE_UNIT },
    global: {
      initialized: true,
      defaultWorkspaceId: workspaceId,
      workspaceIds: [workspaceId],
      archivedSessionIds: [],
      pinnedSessionIds: [],
    },
    tables: {
      workspaces: {
        [workspaceId]: {
          title: workspaceTitle,
          defaultEnvironmentId: environmentId,
          sessionIds: Array.isArray(sessionIds) ? sessionIds.map(String) : [],
          createdAt: stamp,
          updatedAt: stamp,
        },
      },
      environments: {
        [environmentId]: {
          resources: [{ kind: "dir", path: workspacePath }],
          createdAt: stamp,
          updatedAt: stamp,
        },
      },
    },
  };
  const file = join(home, "storages", "workspace.json");
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  writeFileSync(file, `${JSON.stringify(store, null, 2)}\n`, "utf8");
  return file;
}

/**
 * 能解析符号链接就解析，解析不到（路径还不存在）就退回绝对路径。
 * @param {string} path
 * @returns {string}
 */
export function canonicalPath(path) {
  try {
    return realpathSync(path);
  } catch {
    return resolve(path);
  }
}

/**
 * `--path` 规范化：必须已存在且是目录，返回 **realpath**（宿主按真实路径匹配工作区）。
 * @param {string} target
 * @returns {string}
 */
export function normalizeWorkspacePath(target) {
  let real;
  try {
    real = realpathSync(target);
  } catch {
    throw new WorkspaceRegisterError(
      `--path 不存在：${target}（helper 不会替你建目录；先 mkdir 出专用测试工作区）`,
      "usage",
    );
  }
  if (!statSync(real).isDirectory()) {
    throw new WorkspaceRegisterError(`--path 不是目录：${target}`, "usage");
  }
  return real;
}

/**
 * `--home` 是否指向真实桌面版的数据根（`$HOME/.dsh` 及其子目录，含 `profiles/*`）。
 * 用 realpath 比较：`$HOME` 或 home 参数本身可能是软链。
 * @param {string} home
 * @param {string} [envHome] 用户主目录；测试可注入，CLI 默认 `os.homedir()`（遵循 `$HOME`）
 * @returns {boolean}
 */
export function isLiveHome(home, envHome = homedir()) {
  const liveRoot = canonicalPath(join(envHome, ".dsh"));
  const target = canonicalPath(home);
  return target === liveRoot || target.startsWith(`${liveRoot}${sep}`);
}

/**
 * 读取并校验已有存储；文件不存在时返回空骨架。
 * @param {string} file
 * @returns {WorkspaceStore}
 */
export function readWorkspaceStore(file) {
  if (!existsSync(file)) return emptyWorkspaceStore();
  /** @type {any} */
  let parsed;
  try {
    parsed = JSON.parse(readFileSync(file, "utf8"));
  } catch (error) {
    throw new WorkspaceRegisterError(
      `${file} 不是合法 JSON（${error instanceof Error ? error.message : String(error)}）：拒绝改写，先修好它或换一个 DSH_HOME`,
      "state",
    );
  }
  return validateWorkspaceStore(parsed, file);
}

/**
 * 只认宿主已知的结构：缺字段可以补，结构不认识就拒绝（避免把别的版本/别的文件写坏）。
 * @param {any} parsed
 * @param {string} file
 * @returns {WorkspaceStore}
 */
function validateWorkspaceStore(parsed, file) {
  /** @param {string} why @returns {never} */
  const refuse = (why) => {
    throw new WorkspaceRegisterError(
      `${file} 的结构不是已知的宿主 workspace 存储（${why}）：拒绝改写。请用桌面 UI 注册，或换一个 DSH_HOME`,
      "state",
    );
  };
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    refuse("根不是对象");
  }
  const store = /** @type {any} */ (parsed);
  // 宿主存储格式带 `unit` 版本号。当前宿主接受 `workspace/3`，并兼容读取 `workspace/2` 后
  // 在启动时迁移；别的版本说明宿主改过布局，按旧形状追加条目可能写出宿主读不懂的存储——
  // 拒绝改写（不备份、不写盘），等人同步 helper。
  if (store.unit !== undefined) {
    if (
      store.unit === null ||
      typeof store.unit !== "object" ||
      Array.isArray(store.unit) ||
      store.unit.name !== WORKSPACE_UNIT.name ||
      (store.unit.version !== 2 && store.unit.version !== 3)
    ) {
      refuse(
        `unit 是 ${JSON.stringify(store.unit) ?? String(store.unit)}，只认识 {"name":"workspace","version":2|3}`,
      );
    }
  }
  if (
    store.global === undefined ||
    store.global === null ||
    typeof store.global !== "object" ||
    Array.isArray(store.global)
  ) {
    refuse("global 不是对象");
  }
  if (!Array.isArray(store.global.workspaceIds)) refuse("global.workspaceIds 不是数组");
  if (
    store.tables === undefined ||
    store.tables === null ||
    typeof store.tables !== "object" ||
    Array.isArray(store.tables)
  ) {
    refuse("tables 不是对象");
  }
  if (store.tables.workspaces === undefined) store.tables.workspaces = {};
  if (
    store.tables.workspaces === null ||
    typeof store.tables.workspaces !== "object" ||
    Array.isArray(store.tables.workspaces)
  ) {
    refuse("tables.workspaces 不是对象");
  }
  if (
    store.tables.environments !== undefined &&
    (store.tables.environments === null ||
      typeof store.tables.environments !== "object" ||
      Array.isArray(store.tables.environments))
  ) {
    refuse("tables.environments 不是对象");
  }
  if (store.unit === undefined) {
    // 缺 unit 的旧存储：有 v2 形状（workspace 记录带 path）时按 v2 保留；否则补当前 v3。
    const entries = Object.values(store.tables.workspaces);
    const legacyShape = entries.some(
      (entry) =>
        entry !== null &&
        typeof entry === "object" &&
        !Array.isArray(entry) &&
        typeof (/** @type {any} */ (entry).path) === "string" &&
        typeof (/** @type {any} */ (entry).defaultEnvironmentId) !== "string",
    );
    store.unit = legacyShape ? { name: WORKSPACE_UNIT.name, version: 2 } : { ...WORKSPACE_UNIT };
  }
  if (store.unit.version === 3) {
    if (store.tables.environments === undefined) {
      if (Object.keys(store.tables.workspaces).length > 0)
        refuse("workspace/3 缺少 tables.environments");
      store.tables.environments = {};
    }
  }
  // 镜像宿主 validateStoredState 的一致性约束：坏存储直接拒绝，避免追加后写出宿主启动
  // 会拒绝的文件（悬空环境、重复/缺失的 workspaceIds、跨工作区重复会话或路径）。
  const entries = Object.entries(store.tables.workspaces);
  const order = new Set();
  for (const id of store.global.workspaceIds) {
    if (typeof id !== "string" || id === "") refuse("global.workspaceIds 含空或非字符串条目");
    if (order.has(id)) refuse(`global.workspaceIds 重复工作区 ${id}`);
    if (!Object.hasOwn(store.tables.workspaces, id)) {
      refuse(`global.workspaceIds 引用不存在的工作区 ${id}`);
    }
    order.add(id);
  }
  if (store.global.initialized === true && order.size !== entries.length) {
    const orphan = entries.find(([id]) => !order.has(id))?.[0] ?? "";
    refuse(`工作区 ${orphan} 不在 global.workspaceIds 里`);
  }
  const sessionOwners = new Set();
  const environmentOwners = new Set();
  const paths = new Map();
  for (const [id, entry] of entries) {
    if (entry === null || typeof entry !== "object" || Array.isArray(entry)) {
      refuse(`工作区 ${id} 不是对象`);
    }
    const record = /** @type {any} */ (entry);
    if (!Array.isArray(record.sessionIds)) refuse(`工作区 ${id} 缺少 sessionIds 数组`);
    for (const sessionId of record.sessionIds) {
      if (typeof sessionId !== "string" || sessionId === "") {
        refuse(`工作区 ${id} 含空或非字符串 sessionIds`);
      }
      if (sessionOwners.has(sessionId)) refuse(`会话 ${sessionId} 被多个工作区同时占用`);
      sessionOwners.add(sessionId);
    }
    if (store.unit.version === 3) {
      const environmentId = record.defaultEnvironmentId;
      if (typeof environmentId !== "string" || environmentId === "") {
        refuse(`工作区 ${id} 缺少 defaultEnvironmentId`);
      }
      const environment = /** @type {any} */ (store.tables.environments?.[environmentId]);
      if (environment === undefined) {
        refuse(`工作区 ${id} 的 defaultEnvironmentId 指向不存在的环境 ${environmentId}`);
      }
      if (environmentOwners.has(environmentId)) {
        refuse(`环境 ${environmentId} 被多个工作区同时引用`);
      }
      environmentOwners.add(environmentId);
      if (
        !Array.isArray(environment?.resources) ||
        environment.resources.length === 0 ||
        environment.resources.some(
          (/** @type {any} */ resource) =>
            resource === null ||
            typeof resource !== "object" ||
            resource.kind !== "dir" ||
            typeof resource.path !== "string" ||
            resource.path === "",
        )
      ) {
        refuse(`环境 ${environmentId} 缺少合法的 dir resource`);
      }
    } else {
      if (typeof record.path !== "string" || record.path === "") refuse(`工作区 ${id} 缺少 path`);
      if (paths.has(record.path)) refuse(`路径 ${record.path} 被多个工作区同时占用`);
      paths.set(record.path, id);
    }
  }
  return /** @type {WorkspaceStore} */ (store);
}

/**
 * 按 realpath 查已有工作区（宿主可能把同一个目录按软链写法存过，比较前统一规范化）。
 * @param {WorkspaceStore} store
 * @param {string} normalizedPath
 * @returns {{ id: string, entry: WorkspaceEntry } | undefined}
 */
export function findWorkspaceByPath(store, normalizedPath) {
  for (const [id, entry] of Object.entries(store.tables.workspaces)) {
    if (entry === null || typeof entry !== "object") continue;
    let directory = "";
    if (typeof (/** @type {any} */ (entry).path) === "string") {
      directory = /** @type {any} */ (entry).path;
    } else if (typeof (/** @type {any} */ (entry).defaultEnvironmentId) === "string") {
      const environment =
        store.tables.environments?.[/** @type {any} */ (entry).defaultEnvironmentId];
      const first = Array.isArray(environment?.resources) ? environment.resources[0] : undefined;
      if (typeof first?.path === "string") directory = first.path;
    }
    if (directory !== "" && canonicalPath(directory) === normalizedPath) return { id, entry };
  }
  return undefined;
}

/**
 * 把已有存储备份成 `<file>.bak-<ts>`（同一毫秒多次调用时加序号，保证不覆盖旧备份）。
 * @param {string} file
 * @param {Date} [now]
 * @returns {string} 备份文件路径
 */
function backupWorkspaceFile(file, now = new Date()) {
  const stamp = now.toISOString().replace(/[:.]/gu, "-");
  let backup = `${file}.bak-${stamp}`;
  for (let index = 1; existsSync(backup); index += 1) backup = `${file}.bak-${stamp}-${index}`;
  copyFileSync(file, backup);
  return backup;
}

/**
 * 原子写：同目录临时文件写完再 rename（跨目录 rename 不原子，所以临时文件必须同目录）。
 * @param {string} file
 * @param {WorkspaceStore} store
 */
function writeWorkspaceStoreAtomic(file, store) {
  mkdirSync(dirname(file), { recursive: true });
  const temp = join(dirname(file), `.${basename(file)}.tmp-${process.pid}-${randomUUID()}`);
  try {
    writeFileSync(temp, `${JSON.stringify(store, null, 2)}\n`, "utf8");
    renameSync(temp, file);
  } finally {
    rmSync(temp, { force: true });
  }
}

/**
 * 注册一个测试工作区：幂等（同一 realpath 只登记一次）、默认拒绝 live home、
 * 已有文件先备份、原子写、只动工作区这一条记录。已有文件里的其它字段原样保留。
 * @param {{
 *   home: string,
 *   path: string,
 *   title?: string,
 *   allowLive?: boolean,
 *   dryRun?: boolean,
 *   now?: Date,
 *   id?: string,
 *   envHome?: string,
 * }} options
 * @returns {RegisterSummary}
 */
export function registerTestWorkspace(options) {
  const {
    home,
    path: targetPath,
    title: rawTitle,
    allowLive = false,
    dryRun = false,
    now = new Date(),
    id: explicitId,
    envHome = homedir(),
  } = options;

  // 先解析 home（要求已存在）再做安全闸：拒绝时不会读/写任何文件。
  let homeReal;
  try {
    homeReal = realpathSync(home);
  } catch {
    throw new WorkspaceRegisterError(
      `--home 不存在：${home}（先建好测试用的 DSH_HOME，或用桌面版真实数据根并加 --allow-live）`,
      "usage",
    );
  }
  if (!statSync(homeReal).isDirectory()) {
    throw new WorkspaceRegisterError(`--home 不是目录：${home}`, "usage");
  }
  if (!allowLive && isLiveHome(homeReal, envHome)) {
    throw new WorkspaceRegisterError(
      `--home 指向真实桌面版的数据根（${homeReal}，位于 ${join(envHome, ".dsh")} 下）：` +
        "测试工作区不应该写进 live home。冒烟/CI 请用临时 DSH_HOME；" +
        "只有确实要在真实桌面版上注册时才加 --allow-live",
      "safety",
    );
  }

  const target = normalizeWorkspacePath(targetPath);
  const requestedTitle = typeof rawTitle === "string" ? rawTitle.trim() : "";
  const title = requestedTitle === "" ? basename(target) : requestedTitle;
  // `storages/` 如果是符号链接，原子写会落到 home 之外（realpath 逃出）——和「默认拒绝
  // live home」同一防御面，直接拒绝（不备份、不写盘）。
  let storagesStat;
  try {
    storagesStat = lstatSync(join(homeReal, "storages"));
  } catch {
    storagesStat = undefined;
  }
  if (storagesStat?.isSymbolicLink()) {
    throw new WorkspaceRegisterError(
      `${join(homeReal, "storages")} 是符号链接：拒绝写入（工作区存储必须真的在 home 目录下）`,
      "state",
    );
  }
  const storeFile = join(homeReal, "storages", "workspace.json");

  let targetStat;
  try {
    targetStat = lstatSync(storeFile);
  } catch {
    targetStat = undefined;
  }
  if (targetStat?.isSymbolicLink()) {
    throw new WorkspaceRegisterError(
      `${storeFile} 是符号链接：拒绝原地改写（原子写会把链接替换成普通文件）`,
      "state",
    );
  }

  const store = readWorkspaceStore(storeFile);
  const existing = findWorkspaceByPath(store, target);
  if (existing) {
    return {
      registered: true,
      alreadyExisted: true,
      id: existing.id,
      path: target,
      title: typeof existing.entry.title === "string" ? existing.entry.title : title,
      home: homeReal,
      storeFile,
      backupFile: null,
      dryRun,
      written: false,
    };
  }

  const id = explicitId ?? randomUUID();
  if (Object.hasOwn(store.tables.workspaces, id)) {
    throw new WorkspaceRegisterError(
      `工作区 id ${id} 已存在于 ${storeFile}：拒绝覆盖已有记录`,
      "state",
    );
  }
  const iso = now.toISOString();
  if (store.unit.version === 3) {
    const environmentId = randomUUID();
    if (store.tables.environments === undefined) store.tables.environments = {};
    store.tables.environments[environmentId] = {
      resources: [{ kind: "dir", path: target }],
      createdAt: iso,
      updatedAt: iso,
    };
    store.tables.workspaces[id] = {
      title,
      defaultEnvironmentId: environmentId,
      sessionIds: [],
      createdAt: iso,
      updatedAt: iso,
    };
  } else {
    // 旧存储保持 v2 布局，由目标宿主启动时迁移；helper 不替宿主重写整份文件。
    store.tables.workspaces[id] = {
      path: target,
      title,
      sessionIds: [],
      createdAt: iso,
      updatedAt: iso,
    };
  }
  store.global.workspaceIds.push(id);
  // 空存储（刚初始化的测试 home）默认工作区留空会没有「默认工作区」，顺手设成这一条；
  // 已有默认工作区时绝不替换。
  if (!store.global.defaultWorkspaceId) store.global.defaultWorkspaceId = id;

  if (dryRun) {
    return {
      registered: true,
      alreadyExisted: false,
      id,
      path: target,
      title,
      home: homeReal,
      storeFile,
      backupFile: null,
      dryRun: true,
      written: false,
    };
  }

  const backupFile = existsSync(storeFile) ? backupWorkspaceFile(storeFile, now) : null;
  writeWorkspaceStoreAtomic(storeFile, store);
  return {
    registered: true,
    alreadyExisted: false,
    id,
    path: target,
    title,
    home: homeReal,
    storeFile,
    backupFile,
    dryRun: false,
    written: true,
  };
}

/**
 * 桌面 `--deep` 冒烟「工作区未注册」的失败提示。
 *
 * 提示里的命令要能**整行复制直接执行**：`--path` 后面只能跟路径，中文括注必须换行并写成
 * shell 注释（`#`），否则复制整行会把「路径（真实桌面版加…）」当成路径参数，helper 直接报
 * `--path 不存在`（2026-11-28 复审 P2）。
 * @param {{ detail: string, workspaceReal: string }} options
 * @returns {string}
 */
export function unregisteredWorkspaceHint({ detail, workspaceReal }) {
  return (
    `${detail}；先把这个目录注册成桌面工作区（一次性）：\n` +
    `  node scripts/register-test-workspace.mjs --home <DSH_HOME> --path ${workspaceReal}\n` +
    "  # 真实桌面版（数据根 ~/.dsh）需再加 --allow-live；先退出桌面版再注册、注册完再启动\n" +
    "也可以在桌面「工作区 → 添加工作区」手动选择该目录；用 --sidebar-workspace 指定工作区标题"
  );
}
