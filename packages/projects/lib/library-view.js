// @ts-check
// **库视图**（`libraryView`）：把项目的「文件面 / 产物面 / 记忆面」收成一份只读视图。
//
// 为什么从 service.js 抽出来：这是一份纯读模型（只查 store + 宿主的文件服务），
// 里面有明确的**预算**（一次 libraryView 最多列多少目录，防 6000 次串行 RPC），
// 预算与取数策略必须一起读才看得懂；它与写入、审批、PR 流程无关。

import { artifactsDegradation, refFromArtifactRow, summarizeArtifactRefs } from "./library.js";
import { sessionListItems } from "./overview.js";
import {
  sessionCandidatesForProjectDir,
  sessionDirectCandidatesForProjectDir,
} from "./session-scope.js";

/** 发现现有会话的宿主列表查询：一次 Library/search 最多一次、整个 discovery 硬截止 2 秒、最多检查 500 行。 */
const LIBRARY_SESSION_LIST_TIMEOUT_MS = 2000;
const LIBRARY_SESSION_LIST_LIMIT = 500;

/**
 * 只在明确是签名/参数错误时才对老宿主尝试 `list(signal)`；超时、取消或其它错误绝不重试，
 * 避免把 signal 当 request 再打一次全量扫描。
 * @param {unknown} error
 * @returns {boolean}
 */
function isSessionListSignatureError(error) {
  const name = String(/** @type {any} */ (error)?.name ?? "");
  const code = String(/** @type {any} */ (error)?.code ?? "");
  const message = String(/** @type {any} */ (error)?.message ?? error ?? "");
  if (
    name === "AbortError" ||
    name === "TimeoutError" ||
    code === "ABORT_ERR" ||
    code === "ETIMEDOUT" ||
    code === "UND_ERR_ABORTED"
  )
    return false;
  if (/\b(aborted|abort error|timed out|timedout|timeout)\b/iu.test(`${name} ${code} ${message}`))
    return false;
  if (name === "TypeError" || code === "ERR_INVALID_ARG_TYPE") return true;
  return /invalid (argument|request)|expected .*object|must be .*object|requires .*signal|bad-request/iu.test(
    `${code} ${message}`,
  );
}

/**
 * 查宿主现有的会话摘要，找当前目录落在（或覆盖）项目目录的会话。惰性调用方在「某目录的现有候选
 * 都失败且预算仍允许」时才触发。
 * 只做**候选发现**——不创建/唤醒会话，不伪造 scope；每个候选仍由调用方用
 * `workspaceFiles.scopeOf(sessionId)` 解析授权根，再由 list/search 的宿主校验决定能否读取。
 * 服务缺失、失败、超时或响应形状未知时返回空候选；整个 discovery 用 Promise.race 硬截止 2 秒，
 * 即使宿主忽略 AbortSignal 也会按时返回。超过 500 条摘要时 `truncated: true` 如实暴露，不静默当完整。
 * @param {(name: string) => any} hostService
 * @returns {Promise<{ sessions: { sessionId: string, cwd: string }[], truncated: boolean }>}
 */
async function discoverHostSessionCwds(hostService) {
  const controller = hostService("sessionController");
  const empty = { sessions: [], truncated: false };
  if (!controller || typeof controller.list !== "function") return empty;
  /** @type {any} */
  let timer;
  const deadline = new Promise((resolve) => {
    timer = setTimeout(() => resolve(null), LIBRARY_SESSION_LIST_TIMEOUT_MS);
  });
  const work = (async () => {
    try {
      // 0.4 宿主的 typert 签名是 list(request, signal)。
      return await controller.list({}, AbortSignal.timeout(LIBRARY_SESSION_LIST_TIMEOUT_MS));
    } catch (firstError) {
      if (!isSessionListSignatureError(firstError)) return undefined;
      try {
        // 仅老宿主的 list(signal) 签名（第一个参数不是 request）；错误类型不明确时不重试。
        return await controller.list(AbortSignal.timeout(LIBRARY_SESSION_LIST_TIMEOUT_MS));
      } catch {
        return undefined;
      }
    }
  })();
  try {
    const response = await Promise.race([work, deadline]);
    if (response === null || response === undefined) return empty;
    const rows = sessionListItems(response);
    /** @type {{ sessionId: string, cwd: string }[]} */
    const out = [];
    let truncated = false;
    let checked = 0;
    for (const item of rows) {
      if (checked >= LIBRARY_SESSION_LIST_LIMIT) {
        truncated = true;
        break;
      }
      checked += 1;
      const sessionId = String(item?.sessionId ?? "");
      if (sessionId === "") continue;
      // 列表摘要可能带当前 workingDirectory 投影（会话可能移动过目录）；没有才退回 header cwd。
      const projected = item?.projections?.values?.workingDirectory;
      const cwd = String(
        typeof projected === "string" && projected !== "" ? projected : (item?.cwd ?? ""),
      );
      if (cwd !== "") out.push({ sessionId, cwd });
    }
    return { sessions: out, truncated };
  } catch {
    return empty;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * 宿主 workspaceFiles 的 scope 不覆盖目标目录（或没有可用会话）时，要给出可操作的
 * 「需要项目目录会话」提示，不能把授权问题伪装成文件系统错误。
 * @param {unknown} error
 */
function isWorkspaceScopeError(error) {
  const code = String(/** @type {any} */ (error)?.code ?? "");
  const message = String(/** @type {any} */ (error)?.message ?? error ?? "");
  return /outside[- ]the workspace|outside-workspace|host-not-authorized|workspace file scope unavailable/iu.test(
    `${code} ${message}`,
  );
}

/**
 * F33：按文件名搜索项目文件（`workspaceFiles.search` 只匹配名称与路径，不搜正文）。
 * 每个目录在预算内逐个尝试候选会话：worktree 线程的授权根可能不包含项目目录，需要退回协调者或普通线程。
 * @param {{ getStore: () => any, hostService: (name: string) => any }} input
 */
function createLibrarySearch(input) {
  const { getStore, hostService } = input;
  /**
   * @param {string} projectId @param {string} query
   */
  async function searchLibraryFiles(projectId, query) {
    const store = getStore();
    const project = store.getProject(String(projectId ?? ""));
    if (!project) throw new Error(`projects: unknown project ${projectId}`);
    const text = String(query ?? "").trim();
    const threads = store.listThreads(project.id);
    const fallbackSession =
      threads.find((/** @type {any} */ thread) => String(thread.sessionId ?? "") !== "")
        ?.sessionId ?? "";
    const dirs = Array.isArray(project.dirs) ? project.dirs.filter(Boolean) : [];
    if (dirs.length === 0) return { available: false, reason: "no-dir", query: text, matches: [] };
    const workspaceFiles = hostService("workspaceFiles");
    if (
      workspaceFiles === undefined ||
      typeof workspaceFiles.search !== "function" ||
      typeof workspaceFiles.scopeOf !== "function"
    )
      return { available: false, reason: "host-unavailable", query: text, matches: [] };
    if (text === "") return { available: true, reason: "", query: "", matches: [], nameOnly: true };
    /** @type {any[]} */
    const matches = [];
    /** @type {{ dir: string, reason: string, error: string }[]} */
    const skippedDirs = [];
    const budget = { left: 24, exhausted: false };
    const targetDirs = dirs.slice(0, 10);
    const dirsTotal = dirs.length;
    let searched = 0;
    let attempted = 0;
    let scopeFailures = 0;
    let nonScopeFailure = false;
    let lastError = "";
    const coordinator =
      typeof project.coordinatorSessionId === "string" ? project.coordinatorSessionId : "";
    let hostLookupDone = false;
    let hostLookupTruncated = false;
    /** @type {{ sessionId: string, cwd: string }[]} */
    let hostSessions = [];
    // 某目录的现有候选都失败且仍有预算时才查一次宿主会话列表（整个 search 最多一次）。
    const lookupHostSessions = async () => {
      if (hostLookupDone) return;
      hostLookupDone = true;
      const result = await discoverHostSessionCwds(hostService);
      hostSessions = result.sessions;
      hostLookupTruncated = result.truncated;
    };
    // 多目录项目逐个目录搜；授权根不覆盖该目录的会话记失败并换下一个候选。
    for (const [index, dir] of targetDirs.entries()) {
      // 协调者的 cwd 是项目主目录 dirs[0]：只给主目录传它，避免非主目录重复失败消耗预算。
      const dirCoordinator = index === 0 ? coordinator : "";
      // 第一阶段只试直接候选（协调者 + 非隔离精确线程）；全部失败后才惰性查 host，
      // 再把 host 候选放在旧兜底与其余 worktree 线程之前尝试，避免预算先被旧线程吃光。
      const directCandidates = sessionDirectCandidatesForProjectDir(
        threads,
        String(dir),
        dirCoordinator,
      );
      let candidates = directCandidates;
      let cursor = 0;
      let hostStageTried = false;
      let listed = false;
      let failure = "";
      let dirNonScope = false;
      let attempts = 0;
      let budgetStopped = false;
      const maxAttempts = Math.max(1, budget.left - (targetDirs.length - index - 1));
      while (true) {
        if (cursor >= candidates.length) {
          if (!hostStageTried) {
            if (attempts >= maxAttempts || budget.left <= 0) {
              budgetStopped = true;
              break;
            }
            hostStageTried = true;
            if (!hostLookupDone) await lookupHostSessions();
            candidates = sessionCandidatesForProjectDir(
              threads,
              String(dir),
              fallbackSession,
              dirCoordinator,
              hostSessions,
            );
            if (cursor >= candidates.length) break;
            continue;
          }
          break;
        }
        const sessionId = candidates[cursor++];
        if (String(sessionId) === "") continue;
        if (attempts >= maxAttempts) {
          budgetStopped = true;
          break;
        }
        if (budget.left <= 0) {
          budget.exhausted = true;
          budgetStopped = true;
          break;
        }
        attempts += 1;
        budget.left -= 1;
        try {
          attempted += 1;
          const signal = new AbortController().signal;
          const scope = await workspaceFiles.scopeOf(String(sessionId), signal);
          if (!scope) throw new Error("workspace file scope unavailable");
          const page = await workspaceFiles.search(
            scope,
            { path: String(dir) },
            {
              query: text,
              excludedPaths: [],
              includeHidden: true,
              respectGitignore: true,
            },
            signal,
          );
          listed = true;
          for (const match of Array.isArray(page?.matches) ? page.matches : []) {
            if (matches.length >= 50) break;
            matches.push({
              path: String(match?.path ?? ""),
              type: String(match?.type ?? "file"),
              dir: String(dir),
            });
          }
          break;
        } catch (error) {
          failure = String(error instanceof Error ? error.message : error).slice(0, 200);
          lastError = failure;
          if (isWorkspaceScopeError(error)) scopeFailures += 1;
          else {
            nonScopeFailure = true;
            dirNonScope = true;
          }
        }
        if (matches.length >= 50) break;
      }
      if (listed) searched += 1;
      else
        skippedDirs.push({
          dir: String(dir),
          reason: budgetStopped
            ? "budget-exhausted"
            : failure === "" || dirNonScope === false
              ? "no-session"
              : "search-failed",
          error: failure,
        });
      if (matches.length >= 50) break;
    }
    const partial = skippedDirs.length > 0 || searched < dirsTotal;
    if (searched === 0) {
      const budgetSkipped = skippedDirs.some((item) => item.reason === "budget-exhausted");
      return {
        available: false,
        reason:
          budgetSkipped && !nonScopeFailure
            ? "budget-exhausted"
            : attempted === 0 || (scopeFailures > 0 && !nonScopeFailure)
              ? "no-session"
              : "search-failed",
        query: text,
        matches: [],
        error: lastError,
        dirsTotal,
        skippedDirs,
        hostLookupTruncated,
      };
    }
    return {
      available: true,
      reason: "",
      query: text,
      matches,
      nameOnly: true,
      dirsSearched: searched,
      dirsTotal,
      partial,
      skippedDirs,
      hostLookupTruncated,
    };
  }
  return { searchLibraryFiles };
}

/**
 * F33 文件面：按目录列项目文件。每个目录先试协调者/非隔离精确线程，直接候选失败后
 * 才惰性查询一次 hostSessions，并把 host 候选放在旧兜底与其余 worktree 线程之前尝试。
 * @param {{
 *   threads: any[],
 *   sessionId: string,
 *   dirs: string[],
 *   coordinator: string,
 *   hostService: (name: string) => any,
 * }} input
 * @returns {Promise<any>}
 */
async function buildLibraryFiles(input) {
  const { threads, sessionId, dirs, coordinator, hostService } = input;
  let hostLookupDone = false;
  let hostLookupTruncated = false;
  /** @type {{ sessionId: string, cwd: string }[]} */
  let hostSessions = [];
  const lookupHostSessions = async () => {
    if (hostLookupDone) return;
    hostLookupDone = true;
    const result = await discoverHostSessionCwds(hostService);
    hostSessions = result.sessions;
    hostLookupTruncated = result.truncated;
  };

  // —— 文件面 ——
  /** @type {any[]} */
  const fileDirs = [];
  const files = {
    available: false,
    reason: "",
    sessionId: String(sessionId ?? ""),
    dirs: fileDirs,
    total: 0,
    partial: false,
    hostLookupTruncated: false,
  };
  /** 一个目录可能要换几个会话作用域才列得出内容（worktree 线程 vs 项目目录线程）。 */
  // 审查实测：空目录 × 10 目录 × 200 线程 × 3 路径能打出 6000 次串行 RPC（6.9s）。
  // 候选不硬截断（已回收 worktree 的记录无法仅凭 worktree 字段区分），改用每目录预算与
  // 整次 libraryView 总预算 16，并给后续目录预留至少一次尝试。
  const budget = { left: 16, exhausted: false };
  const listDirWithFallback = async (
    /** @type {string} */ dir,
    /** @type {number} */ maxAttempts,
    /** @type {string} */ dirCoordinator,
  ) => {
    // 直接候选（协调者 + 非隔离精确线程）先试；全部失败才查一次 hostSessions，
    // 并让 hostSessions 排在旧兜底与其余 worktree 线程之前。
    let candidates = sessionDirectCandidatesForProjectDir(threads, dir, dirCoordinator);
    let cursor = 0;
    let hostStageTried = false;
    /** @type {any} */
    let firstFailure = null;
    let nonScopeFailure = false;
    let attempts = 0;
    let budgetStopped = false;
    // DSH 0.4.0-rc.1 起 `location.path` 必须是绝对路径；绝对目录本身就是授权根的
    // 直接目标时，列出的是该目录的直接子项。
    const pathCandidates = [dir];
    for (const listPath of pathCandidates) {
      while (true) {
        if (cursor >= candidates.length) {
          if (!hostStageTried) {
            if (attempts >= maxAttempts || budget.left <= 0) {
              if (budget.left <= 0) budget.exhausted = true;
              budgetStopped = true;
              break;
            }
            hostStageTried = true;
            if (!hostLookupDone) await lookupHostSessions();
            candidates = sessionCandidatesForProjectDir(
              threads,
              dir,
              String(sessionId ?? ""),
              dirCoordinator,
              hostSessions,
            );
            if (cursor >= candidates.length) break;
            continue;
          }
          break;
        }
        const candidate = candidates[cursor++];
        if (String(candidate) === "") continue;
        if (attempts >= maxAttempts) {
          budgetStopped = true;
          break;
        }
        if (budget.left <= 0) {
          budget.exhausted = true;
          budgetStopped = true;
          break;
        }
        attempts += 1;
        budget.left -= 1;
        try {
          // 宿主方法签名是 (WorkspaceFileScope, WorkspaceLocation, signal)；scope 必须经
          // `scopeOf(sessionId)` 解析出授权根，不能自己拼 `{ sessionId, workspaceRoot }`。
          const signal = new AbortController().signal;
          const scope = await workspaceFiles.scopeOf(candidate, signal);
          if (!scope) throw new Error(`workspace file scope unavailable for session ${candidate}`);
          const page = await workspaceFiles.list(scope, { path: String(listPath) }, signal);
          const entriesOut = (Array.isArray(page?.entries) ? page.entries : [])
            .slice(0, 200)
            .map((/** @type {any} */ entry) => ({
              name: String(entry?.name ?? entry?.path ?? ""),
              path: String(entry?.path ?? entry?.name ?? ""),
              type: String(entry?.type ?? entry?.kind ?? "file"),
              size: Number(entry?.size ?? entry?.bytes ?? 0),
              updatedAt: Number(entry?.updatedAt ?? entry?.mtimeMs ?? 0) || null,
            }));
          const result = {
            dir,
            listedPath: listPath,
            ok: true,
            truncated: page?.truncated === true,
            entries: entriesOut,
          };
          // 只要是已授权且成功的列表就接受（空目录也是有效结果），不能拿前一个候选的失败覆盖它。
          return result;
        } catch (error) {
          if (!isWorkspaceScopeError(error)) nonScopeFailure = true;
          firstFailure = firstFailure ?? {
            dir,
            listedPath: listPath,
            ok: false,
            truncated: false,
            entries: [],
            error: String(error instanceof Error ? error.message : error).slice(0, 200),
          };
        }
      }
    }
    if (firstFailure) {
      if (budgetStopped) firstFailure.reason = "budget-exhausted";
      else if (nonScopeFailure === false) firstFailure.reason = "no-session";
      return firstFailure;
    }
    return {
      dir,
      listedPath: dir,
      ok: false,
      truncated: false,
      entries: [],
      reason: budgetStopped ? "budget-exhausted" : "no-session",
    };
  };
  const workspaceFiles = hostService("workspaceFiles");
  if (dirs.length === 0) files.reason = "no-dir";
  else if (
    workspaceFiles === undefined ||
    typeof workspaceFiles.list !== "function" ||
    typeof workspaceFiles.scopeOf !== "function"
  )
    files.reason = "host-unavailable";
  else {
    files.available = true;
    for (const [index, dir] of dirs.entries()) {
      if (budget.left <= 0) {
        budget.exhausted = true;
        break;
      }
      // 给后面的目录至少留一次尝试，避免前面的目录用多个候选把预算吃光。
      const remainingDirs = dirs.length - index - 1;
      const dirCoordinator = index === 0 ? coordinator : "";
      const listed = await listDirWithFallback(
        dir,
        Math.max(1, budget.left - remainingDirs),
        dirCoordinator,
      );
      files.dirs.push(listed);
      files.total += listed.entries.length;
    }
    files.partial =
      budget.exhausted === true ||
      files.dirs.some(
        (/** @type {any} */ entry) => entry.ok === false && entry.reason === "budget-exhausted",
      );
    if (
      files.partial !== true &&
      files.dirs.length > 0 &&
      files.dirs.every(
        (/** @type {any} */ entry) => entry.ok === false && entry.reason === "no-session",
      )
    ) {
      files.available = false;
      files.reason = "no-session";
    }
    files.hostLookupTruncated = hostLookupTruncated;
  }

  return files;
}

/**
 * @param {{
 *   getStore: () => any,
 *   hostService: (name: string) => any,
 * }} input
 */
export function createLibraryView(input) {
  const { getStore, hostService } = input;

  /**
   * F33：Library 视图 = 文件面（宿主 `workspaceFiles`）+ 产物面（artifacts 或我们自存的映射）。
   *
   * 事实边界（DSH 0.4.0-rc.1）：
   *  - `workspaceFiles.scopeOf(sessionId)` 从会话解析授权根；没有会话/作用域就没有文件面（明说，不装空）；
   *  - `search` 只搜**文件名/路径**，不搜正文——UI 必须写「按文件名搜索」；
   *  - 多目录 = 逐个以绝对路径 `{ path: dir }` 调 `workspaceFiles.list(scope, location, signal)`；
   *  - artifacts 未装 / 契约不在已验证范围内 → `available:false` + reason，**不能**显示「没有产物」。
   * @param {string} projectId
   */
  async function libraryView(projectId) {
    const store = getStore();
    const project = store.getProject(String(projectId ?? ""));
    if (!project) throw new Error(`projects: unknown project ${projectId}`);
    const refs = store.listArtifactRefs(project.id);
    const threads = store.listThreads(project.id);
    const sessionId =
      threads.find((/** @type {any} */ thread) => String(thread.sessionId ?? "") !== "")
        ?.sessionId ??
      (typeof project.coordinatorSessionId === "string" ? project.coordinatorSessionId : "") ??
      "";
    const dirs = Array.isArray(project.dirs) ? project.dirs.filter(Boolean) : [];
    const coordinator =
      typeof project.coordinatorSessionId === "string" ? project.coordinatorSessionId : "";
    const files = await buildLibraryFiles({
      threads,
      sessionId: String(sessionId ?? ""),
      dirs,
      coordinator,
      hostService,
    });

    // —— 产物面 ——
    /** @type {any[]} */
    const artifactRows = [];
    const artifacts = {
      available: false,
      reason: "",
      contract: "",
      hasMore: false,
      rows: artifactRows,
      summary: { count: 0, bytes: 0 },
      stored: refs,
      storedSummary: summarizeArtifactRefs(refs),
    };
    const service = hostService("artifacts");
    if (typeof service?.list !== "function") {
      artifacts.reason = "artifacts-not-installed";
    } else {
      try {
        const version = await service.version();
        artifacts.contract = version?.ok === false ? "" : String(version?.contract ?? "");
        artifacts.reason = artifactsDegradation({
          installed: true,
          contract: artifacts.contract,
        }).reason;
      } catch {
        artifacts.reason = "artifacts-version-unavailable";
      }
      if (!artifacts.reason) {
        try {
          // 只读项目范围的第一页。artifacts/3 的 summary 只覆盖返回的行；下方合并本地引用后重算。
          const page = await service.list({ projectId: project.id });
          if (page?.contract !== undefined && page.contract !== artifacts.contract) {
            artifacts.reason = "artifacts-contract-mismatch";
          } else if (page?.ok === false || !Array.isArray(page?.artifacts)) {
            artifacts.reason = "artifacts-list-failed";
          } else {
            artifacts.rows = page.artifacts
              .map((/** @type {any} */ row) => refFromArtifactRow(row))
              .filter(Boolean);
            artifacts.available = true;
            artifacts.hasMore = page.hasMore === true;
          }
        } catch {
          artifacts.reason = "artifacts-list-failed";
        }
      }
    }
    // 产物面合并：服务在线时以服务行为准，再用自存映射补齐旧产物；离线时只给映射（UI 降级只列文件面）。
    if (artifacts.available) {
      // artifacts 服务返回的行没有我们记的 `at`；用自存引用把时间补回去（否则 UI 只能显示"时间未知"）
      const refById = new Map(refs.map((/** @type {any} */ ref) => [ref.id, ref]));
      artifacts.rows = artifacts.rows.map((/** @type {any} */ row) => {
        const ref = refById.get(row.id);
        if (!ref) return row;
        const atMs = ref.at ? Date.parse(ref.at) : Number.NaN;
        return {
          ...row,
          at: row.at ?? ref.at ?? null,
          updatedAt: row.updatedAt ?? (Number.isFinite(atMs) ? atMs : null),
        };
      });
      const seen = new Set(artifacts.rows.map((/** @type {any} */ row) => row.id));
      for (const ref of refs) {
        if (!seen.has(ref.id)) artifacts.rows.push(ref);
      }
      artifacts.summary = {
        count: artifacts.rows.length,
        bytes: artifacts.rows.reduce(
          (/** @type {number} */ sum, /** @type {any} */ row) => sum + Number(row.bytes ?? 0),
          0,
        ),
      };
    }
    return { projectId: project.id, files, artifacts };
  }

  return { libraryView, ...createLibrarySearch(input) };
}
