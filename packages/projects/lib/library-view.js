// @ts-check
// **库视图**（`libraryView`）：把项目的「文件面 / 产物面 / 记忆面」收成一份只读视图。
//
// 为什么从 service.js 抽出来：这是一份纯读模型（只查 store + 宿主的文件服务），
// 里面有明确的**预算**（一次 libraryView 最多列多少目录，防 6000 次串行 RPC），
// 预算与取数策略必须一起读才看得懂；它与写入、审批、PR 流程无关。

import { artifactsDegradation, refFromArtifactRow, summarizeArtifactRefs } from "./library.js";
import { sessionCandidatesForProjectDir } from "./session-scope.js";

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
    // 多目录项目逐个目录搜；授权根不覆盖该目录的会话记失败并换下一个候选。
    for (const [index, dir] of targetDirs.entries()) {
      const candidates = sessionCandidatesForProjectDir(
        threads,
        String(dir),
        fallbackSession,
        coordinator,
      );
      let listed = false;
      let failure = "";
      let dirNonScope = false;
      let attempts = 0;
      const maxAttempts = Math.max(1, budget.left - (targetDirs.length - index - 1));
      for (const sessionId of candidates) {
        if (String(sessionId) === "") continue;
        if (attempts >= maxAttempts) break;
        if (budget.left <= 0) {
          budget.exhausted = true;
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
          reason: failure === "" || dirNonScope === false ? "no-session" : "search-failed",
          error: failure,
        });
      if (matches.length >= 50) break;
    }
    const partial = skippedDirs.length > 0 || searched < dirsTotal;
    if (searched === 0) {
      return {
        available: false,
        reason:
          attempted === 0 || (scopeFailures > 0 && !nonScopeFailure)
            ? "no-session"
            : "search-failed",
        query: text,
        matches: [],
        error: lastError,
        dirsTotal,
        skippedDirs,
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
    };
  }
  return { searchLibraryFiles };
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
    };
    /** 一个目录可能要换几个会话作用域才列得出内容（worktree 线程 vs 项目目录线程）。 */
    // 审查实测：空目录 × 10 目录 × 200 线程 × 3 路径能打出 6000 次串行 RPC（6.9s）。
    // 候选不硬截断（已回收 worktree 的记录无法仅凭 worktree 字段区分），改用每目录预算与
    // 整次 libraryView 总预算 16，并给后续目录预留至少一次尝试。
    const budget = { left: 16, exhausted: false };
    const listDirWithFallback = async (
      /** @type {string} */ dir,
      /** @type {number} */ maxAttempts,
    ) => {
      const candidates = sessionCandidatesForProjectDir(
        threads,
        dir,
        String(sessionId ?? ""),
        typeof project.coordinatorSessionId === "string" ? project.coordinatorSessionId : "",
      );
      /** @type {any} */
      let firstFailure = null;
      let nonScopeFailure = false;
      let attempts = 0;
      // DSH 0.4.0-rc.1 起 `location.path` 必须是绝对路径；绝对目录本身就是授权根的
      // 直接目标时，列出的是该目录的直接子项。
      const pathCandidates = [dir];
      for (const listPath of pathCandidates) {
        for (const candidate of candidates) {
          if (attempts >= maxAttempts) break;
          if (budget.left <= 0) {
            budget.exhausted = true;
            break;
          }
          attempts += 1;
          budget.left -= 1;
          try {
            // 宿主方法签名是 (WorkspaceFileScope, WorkspaceLocation, signal)；scope 必须经
            // `scopeOf(sessionId)` 解析出授权根，不能自己拼 `{ sessionId, workspaceRoot }`。
            const signal = new AbortController().signal;
            const scope = await workspaceFiles.scopeOf(candidate, signal);
            if (!scope)
              throw new Error(`workspace file scope unavailable for session ${candidate}`);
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
      if (firstFailure && nonScopeFailure === false) firstFailure.reason = "no-session";
      return firstFailure ?? { dir, ok: true, truncated: false, entries: [] };
    };
    const workspaceFiles = hostService("workspaceFiles");
    if (dirs.length === 0) files.reason = "no-dir";
    else if (String(sessionId ?? "") === "") files.reason = "no-session";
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
        const listed = await listDirWithFallback(dir, Math.max(1, budget.left - remainingDirs));
        files.dirs.push(listed);
        files.total += listed.entries.length;
      }
      files.partial = budget.exhausted === true;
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
    }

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
