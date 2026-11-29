// @ts-check
// Remote 端点**契约快照**（静态扫描；service.js 依赖只在宿主里存在的包，不能在单测里 import）。
//
// 为什么要有它：宿主网关只 claim「声明过 Remote 且方法在原型上」的端点，所以这份名单
// **就是插件对客户端的公开契约**。增删一个 Remote 都是对外可见的改动：
//   - 删掉 → 已发布客户端会 404；
//   - 加一个 → 客户端还没人调它，等于多开一扇门。
// 快照让这两种改动都必须显式改本文件（review 时一眼可见）。
//
// 同时补三条结构性检查：不能重复声明、每个声明都要有同名方法（与 ARCH017 双向覆盖）、
// 名单不能含非声明项。
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const serviceSource = readFileSync(new URL("../lib/service.js", import.meta.url), "utf8");

/** 已发布的 Remote 端点（增删都要改这里，并同步 README 的接口表）。 */
const REMOTE_SNAPSHOT = [
  "ackReminder",
  "addMemoryFragment",
  "addView",
  "allDueReminders",
  "appendMemory",
  "applyProjectPreset",
  "applyProjectTemplate",
  "archiveProject",
  "attachThread",
  "authorizeFolder",
  "autoFixStep",
  "cancelReminder",
  "checkAutoResolve",
  "completeReminder",
  "coordinatorView",
  "createPr",
  "createProject",
  "createReminder",
  "createRoutine",
  "createThread",
  "deleteProject",
  "deleteRoutine",
  "deleteTrashEntry",
  "deleteView",
  "describe",
  "detachThread",
  "emptyTrash",
  "ensureCoordinator",
  "executeApproval",
  "forgetMemory",
  "getProject",
  "getProjectContent",
  "githubCheck",
  "inspectDir",
  "libraryView",
  "listApprovals",
  "listAudit",
  "listMemoryFragments",
  "listProjects",
  "listTrash",
  "mentionItems",
  "mergePr",
  "modelCatalog",
  "openPr",
  "pauseProject",
  "permissionState",
  "prOverview",
  "prPollState",
  "previewDeleteProject",
  "progress",
  "purgeTrash",
  "readMemoryFragment",
  "realtimeCiSpec",
  "recentSessions",
  "reclaimThread",
  "recordArtifact",
  "remindersView",
  "renameThread",
  "requestAction",
  "resolveApproval",
  "resolveThread",
  "restartCoordinator",
  "restoreTrash",
  "resumeProject",
  "route",
  "routineHistory",
  "routinesView",
  "runRoutineNow",
  "searchLibraryFiles",
  "selectThreadModel",
  "sendToCoordinator",
  "setAutoResolveDays",
  "setBudget",
  "setCoordinatorDefaults",
  "setFirstRunDone",
  "setGroupCollapsed",
  "setNotifyPrefs",
  "setProjectInstructions",
  "setProjectPinned",
  "setProjectPreset",
  "setReminderDefault",
  "setRoutineEnabled",
  "setThreadDefaults",
  "setThreadUnread",
  "setVisibleViews",
  "steerThread",
  "threadStates",
  "uiState",
  "unarchiveProject",
  "updateProject",
  "updateRoutine",
  "usageView",
];

/**
 * 取 service.js 里某个类的类体文本（花括号配平）。
 * @param {string} className
 * @returns {string}
 */
function classBodyOf(className) {
  const match = new RegExp(`class\\s+${className}\\s+extends[^{]*\\{`, "u").exec(serviceSource);
  assert.ok(match, `service.js 里找不到 class ${className}`);
  let depth = 0;
  const start = /** @type {number} */ (match.index) + match[0].length - 1;
  for (let i = start; i < serviceSource.length; i += 1) {
    if (serviceSource[i] === "{") depth += 1;
    else if (serviceSource[i] === "}") {
      depth -= 1;
      if (depth === 0) return serviceSource.slice(start, i + 1);
    }
  }
  throw new Error(`class ${className} 的花括号不配平`);
}

/**
 * @param {string} className
 * @returns {string[]}
 */
function declaredRemotes(className) {
  return [
    ...serviceSource.matchAll(
      new RegExp(`declareRemote\\(\\s*${className}\\s*,\\s*"([^"]+)"\\s*\\)`, "gu"),
    ),
  ].map((m) => String(m[1]));
}

test("Remote 端点与快照一致（增删都要显式改本文件）", () => {
  assert.deepEqual(declaredRemotes("ProjectsService").sort(), REMOTE_SNAPSHOT);
});

test("没有重复声明（重复不会报错，但会让契约表难读）", () => {
  const declared = declaredRemotes("ProjectsService");
  assert.equal(new Set(declared).size, declared.length, `重复: ${declared.join(",")}`);
});

test("每个 Remote 声明都有同名方法（与 ARCH017 双向覆盖）", () => {
  const body = classBodyOf("ProjectsService");
  for (const name of REMOTE_SNAPSHOT) {
    assert.match(body, new RegExp(`^ {2}(?:async )?${name}\\s*\\(`, "mu"), `${name} 没有方法体`);
  }
});
