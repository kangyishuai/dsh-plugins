// @ts-check
// **分支/worktree 清理**：合并之后回收「我们自己的」分支。
//
// 为什么从 service.js 抽出来：这是一串**破坏性但可逆性极差**的判定（ADR 0002），
// 每一道闸都要能单独读：线程是否在跑 → 分支是否我们的 → 是否已合并 → 有没有未推送提交 →
// worktree 是否干净。默认 dry-run、真删要显式 confirm，worktree 默认保留（git status 干净
// 不代表没有 ignored 文件）。它对 service 的依赖只有三项：取 store、线程实时状态、线程忙判定。

import { planDeleteBranch, shouldDeleteBranch } from "./worktree.js";

/**
 * @param {{
 *   getStore: () => any,
 *   liveSessionFacts: (force: boolean, sessionIds: string[]) => Promise<any>,
 *   isThreadBusy: (thread: any, states: Map<string, any>, sessionId: string) => boolean,
 *   runGit: (args: string[], cwd: string) => Promise<{ code: number, stdout: string, stderr: string }>,
 * }} input
 */
export function createBranchCleanup(input) {
  const { getStore, liveSessionFacts, isThreadBusy, runGit } = input;

  /**
   * 分支生命周期清理（规格 §7.7.5）。三条判据全部满足才删，且只用 `git branch -d`。
   * 默认 dry-run；真删需 `confirm: true`。worktree 默认**只报告不删**：
   * 需要调用方显式 `removeWorktrees: true`，且确认里面没有任何（含 ignored）文件。
   * @param {string} projectId
   * @param {{ dryRun?: boolean, confirm?: boolean, removeWorktrees?: boolean }} [options]
   */
  async function cleanupBranches(projectId, options) {
    const store = getStore();
    const project = store.getProject(projectId);
    if (!project) throw new Error(`projects: unknown project ${projectId}`);
    const dryRun = options?.dryRun !== false;
    // ADR 0002：真删必须显式 confirm。以前 worktree 移除只看 dryRun，没 confirm 也真删，
    // 返回值却写 dryRun:true（复审 P1：契约与审计都不成立）。
    const willDelete = dryRun === false && options?.confirm === true;
    const repoRoot = Array.isArray(project.dirs) ? String(project.dirs[0] ?? "") : "";
    /** @type {any[]} */
    const candidates = [];
    const threads = store.listThreads(projectId);
    const live = await liveSessionFacts(
      false,
      threads.map((/** @type {any} */ thread) => String(thread.sessionId ?? "")).filter(Boolean),
    );
    for (const thread of threads) {
      const branch = typeof thread.branch === "string" ? thread.branch : "";
      if (branch === "") continue;
      // 在跑/等你的线程：worktree 就是它的工作目录，删了会打断 agent（审查实测）
      if (isThreadBusy(thread, live.states, String(thread?.sessionId ?? ""))) {
        candidates.push({ branch, ok: false, reason: "thread-busy" });
        continue;
      }
      // ① 必须是我们的分支且与记录一致
      const ours = branch.startsWith("dsh/") && branch === thread.branch;
      if (!ours) {
        candidates.push({ branch, ok: false, reason: "branch-not-ours" });
        continue;
      }
      if (repoRoot === "") {
        candidates.push({ branch, ok: false, reason: "no-repo" });
        continue;
      }
      const current = await runGit(["rev-parse", "--abbrev-ref", "HEAD"], repoRoot);
      if (String(current.stdout ?? "").trim() === branch) {
        candidates.push({ branch, ok: false, reason: "current-branch" });
        continue;
      }
      // ② 合并结果：记录里有 mergedAt，或远端确实已合并到 HEAD
      let merged = typeof thread.mergedAt === "string" && thread.mergedAt !== "";
      if (!merged) {
        const mergedIntoHead = await runGit(
          ["merge-base", "--is-ancestor", branch, "HEAD"],
          repoRoot,
        );
        merged = mergedIntoHead.code === 0;
      }
      // ③ 没有未推送提交
      const unpushed = await runGit(
        ["rev-list", "--count", branch, "--not", "--remotes"],
        repoRoot,
      );
      const verdict = shouldDeleteBranch({
        branch,
        threadBranch: thread.branch,
        merged,
        unpushedCommits:
          unpushed.code === 0 ? Number(String(unpushed.stdout).trim() || "0") : Number.NaN,
      });
      const worktree = typeof thread.worktree === "string" ? thread.worktree : "";
      if (!verdict.ok) {
        candidates.push({ branch, ok: false, reason: verdict.reason });
        continue;
      }
      // ④ worktree 默认**保留**：git 的 status 干净不代表没有 ignored 文件（.env / 模型缓存），
      // 删掉是不可逆的。只有调用方显式 removeWorktrees:true 且确认没有 ignored 文件才删。
      if (worktree !== "") {
        if (options?.removeWorktrees !== true) {
          candidates.push({ branch, ok: false, reason: "worktree-kept" });
          continue;
        }
        const status = await runGit(["status", "--porcelain", "--ignored"], worktree);
        const dirty = status.code !== 0 || String(status.stdout ?? "").trim() !== "";
        if (dirty) {
          candidates.push({ branch, ok: false, reason: "worktree-not-empty" });
          continue;
        }
        if (!willDelete) {
          candidates.push({ branch, ok: false, reason: "confirm-required" });
          continue;
        }
        const removed = await runGit(["worktree", "remove", worktree], repoRoot);
        if (removed.code !== 0) {
          candidates.push({ branch, ok: false, reason: "worktree-remove-failed" });
          continue;
        }
        store.setThreadWorktree(thread.sessionId, { worktree: null });
        store.appendAudit({
          action: "worktree/removed",
          projectId,
          branch,
          worktree,
        });
        store.save();
      }
      candidates.push({ branch, ok: verdict.ok, reason: verdict.reason });
    }

    if (dryRun || options?.confirm !== true) {
      return { ok: true, dryRun: true, candidates, deleted: [] };
    }

    /** @type {string[]} */
    const deleted = [];
    for (const item of candidates) {
      if (!item.ok) continue;
      const removed = await runGit(planDeleteBranch(item.branch), repoRoot);
      if (removed.code === 0) {
        deleted.push(item.branch);
        store.appendAudit({ action: "branch/deleted", projectId, branch: item.branch });
      } else {
        store.appendAudit({
          action: "branch/kept",
          projectId,
          branch: item.branch,
          reason: String(removed.stderr).split("\n")[0].slice(0, 160) || "delete-failed",
        });
      }
    }
    store.save();
    return { ok: true, dryRun: false, candidates, deleted };
  }

  return { cleanupBranches };
}
