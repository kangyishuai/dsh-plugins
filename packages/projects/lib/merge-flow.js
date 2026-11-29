// @ts-check
// 合并 PR 的**判定内核**：两条入口共用同一套「读 PR → 读允许合并方式 → 判据」。
//
//   1. UI 按钮：`pr-flow.js` 的 `mergePr`（用户点了合并按钮）
//   2. 审批执行：`execute.js` 的 merge 分支（模型申请、用户批准后执行）
//
// 为什么抽这一层：两条路径原本各写一遍 `pr view --json <8 个字段>`、`gh api repos/{repo}` +
// `allowedMergeMethodsFromRepo`、`assessMergePr(policy 阈值)`、以及「mergeable 还在算时 5×2s 有界重试」。
// 四块都一样，改一处忘一处就会让「审批路径比按钮路径松」（历史上就发生过：审批路径曾只查
// `checkMergeReadiness`，模型不填 `args.impact` 就完全跳过改动量阈值）。
//
// **不抽授权**：审批路径前的 `folderGate` / `checkExecutable` 是产品决策（UI 点击是否等同授权），
// 不属于「同一实现」范畴，留在 `execute.js` 里。

import { allowedMergeMethodsFromRepo, assessMergePr, shouldRetryPreflight } from "./executor.js";

/** 判定合并所需的 PR 字段（两条路径必须一致，否则判定会看到不同的世界）。 */
export const MERGE_VIEW_FIELDS =
  "isDraft,mergeable,state,statusCheckRollup,reviews,additions,deletions,changedFiles";

// —— 「本文件夹内的合并不再询问」（B-1b）——
//
// 存的是**项目策略里的一次性开关**，不是授权凭据：它只影响「要不要再问一次」，
// 不影响「能不能合并」。真正的授权仍然是用户的那一次点击（见 autopr.canMergePr）。

/**
 * 取 quiet 文件夹表（容错：老版本 policy 里没有这个字段）。
 * @param {{ policy?: Record<string, any> } | undefined} project
 * @returns {Record<string, { at?: string }>}
 */
export function quietFoldersOf(project) {
  const map = project?.policy?.merge?.quietFolders;
  return map && typeof map === "object" ? map : {};
}

/**
 * 这个仓库目录是否已标为「合并不再询问」。
 * @param {{ policy?: Record<string, any> } | undefined} project
 * @param {string} repoRoot
 * @returns {boolean}
 */
export function isQuietFolder(project, repoRoot) {
  const dir = String(repoRoot ?? "").trim();
  if (dir === "") return false;
  return quietFoldersOf(project)[dir] !== undefined;
}

/**
 * 写入/清除「不再询问」标记（返回新 policy，不改原对象）。
 * @param {Record<string, any>} policy
 * @param {string} repoRoot
 * @param {boolean} quiet
 * @param {number} [now]
 * @returns {{ ok: true, policy: Record<string, any> } | { ok: false, reason: string }}
 */
export function setQuietFolder(policy, repoRoot, quiet, now) {
  const dir = String(repoRoot ?? "").trim();
  if (dir === "") return { ok: false, reason: "merge/empty-folder" };
  const base = policy && typeof policy === "object" ? policy : {};
  const merge = { ...(base.merge && typeof base.merge === "object" ? base.merge : {}) };
  const quietFolders = { ...(merge.quietFolders ?? {}) };
  if (quiet === true) {
    quietFolders[dir] = {
      at: new Date(Number.isFinite(now) ? Number(now) : Date.now()).toISOString(),
    };
  } else {
    delete quietFolders[dir];
  }
  merge.quietFolders = quietFolders;
  return { ok: true, policy: { ...base, merge } };
}

/** 项目策略缺省值：与 `policy.merge` 的文档默认一致。 */
export const MERGE_POLICY_DEFAULTS = Object.freeze({
  minApprovals: 1,
  maxDiffFiles: 20,
  maxDiffLines: 600,
});

/** mergeable 未算好时的重试参数（GitHub 建 PR 后服务端要算一会儿）。 */
const MERGEABLE_RETRY = Object.freeze({ attempts: 5, delayMs: 2000 });

/**
 * 从项目里取合并策略（缺字段回落到默认值）。
 * @param {{ policy?: { merge?: Record<string, unknown> } } | undefined} project
 * @returns {{ minApprovals: number, maxDiffFiles: number, maxDiffLines: number }}
 */
export function mergePolicyOf(project) {
  const merge = project?.policy?.merge ?? {};
  const numberOr = (/** @type {unknown} */ value, /** @type {number} */ fallback) =>
    Number.isFinite(Number(value)) ? Number(value) : fallback;
  return {
    minApprovals: numberOr(merge.minApprovals, MERGE_POLICY_DEFAULTS.minApprovals),
    maxDiffFiles: numberOr(merge.maxDiffFiles, MERGE_POLICY_DEFAULTS.maxDiffFiles),
    maxDiffLines: numberOr(merge.maxDiffLines, MERGE_POLICY_DEFAULTS.maxDiffLines),
  };
}

/**
 * 读一次 PR。失败时给出稳定 reason（`merge/pr-view-failed`），调用方据此写审计。
 *
 * `runGh` 在两条路径上的签名略有差异（一个 cwd 必传、一个可选），这里用宽签名收敛。
 * @param {{
 *   runGh: (args: string[], cwd?: any) => Promise<any>,
 *   prNumber: number,
 *   repo?: string,
 *   cwd?: string,
 * }} input
 * @returns {Promise<{ ok: true, pr: any } | { ok: false, reason: string }>}
 */
export async function readMergeView(input) {
  const args = ["pr", "view", String(input.prNumber), "--json", MERGE_VIEW_FIELDS];
  if (typeof input.repo === "string" && input.repo !== "") args.push("--repo", input.repo);
  const gh = await input.runGh(args, input.cwd);
  if (gh.code !== 0) return { ok: false, reason: "merge/pr-view-failed" };
  try {
    return { ok: true, pr: JSON.parse(String(gh.stdout ?? "")) };
  } catch {
    return { ok: false, reason: "merge/pr-view-failed" };
  }
}

/**
 * 读仓库允许的合并方式。拿不到就当未知（返回 null），由 `assessMergePr` 决定拒绝而不是猜。
 * @param {{
 *   runGh: (args: string[], cwd?: any) => Promise<any>,
 *   repo: string,
 *   cwd?: string,
 * }} input
 * @returns {Promise<string[] | null>}
 */
export async function readAllowedMergeMethods(input) {
  if (input.repo === "") return null;
  const info = await input.runGh(["api", `repos/${input.repo}`], input.cwd);
  if (info.code !== 0) return null;
  try {
    // `allowedMergeMethodsFromRepo` 对字段缺失是「未知」而不是「都不允许」：保持这个语义。
    return allowedMergeMethodsFromRepo(JSON.parse(String(info.stdout ?? "")));
  } catch {
    return null;
  }
}

/**
 * 判定一次合并（CI / 批准数 / 草稿 / 合并方式 / 改动量）。
 * @param {{ pr: any, allowedMethods: string[] | null, policy: ReturnType<typeof mergePolicyOf> }} input
 * @returns {{ ok: boolean, reason?: string }}
 */
export function assessMerge(input) {
  return assessMergePr({
    pr: input.pr,
    allowedMethods: input.allowedMethods,
    minApprovals: input.policy.minApprovals,
    maxDiffFiles: input.policy.maxDiffFiles,
    maxDiffLines: input.policy.maxDiffLines,
  });
}

/**
 * 判定 + 对 `merge/pr-mergeable-unknown` 做有界重试（其余失败原因立刻返回）。
 * @template T
 * @param {{
 *   readView: () => Promise<{ ok: true, pr: any } | { ok: false, reason: string }>,
 *   assess: (pr: any) => { ok: boolean, reason?: string },
 *   attempts?: number,
 *   delayMs?: number,
 *   sleep?: (ms: number) => Promise<void>,
 * }} input
 * @returns {Promise<{ ok: boolean, reason?: string, pr?: any }>}
 */
export async function settleMergeable(input) {
  const attempts = input.attempts ?? MERGEABLE_RETRY.attempts;
  const delayMs = input.delayMs ?? MERGEABLE_RETRY.delayMs;
  const sleep = input.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  let view = await input.readView();
  if (!view.ok) return { ok: false, reason: view.reason };
  let verdict = input.assess(view.pr);
  for (let attempt = 0; !verdict.ok && attempt < attempts; attempt += 1) {
    if (!shouldRetryPreflight(verdict.reason ?? "")) break;
    await sleep(delayMs);
    view = await input.readView();
    if (!view.ok) break;
    verdict = input.assess(view.pr);
  }
  return verdict.ok ? { ok: true, pr: view.ok ? view.pr : undefined } : verdict;
}
