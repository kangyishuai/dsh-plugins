// @ts-check
// **库视图**（`libraryView`）：把项目的「文件面 / 产物面 / 记忆面」收成一份只读视图。
//
// 为什么从 service.js 抽出来：这是一份纯读模型（只查 store + 宿主的文件服务），
// 里面有明确的**预算**（一次 libraryView 最多列多少目录，防 6000 次串行 RPC），
// 预算与取数策略必须一起读才看得懂；它与写入、审批、PR 流程无关。

import { artifactsDegradation, refFromArtifactRow, summarizeArtifactRefs } from "./library.js";
import { sessionForProjectDir } from "./session-scope.js";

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
   * 事实边界（docs/runtime 0.2.2-rc.5 §13）：
   *  - `workspaceFiles` 的 scope 是 `{sessionId, workspaceRoot}`：没有会话就没有文件面（明说，不装空）；
   *  - `search` 只搜**文件名/路径**，不搜正文——UI 必须写「按文件名搜索」；
   *  - 多目录 = 多个 workspaceRoot，逐个 list；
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
    // 收敛为「首选会话 + 1 个兜底 + 2 个 path」，并给整次 libraryView 一个总预算。
    const budget = { left: 8, exhausted: false };
    const listDirWithFallback = async (/** @type {string} */ dir) => {
      const candidates = [];
      const preferred = sessionForProjectDir(threads, dir, String(sessionId ?? ""));
      if (preferred !== "") candidates.push(preferred);
      for (const thread of threads) {
        const candidate = String(thread?.sessionId ?? "");
        if (candidate !== "" && !candidates.includes(candidate)) candidates.push(candidate);
        if (candidates.length >= 2) break;
      }
      const coordinator =
        typeof project.coordinatorSessionId === "string" ? project.coordinatorSessionId : "";
      if (candidates.length < 2 && coordinator !== "" && !candidates.includes(coordinator)) {
        candidates.push(coordinator);
      }
      /** @type {any} */
      let fallbackResult = null;
      // 宿主 `list` 的 path 是「workspace 内路径」：实测空串会返回空列表，
      // 用 "." 表示根才列得出直接子项；绝对路径作为最后兜底（同为 root 时应被接受）。
      const pathCandidates = [".", dir];
      for (const listPath of pathCandidates) {
        for (const candidate of candidates) {
          if (budget.left <= 0) {
            budget.exhausted = true;
            break;
          }
          budget.left -= 1;
          try {
            // 宿主 Remote 的签名是 (scope, path, signal)：漏传 signal 会在实现里
            // `signal.throwIfAborted()` 直接抛，表现为「列不出任何文件」而不是报错。
            const page = await workspaceFiles.list(
              { sessionId: candidate, workspaceRoot: dir },
              listPath,
              new AbortController().signal,
            );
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
            if (entriesOut.length > 0) return result;
            fallbackResult = fallbackResult ?? result;
          } catch (error) {
            fallbackResult = fallbackResult ?? {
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
      return fallbackResult ?? { dir, ok: true, truncated: false, entries: [] };
    };
    const workspaceFiles = hostService("workspaceFiles");
    if (dirs.length === 0) files.reason = "no-dir";
    else if (String(sessionId ?? "") === "") files.reason = "no-session";
    else if (workspaceFiles === undefined || typeof workspaceFiles.list !== "function")
      files.reason = "host-unavailable";
    else {
      files.available = true;
      for (const dir of dirs) {
        if (budget.left <= 0) {
          budget.exhausted = true;
          break;
        }
        const listed = await listDirWithFallback(dir);
        files.dirs.push(listed);
        files.total += listed.entries.length;
      }
      files.partial = budget.exhausted === true;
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

  return { libraryView };
}
