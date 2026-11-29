// @ts-check
// **PR 轮询的一次性遍历**：按项目 → 按仓库分组跑 `gh pr list`，把 CI 状态写回线程。
//
// 为什么从 service.js 抽出来：这是「一次遍历」的纯编排（轮询节奏、定时器、开关都在 service），
// 判定用的纯函数在 `pr-poll.js`，落库在 store。抽出来之后这段循环可以对着假 store/假 gh 直接跑。
//
// 安全约定：按**仓库**分组轮询（PR 号只在仓库内唯一，多目录项目不能拿一个仓库的列表更新另一个仓库的线程）。

import { pickRepoRoot } from "./autopr.js";
import {
  nextPollDelay,
  PR_LIST_FIELDS,
  parsePrList,
  planThreadPatches,
  shouldPollProject,
} from "./pr-poll.js";

/**
 * @param {{
 *   getStore: () => any,
 *   pollState: { inFlight: boolean, running: boolean, lastAt: number, lastResult: any, failures: number, lastFailure: string },
 *   runGh: (args: string[], cwd: string) => Promise<{ code: number, stdout: string, stderr: string }>,
 * }} input
 */
export function createPrPollRunner(input) {
  const { getStore, pollState, runGh } = input;

  /**
   * F21：轮询一轮所有项目的开放 PR（`gh pr list --json …`）。
   * 默认档：只对有开放 PR 的项目、30–90s 退避、连续失败退避、应用关闭即停。
   */
  async function pollPrs() {
    if (pollState.inFlight) return { skipped: true, reason: "in-flight", projects: [] };
    pollState.inFlight = true;
    try {
      const store = getStore();
      /** @type {Array<{ projectId: string, name: string, polled: boolean, reason: string, openPrs: number, rows: any[], patches: number }>} */
      const projects = [];
      for (const project of store.listProjects()) {
        if (project.state !== "active") continue;
        const threads = store.listThreads(project.id);
        const verdict = shouldPollProject({
          prTier: project.policy?.pr?.tier ?? "draft",
          threads,
        });
        if (!verdict.poll) {
          projects.push({
            projectId: project.id,
            name: project.name,
            polled: false,
            reason: verdict.reason,
            openPrs: verdict.openPrs,
            rows: [],
            patches: 0,
          });
          continue;
        }
        // 按仓库分组轮询：PR 号只在仓库内唯一，一个项目多目录时不能拿一个仓库的
        // `gh pr list` 去更新另一仓库线程的 CI 状态（复审 P2）。
        /** @type {Map<string, any[]>} */
        const groups = new Map();
        for (const thread of threads) {
          const root = pickRepoRoot({
            worktree: thread.worktree,
            dir: thread.dir,
            dirs: project.dirs,
          });
          if (root === "") continue;
          const list = groups.get(root) ?? [];
          list.push(thread);
          groups.set(root, list);
        }
        if (groups.size === 0) {
          projects.push({
            projectId: project.id,
            name: project.name,
            polled: false,
            reason: "no-dir",
            openPrs: verdict.openPrs,
            rows: [],
            patches: 0,
          });
          continue;
        }
        let polledAny = false;
        let failureReason = "";
        /** @type {any[]} */
        const allRows = [];
        let totalPatches = 0;
        for (const [repoRoot, groupThreads] of groups) {
          const gh = await runGh(
            ["pr", "list", "--json", PR_LIST_FIELDS, "--limit", "30"],
            repoRoot,
          );
          const parsed =
            gh.code === 0 ? parsePrList(gh.stdout) : { ok: false, rows: [], reason: "gh-failed" };
          if (!parsed.ok) {
            failureReason = parsed.reason;
            continue;
          }
          polledAny = true;
          allRows.push(...parsed.rows);
          const patches = planThreadPatches({ threads: groupThreads }, parsed.rows);
          for (const patch of patches) {
            try {
              store.setThreadCi(patch.sessionId, patch);
            } catch {
              /* 线程可能在轮询期间被移除 */
            }
          }
          totalPatches += patches.length;
        }
        if (!polledAny) {
          if (pollState.lastFailure !== failureReason) {
            store.appendAudit({
              action: "pr/poll-failed",
              projectId: project.id,
              reason: failureReason,
            });
            pollState.lastFailure = failureReason;
            store.save();
          }
          projects.push({
            projectId: project.id,
            name: project.name,
            polled: false,
            reason: failureReason,
            openPrs: verdict.openPrs,
            rows: [],
            patches: 0,
          });
          continue;
        }
        if (totalPatches > 0) {
          store.appendAudit({
            action: "pr/polled",
            projectId: project.id,
            openPrs: verdict.openPrs,
            changed: totalPatches,
          });
          store.save();
        }
        projects.push({
          projectId: project.id,
          name: project.name,
          polled: true,
          reason: "",
          openPrs: verdict.openPrs,
          rows: allRows,
          patches: totalPatches,
        });
      }
      const anyPolled = projects.some((item) => item.polled);
      pollState.failures = anyPolled ? 0 : pollState.failures + 1;
      pollState.lastAt = Date.now();
      const result = {
        at: pollState.lastAt,
        projects,
        nextDelayMs: nextPollDelay({ failures: pollState.failures }),
      };
      pollState.lastResult = result;
      if (anyPolled) pollState.lastFailure = "";
      // 不在这里无条件 store.save()：每 30–90s 全量重写且挤审计，改动已在 patron 分支里落盘
      return result;
    } finally {
      pollState.inFlight = false;
    }
  }

  return { pollPrs };
}
