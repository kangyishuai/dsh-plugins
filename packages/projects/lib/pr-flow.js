// @ts-check
// **PR 生命周期**：开 PR / 合并 PR 的编排（决策 → 执行 → 写回线程状态）。
//
// 为什么从 service.js 抽出来：这两个动作是「改远端、不可逆」的入口，判定链（档位决策、
// 保护分支、审批队列、危险开关）很长，但它对 service 的依赖只有三样：
// 取 store、等宿主服务就绪、拿最近一条消息（作为 PR 描述兜底）。抽出来之后 service 只转调。

import {
  buildPrText,
  canMergePr,
  nextPrAction,
  parsePrNumber,
  pickRepoRoot,
  planHttpsPush,
  planMergeSteps,
  planPrCreate,
} from "./autopr.js";
import { allowedMergeMethodsFromRepo, assessMergePr, parseRepoFromRemote } from "./executor.js";

/**
 * @param {{
 *   host: {
 *     requireStore: () => any,
 *     waitServices: () => Promise<void>,
 *     lastMessageOf: (sessionId: string) => string | undefined,
 *   },
 *   runGit: (args: string[], cwd: string) => Promise<{code: number, stdout: string, stderr: string}>,
 *   runGh: (args: string[], cwd: string) => Promise<{code: number, stdout: string, stderr: string}>,
 * }} input
 */
export function createPrFlow(input) {
  const { host, runGit, runGh } = input;

  /**
   * 按档位给一个线程开 PR：推分支 →（需要时）gh pr create → 记录 PR 号与审计。
   * 档位 off 时什么都不做。gh 缺失/失败只降级并写审计，不重试到天荒地老。
   * @param {string} projectId
   * @param {string} sessionId
   * @param {{ tier?: string, base?: string, repo?: string, ciState?: string }} [options]
   */
  async function openPr(projectId, sessionId, options) {
    await host.waitServices();
    const store = host.requireStore();
    const project = store.getProject(projectId);
    if (!project) throw new Error(`projects: unknown project ${projectId}`);
    const thread = store
      .listThreads(projectId)
      .find((/** @type {any} */ item) => item.sessionId === sessionId);
    if (!thread) throw new Error(`projects: unknown thread ${sessionId}`);

    const tier = String(options?.tier ?? "off");

    // 线程上没有 commits 字段：直接数（base..branch），否则任何线程都会被判成"没有提交"。
    // 多目录项目要用线程 worktree（与 prOverview/mergePr 同一口径，审查实测 dirs[0] 会误报 no-commits）
    const repoRoot = pickRepoRoot({
      worktree: thread.worktree,
      dir: thread.dir,
      dirs: project.dirs,
    });
    let commits = Number(thread.commits ?? 0);
    if (repoRoot !== "" && typeof thread.branch === "string" && thread.branch !== "") {
      const base = String(options?.base ?? "HEAD");
      const counted = await runGit(["rev-list", "--count", `${base}..${thread.branch}`], repoRoot);
      if (counted.code === 0) commits = Number(String(counted.stdout).trim() || "0");
    }

    const decision = nextPrAction({
      tier,
      thread: {
        branch: thread.branch ?? null,
        prNumber: thread.prNumber ?? null,
        commits,
        attempts: Number(thread.prAttempts ?? 0),
        // AUD-PROJ-05：以前这里只认调用方传的 ciState，而 UI 调 createPr 不传 →
        // auto-merge 档在 PR 已存在后**恒为 wait-ci**，merge 决策永远产生不出来。
        // 线程记录里的 ciState 是 PR 轮询写回的权威值，这里补上。
        ciState: options?.ciState ?? thread.ciState ?? undefined,
      },
    });

    // AUD-PROJ-05：auto-merge 档的 `merge` 决策**以前没有任何消费者**：落到后面继续
    // 「push + gh pr create」（已存在 PR 时等于重复开 PR）。合并是不可逆动作，只能走
    // 审批队列 → 执行器（危险开关 + 人工批准 + 归属校验都在那条路径上）。
    if (decision.action === "merge") {
      const prNumber = Number(thread.prNumber ?? 0);
      if (!Number.isInteger(prNumber) || prNumber <= 0) {
        store.appendAudit({
          action: "pr/merge-blocked",
          projectId,
          sessionId,
          reason: "no-pr",
        });
        store.save();
        return { opened: false, decision, reason: "no-pr" };
      }
      if (project.policy?.danger?.autoMerge !== true) {
        // 档位是 auto-merge，但危险开关没开：如实说清「要开哪个开关」，不假装已经排了审批。
        store.appendAudit({
          action: "pr/merge-blocked",
          projectId,
          sessionId,
          prNumber,
          reason: "danger-off",
        });
        store.save();
        return { opened: false, decision, reason: "merge/danger-off", prNumber };
      }
      const pending = store
        .listApprovals(projectId)
        .find(
          (/** @type {any} */ item) =>
            item?.action === "merge" &&
            item?.status === "pending" &&
            Number(item?.args?.prNumber) === prNumber,
        );
      if (pending) {
        store.appendAudit({
          action: "pr/merge-pending",
          projectId,
          sessionId,
          prNumber,
          requestId: pending.requestId,
        });
        store.save();
        return {
          opened: false,
          decision,
          reason: "merge/awaiting-approval",
          prNumber,
          approval: { requestId: pending.requestId, reused: true },
        };
      }
      const created = store.appendApproval({
        projectId,
        action: "merge",
        args: { prNumber },
        reason: `auto-merge 档：CI 通过，申请合并 PR #${prNumber}`,
      });
      store.appendAudit({
        action: "approval/requested",
        projectId,
        requestId: created.requestId,
        dangerAction: "merge",
        prNumber,
        source: "pr-tier-auto-merge",
      });
      store.save();
      return {
        opened: false,
        decision,
        reason: "merge/awaiting-approval",
        prNumber,
        approval: { requestId: created.requestId },
      };
    }

    if (
      decision.action === "none" ||
      decision.action === "give-up" ||
      decision.action === "wait-ci"
    ) {
      store.appendAudit({
        action: "pr/decided",
        projectId,
        sessionId,
        decision: decision.action,
        reason: decision.reason,
      });
      store.save();
      return { opened: false, decision };
    }
    if (decision.action === "update") {
      store.appendAudit({
        action: "pr/decided",
        projectId,
        sessionId,
        decision: "update",
        prNumber: thread.prNumber,
      });
      store.save();
      return { opened: false, decision, prNumber: thread.prNumber ?? null };
    }

    const draft = decision.action === "open-draft";
    const text = buildPrText({
      projectName: project.name,
      task: host.lastMessageOf(sessionId) ?? project.goal ?? "",
      sessionId,
      branch: thread.branch ?? "",
    });
    const planned = planPrCreate({
      title: text.title,
      body: text.body,
      branch: String(thread.branch ?? ""),
      base: options?.base,
      repo: options?.repo,
      draft,
    });
    if ("error" in planned) {
      store.appendAudit({ action: "pr/failed", projectId, sessionId, reason: planned.error });
      store.save();
      return { opened: false, decision, reason: planned.error };
    }

    // 先推分支（worktree 内），再开 PR
    const worktree =
      typeof thread.worktree === "string" && thread.worktree !== "" ? thread.worktree : "";
    /** @type {{ code: number, stdout: string, stderr: string } | null} */
    let pushedHttps = null;
    if (worktree !== "") {
      const pushed = await runGit(["push", "-u", "origin", String(thread.branch)], worktree);
      // 兜底：宿主进程里 `git push origin` 可能拿不到 osxkeychain/SSH 凭据（真机踩到——
      // 同一命令在用户 shell 里成功、在宿主里失败）。gh CLI 在宿主环境里可用（GH_TOKEN），
      // 所以用它的 credential helper 走 https 再推一次；两条都失败才如实报 push-failed。
      if (pushed.code !== 0) {
        const repoUrl = await runGh(["repo", "view", "--json", "url", "--jq", ".url"], worktree);
        const httpsUrl = String(repoUrl.stdout ?? "").trim();
        if (repoUrl.code === 0 && httpsUrl !== "") {
          const plannedPush = planHttpsPush({ url: httpsUrl, branch: String(thread.branch) });
          if (!("error" in plannedPush)) {
            pushedHttps = await runGit(plannedPush.argv, worktree);
          }
        }
      }
      if (pushed.code !== 0 && (pushedHttps === null || pushedHttps.code !== 0)) {
        store.appendAudit({
          action: "pr/failed",
          projectId,
          sessionId,
          reason: "push-failed",
          // 把 stderr 首行带上：没有它只能看到 "push-failed"，排查全靠猜（本轮真机踩到）
          detail: [
            `ssh/cred: ${String(pushed.stderr ?? "").split("\n")[0]}`,
            `https+gh: ${String(pushedHttps?.stderr ?? "").split("\n")[0]}`,
          ]
            .join(" | ")
            .slice(0, 300),
        });
        store.save();
        return { opened: false, decision, reason: "push-failed" };
      }
    }

    if (pushedHttps !== null && pushedHttps.code === 0) {
      store.appendAudit({ action: "pr/push-fallback", projectId, sessionId, via: "gh-credential" });
      store.save();
    }
    const gh = await runGh(planned.argv, worktree !== "" ? worktree : repoRoot || undefined);
    const prNumber = gh.code === 0 ? parsePrNumber(gh.stdout) : null;
    if (gh.code !== 0 || prNumber === null) {
      const tryCount = Number(thread.prAttempts ?? 0) + 1;
      // 以前只把 tryCount 写进审计、从不落盘 → nextPrAction 的 give-up 上限永远不触发
      store.setThreadWorktree(sessionId, { prAttempts: tryCount });
      store.setThreadAutoFix(sessionId, {});
      store.appendAudit({
        action: "pr/failed",
        projectId,
        sessionId,
        reason: String(gh.stderr).split("\n")[0].slice(0, 160) || "gh-failed",
        attempts: tryCount,
      });
      store.save();
      return { opened: false, decision, reason: "gh-failed" };
    }

    store.setThreadWakeState(sessionId, Number(thread.lastWakeTurn ?? 0));
    // 记下 PR 号：合并成功时据此把线程标成"已合并"，回收判据才敢放行（squash 无法用祖先关系证明）
    store.setThreadWorktree(sessionId, { prNumber });
    store.appendAudit({ action: "pr/opened", projectId, sessionId, prNumber, draft });
    store.save();
    return { opened: true, decision, prNumber, draft, argv: planned.argv };
  }

  /**
   * 保存自定义视图。
   * @param {string} projectId @param {string} name @param {string} [filter] @param {string} [query]
   */
  /**
   * 合并 PR（不可逆动作，门禁三重：PR 存在 + 二次确认 + 危险开关 autoMerge）。
   * `gh pr merge --squash --delete-branch` 在项目目录跑；成功记 mergedAt 与审计。
   * @param {string} projectId @param {string} sessionId @param {boolean} [confirm]
   */
  async function mergePr(projectId, sessionId, confirm) {
    const store = host.requireStore();
    const project = store.getProject(String(projectId ?? ""));
    if (!project) throw new Error(`projects: unknown project ${projectId}`);
    const thread = store
      .listThreads(project.id)
      .find((/** @type {any} */ item) => String(item.sessionId) === String(sessionId));
    if (!thread) throw new Error(`projects: unknown thread ${sessionId}`);
    const decision = canMergePr({
      prNumber: Number(thread.prNumber),
      confirmed: confirm === true,
      dangerAutoMerge: project.policy?.danger?.autoMerge === true,
    });
    if (!decision.ok) {
      store.appendAudit({
        action: "pr/merge-refused",
        projectId: project.id,
        sessionId,
        reason: decision.reason,
      });
      store.save();
      return { ok: false, reason: decision.reason };
    }
    // 多目录项目：合并必须在**线程 worktree 所属仓库**里跑（否则会合并错仓库的同号 PR）
    const repoRoot = pickRepoRoot({
      worktree: thread.worktree,
      dir: thread.dir,
      dirs: project.dirs,
    });
    if (repoRoot === "") return { ok: false, reason: "no-dir" };
    const prNumber = Number(thread.prNumber);
    const viewFields =
      "isDraft,mergeable,state,statusCheckRollup,reviews,additions,deletions,changedFiles";
    const readPr = async () => {
      const gh = await runGh(["pr", "view", String(prNumber), "--json", viewFields], repoRoot);
      if (gh.code !== 0) return { ok: false, reason: "merge/pr-view-failed" };
      try {
        return { ok: true, pr: JSON.parse(String(gh.stdout ?? "")) };
      } catch {
        return { ok: false, reason: "merge/pr-view-failed" };
      }
    };
    let view = await readPr();
    if (!view.ok) {
      store.appendAudit({
        action: "pr/merge-refused",
        projectId: project.id,
        sessionId,
        prNumber,
        reason: view.reason,
      });
      store.save();
      return { ok: false, reason: view.reason };
    }
    // 合并方式：仓库 API 的 allow_squash_merge（拿不到就当未知，拒绝而不是猜）
    const remote = await runGit(["remote", "get-url", "origin"], repoRoot);
    const repo = remote.code === 0 ? parseRepoFromRemote(String(remote.stdout ?? "").trim()) : "";
    let allowedMethods = null;
    if (repo !== "") {
      const repoInfo = await runGh(["api", `repos/${repo}`], repoRoot);
      if (repoInfo.code === 0) {
        try {
          allowedMethods = allowedMergeMethodsFromRepo(JSON.parse(String(repoInfo.stdout ?? "")));
        } catch {
          allowedMethods = null;
        }
      }
    }
    // 草稿 PR 直接 merge 会被 GitHub 拒（真机踩过："still a draft"），要先 pr ready。
    // 但 ready 是**对外可见的副作用**（草稿转正）——不能先 ready 再发现 CI/批准数/改动量不过。
    // 顺序：先用"假设已非草稿"的副本把其余门禁全部判一遍，都过了才 ready，然后重读再全判一次。
    if (view.pr?.isDraft === true) {
      const preDraft = assessMergePr({
        pr: { ...view.pr, isDraft: false },
        allowedMethods,
        minApprovals: Number(project.policy?.merge?.minApprovals ?? 1),
        maxDiffFiles: Number(project.policy?.merge?.maxDiffFiles ?? 20),
        maxDiffLines: Number(project.policy?.merge?.maxDiffLines ?? 600),
      });
      if (!preDraft.ok) {
        store.appendAudit({
          action: "pr/merge-refused",
          projectId: project.id,
          sessionId,
          prNumber,
          reason: preDraft.reason,
        });
        store.save();
        return { ok: false, reason: preDraft.reason };
      }
      const ready = await runGh(["pr", "ready", String(prNumber)], repoRoot);
      if (ready.code !== 0) {
        store.appendAudit({
          action: "pr/merge-refused",
          projectId: project.id,
          sessionId,
          prNumber,
          reason: "merge/pr-ready-failed",
        });
        store.save();
        return { ok: false, reason: "merge/pr-ready-failed" };
      }
      view = await readPr();
      if (!view.ok) return { ok: false, reason: view.reason };
    }
    let verdict = assessMergePr({
      pr: view.pr,
      allowedMethods,
      minApprovals: Number(project.policy?.merge?.minApprovals ?? 1),
      maxDiffFiles: Number(project.policy?.merge?.maxDiffFiles ?? 20),
      maxDiffLines: Number(project.policy?.merge?.maxDiffLines ?? 600),
    });
    // GitHub 刚建 PR 时 mergeable 可能还在算：有界重试（与审批执行器同一套语义）
    for (let attempt = 0; !verdict.ok && attempt < 5; attempt += 1) {
      if (verdict.reason !== "merge/pr-mergeable-unknown") break;
      await new Promise((resolve) => setTimeout(resolve, 2000));
      view = await readPr();
      if (!view.ok) break;
      verdict = assessMergePr({
        pr: view.pr,
        allowedMethods,
        minApprovals: Number(project.policy?.merge?.minApprovals ?? 1),
        maxDiffFiles: Number(project.policy?.merge?.maxDiffFiles ?? 20),
        maxDiffLines: Number(project.policy?.merge?.maxDiffLines ?? 600),
      });
    }
    if (!verdict.ok) {
      store.appendAudit({
        action: "pr/merge-refused",
        projectId: project.id,
        sessionId,
        prNumber,
        reason: verdict.reason,
      });
      store.save();
      return { ok: false, reason: verdict.reason };
    }
    const planned = planMergeSteps({ prNumber, isDraft: false });
    if ("error" in planned) return { ok: false, reason: planned.error };
    /** @type {{ code: number, stdout: string, stderr: string }} */
    let gh = { code: 0, stdout: "", stderr: "" };
    for (const argv of planned.steps) {
      gh = await runGh(argv, repoRoot);
      if (gh.code !== 0) break;
    }
    if (gh.code !== 0) {
      store.appendAudit({
        action: "pr/merge-failed",
        projectId: project.id,
        sessionId,
        prNumber: Number(thread.prNumber),
        detail: String(gh.stderr ?? "")
          .split("\n")[0]
          .slice(0, 200),
      });
      store.save();
      return { ok: false, reason: "gh-failed" };
    }
    store.setThreadWorktree(sessionId, { mergedAt: new Date().toISOString() });
    store.appendAudit({
      action: "pr/merged",
      projectId: project.id,
      sessionId,
      prNumber: Number(thread.prNumber),
    });
    store.save();
    return { ok: true, prNumber: Number(thread.prNumber) };
  }

  return { openPr, mergePr };
}
