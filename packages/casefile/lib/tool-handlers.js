// @ts-check
// 工具动作表：tools.js 的每个工具靠这张表拿到实现。
//
// 为什么单独一个模块：表里 41 条是**纯 1:1 直传**（key 与 actions 方法同名、参数原样透传），
// 9 条有会话语义或改名（`rememberProject` → `actions.remember`、`getProject` → `actions.detail`…）。
// 之前 50 条各写一遍，加一个动作要在两处同步；现在「新增工具动作」只需在下面的名单里加一行，
// 特殊情况保持显式。tools.js 用的是 `handlers.<name>`，`test/tool-handlers.test.js` 会对照
// 工具源码检查每个被用到的名字都在这张表里——**漏加会立刻红**。

/**
 * 纯 1:1 直传的动作（key 与 actions 方法同名）。
 * 新增工具动作时：先在 actions 里实现，再把名字加到这里。
 */
export const FORWARDED_TOOL_ACTIONS = Object.freeze([
  "openProject",
  "listProjects",
  "updateProject",
  "addEvidence",
  "listEvidence",
  "showEvidence",
  "addClaim",
  "listClaims",
  "searchClaims",
  "addFeature",
  "listFeatures",
  "addUnknown",
  "listUnknowns",
  "resolveUnknown",
  "addObligation",
  "listObligations",
  "addCheck",
  "listChecks",
  "closeObligation",
  "reopenObligation",
  "overview",
  "awaitLogin",
  "archiveProject",
  "dropProject",
  "listTrash",
  "restoreTrash",
  "purgeTrash",
  "runCycle",
  "closeProject",
  "closePreview",
  "exportReport",
  "exportBundle",
  "setAutonomy",
  "autonomyStatus",
  "advanceLoop",
  "startBuilder",
  "awaitBuilder",
  "startBuild",
  "runCheck",
  "loopStatus",
  "exportSpecPack",
]);

/**
 * @param {{
 *   actions: Record<string, any>,
 *   store: { lastOpenedProjectId: () => any, listBuilderSessions: () => Set<string> },
 *   accessState: () => any,
 *   provenance: () => any,
 * }} input
 * @returns {Record<string, (...args: any[]) => any>}
 */
export function buildToolHandlers(input) {
  const { actions, store, accessState, provenance } = input;
  /** @type {Record<string, (...args: any[]) => any>} */
  const handlers = {
    // —— 9 条有会话语义 / 改名 / 走 store 的特殊项 ——
    rememberProject: (exec, projectId) => actions.remember(exec, projectId),
    lastOpenedProjectId: () => store.lastOpenedProjectId(),
    getProject: (projectId) => actions.detail(projectId),
    selectClaims: (projectId, ids, selected) => actions.selectClaims(projectId, ids, selected),
    inspectApp: (input2) => actions.inspectAppBundle(input2),
    ingestReport: (projectId, payload, options) =>
      actions.ingestReport(projectId, payload, options),
    isBuilderSession: (sessionId) => store.listBuilderSessions().has(String(sessionId ?? "")),
    accessState: () => accessState(),
    provenanceInfo: () => provenance(),
  };
  for (const name of FORWARDED_TOOL_ACTIONS) {
    handlers[name] = (...args) => actions[name](...args);
  }
  return handlers;
}
