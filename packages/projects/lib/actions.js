// @ts-check
// **动作词表的唯一权威**：哪些动作是「危险动作」、哪些可预授权、哪些受文件夹闸门约束。
//
// 为什么要单独一个模块：这三个集合此前各写一份（`tools.js` 的 REQUESTABLE_ACTIONS、
// `executor.js` 的 DANGER_ACTIONS / POLICY_GRANT_ACTIONS、`execute.js` 的 FOLDER_GATED_ACTIONS），
// 其中前两个**是同一个集合、只是语义视角不同**（「能不能申请」vs「能不能执行」）。
// 它们一旦漂移不会报错，表现是：审批队列收下了一个执行器永远拒绝的动作（点了没反应），
// 或者反过来——执行器接受了一个从未经过审批的动作（**更危险**）。
//
// 所以：**基础集合只有一份**，其余两个是它的子集，用 filter 派生；任何一处改动自动传导。

/**
 * 危险动作全集（申请面与执行面共用）。顺序即审批面板的展示顺序。
 * @type {readonly string[]}
 */
export const DANGEROUS_ACTIONS = Object.freeze([
  "merge",
  "push-branch",
  "push-protected-branch",
  "purge-trash",
  "delete-thread",
  "delete-project",
  "change-settings",
]);

/**
 * 授权来源是 `policy-grant`、**可能**被 `policy.preapprove` 预授权放行的动作（规格 §7.5 表）。
 * `merge`（approval-event）与 `push-protected-branch`（per-incident）永远不能被预授权。
 * @type {readonly string[]}
 */
export const POLICY_GRANT_ACTIONS = Object.freeze(
  DANGEROUS_ACTIONS.filter((action) => action !== "merge" && action !== "push-protected-branch"),
);

/**
 * 受「文件夹授权闸门」约束的动作（`config.folderGates` 决定它们是否还需逐次审批）。
 * 其余危险动作按 policy.preapprove / 逐次审批判定。
 * @type {readonly string[]}
 */
export const FOLDER_GATED_ACTIONS = Object.freeze([
  "merge",
  "push-branch",
  "push-protected-branch",
]);
