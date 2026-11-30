// @ts-check
// 源码守卫：这几处是"静默做错事"的高风险接线，纯函数单测覆盖不到，但用文本断言能防回归。
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { readClientHalfSource } from "./lib-client-half-source.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const serviceSource = readFileSync(join(here, "..", "lib", "service.js"), "utf8");
const clientSource = readClientHalfSource();
// PR 生命周期（openPr / mergePr）在 2026-11-29 抽到独立模块：守卫跟着实现走。
const prFlowSource = readFileSync(join(here, "..", "lib", "pr-flow.js"), "utf8");
// 库视图（libraryView）也在 2026-11-29 抽成独立模块：守卫跟着实现走。
const libraryViewSource = readFileSync(join(here, "..", "lib", "library-view.js"), "utf8");
// 分支/worktree 清理也已抽成独立模块（2026-11-29）：守卫跟着实现走。
const branchCleanupSource = readFileSync(join(here, "..", "lib", "branch-cleanup.js"), "utf8");
// 项目回收站同样已抽成独立模块（2026-11-29）。
const projectTrashSource = readFileSync(join(here, "..", "lib", "project-trash.js"), "utf8");
// PR 轮询的一次性遍历也已抽成独立模块（2026-11-29）。
const prPollRunnerSource = readFileSync(join(here, "..", "lib", "pr-poll-runner.js"), "utf8");
// Routine 引擎（宿主 schedule.* 的唯一入口）也是独立模块（2026-11-29）。
const routineEngineSource = readFileSync(join(here, "..", "lib", "routine-engine.js"), "utf8");
// 线程/协调者创建也是独立模块（2026-11-29）。
const provisioningSource = readFileSync(join(here, "..", "lib", "thread-provisioning.js"), "utf8");
// 协调者唤醒（判定链 + 限频留痕）也是独立模块（2026-11-29）。
const wakeSource = readFileSync(join(here, "..", "lib", "coordinator-wake.js"), "utf8");
// 删除项目（预览 + 事务化进回收站）也是独立模块（2026-11-29）。
const deletionSource = readFileSync(join(here, "..", "lib", "project-deletion.js"), "utf8");

/**
 * 在 project-deletion 里截出某个函数体。
 * @param {string} name
 * @returns {string}
 */
function deletionRegion(name) {
  const start = deletionSource.indexOf(`async function ${name}(`);
  assert.ok(start >= 0, `找不到 project-deletion 函数 ${name}`);
  const rest = deletionSource.slice(start + 1);
  const nextCandidates = [
    rest.indexOf("\n  async function ", 1),
    rest.indexOf("\n  return {", 1),
  ].filter((index) => index > 0);
  return rest.slice(0, nextCandidates.length > 0 ? Math.min(...nextCandidates) : rest.length);
}

/**
 * 在 coordinator-wake 里截出某个函数体。
 * @param {string} name
 * @returns {string}
 */
function wakeRegion(name) {
  const asyncAt = wakeSource.indexOf(`async function ${name}(`);
  const start = asyncAt >= 0 ? asyncAt : wakeSource.indexOf(`function ${name}(`);
  assert.ok(start >= 0, `找不到 coordinator-wake 函数 ${name}`);
  const rest = wakeSource.slice(start + 1);
  const nextCandidates = [
    rest.indexOf("\n  async function ", 1),
    rest.indexOf("\n  function ", 1),
    rest.indexOf("\n  return {", 1),
  ].filter((index) => index > 0);
  return rest.slice(0, nextCandidates.length > 0 ? Math.min(...nextCandidates) : rest.length);
}

/**
 * 在 thread-provisioning 里截出某个函数体。
 * @param {string} name
 * @returns {string}
 */
function provisioningRegion(name) {
  const start = provisioningSource.indexOf(`async function ${name}(`);
  assert.ok(start >= 0, `找不到 thread-provisioning 函数 ${name}`);
  const rest = provisioningSource.slice(start + 1);
  const nextCandidates = [
    rest.indexOf("\n  async function ", 1),
    rest.indexOf("\n  return {", 1),
  ].filter((index) => index > 0);
  return rest.slice(0, nextCandidates.length > 0 ? Math.min(...nextCandidates) : rest.length);
}

/**
 * 在 routine 引擎里截出某个函数体（它们是 `async function name(` 形态）。
 * @param {string} name
 * @returns {string}
 */
function routineRegion(name) {
  const asyncAt = routineEngineSource.indexOf(`async function ${name}(`);
  const start = asyncAt >= 0 ? asyncAt : routineEngineSource.indexOf(`function ${name}(`);
  assert.ok(start >= 0, `找不到 routine-engine 函数 ${name}`);
  const rest = routineEngineSource.slice(start + 1);
  const nextCandidates = [
    rest.indexOf("\n  async function ", 1),
    rest.indexOf("\n  function ", 1),
    rest.indexOf("\n  return {", 1),
  ].filter((index) => index > 0);
  return rest.slice(0, nextCandidates.length > 0 ? Math.min(...nextCandidates) : rest.length);
}

/**
 * 截出某个方法体（从 `async name(` 起，到下一个顶层方法注释/方法定义前）。
 * @param {string} source
 * @param {string} name
 * @returns {string}
 */
function methodRegion(source, name) {
  // 同步方法也要能找到（例如 `attachCoordinatorTools(agent, project)`）：先试 async 形态。
  const asyncStart = source.indexOf(`async ${name}(`);
  const syncStart = source.indexOf(`\n  ${name}(`);
  const start = asyncStart >= 0 ? asyncStart : syncStart;
  assert.ok(start >= 0, `找不到方法 ${name}`);
  const rest = source.slice(start + 1);
  // 下一个同级方法：以两个空格缩进的 `async xxx(` 或 `/**` 后的方法名为界
  const nextCandidates = [
    rest.indexOf("\n  async ", 1),
    rest.indexOf("\n  /**", 1),
    rest.indexOf("\n  constructor("),
  ].filter((index) => index > 0);
  const end = nextCandidates.length > 0 ? Math.min(...nextCandidates) : rest.length;
  return rest.slice(0, end);
}

/**
 * 截出 lib/pr-flow.js 里的一个函数体（`async function name(` 起，到下一个函数/结尾）。
 * @param {string} name
 * @returns {string}
 */
function prFlowRegion(name) {
  const start = prFlowSource.indexOf(`async function ${name}(`);
  assert.ok(start >= 0, `找不到 pr-flow 函数 ${name}`);
  const rest = prFlowSource.slice(start + 1);
  const nextCandidates = [
    rest.indexOf("\n  async function ", 1),
    rest.indexOf("\n  return {", 1),
  ].filter((index) => index > 0);
  const end = nextCandidates.length > 0 ? Math.min(...nextCandidates) : rest.length;
  return rest.slice(0, end);
}

/**
 * 表驱动的区域断言：`must` 每项必须在区域里出现，`mustNot` 每项必须不出现。
 *
 * 为什么加这个：本文件有 200+ 条 `assert.match(region, /…/)`，一处清单比 N 条散落断言更容易
 * 读、也更容易加检查（加一行即可）。**不动任何既有正则与文案**，只是把形状统一。
 * @param {string} region
 * @param {{ must?: Array<[RegExp, string]>, mustNot?: Array<[RegExp, string]> }} spec
 */
function expectRegion(region, spec) {
  for (const [pattern, message] of spec.must ?? []) assert.match(region, pattern, message);
  for (const [pattern, message] of spec.mustNot ?? [])
    assert.doesNotMatch(region, pattern, message);
}

describe("PR 命令的工作目录：必须走 pickRepoRoot（不能再用 dirs[0]）", () => {
  for (const [method, source] of [
    ["prOverview", serviceSource],
    ["mergePr", prFlowSource],
  ]) {
    it(`${method} 使用 pickRepoRoot 而不是 project.dirs[0]`, () => {
      const region = source === prFlowSource ? prFlowRegion(method) : methodRegion(source, method);
      assert.match(region, /pickRepoRoot\(/u);
      assert.doesNotMatch(region, /project\.dirs\[0\]/u);
    });
  }
  it("pollPrs 按仓库分组（pickRepoRoot），每个仓库各跑一次 gh pr list", () => {
    const start = prPollRunnerSource.indexOf("async function pollPrs(");
    assert.ok(start >= 0);
    assert.ok(start >= 0, "pollPrs 现在在 lib/pr-poll-runner.js");
    const region = prPollRunnerSource.slice(start, start + 9000);
    assert.match(region, /pickRepoRoot\(/u);
    assert.match(region, /for \(const \[repoRoot, groupThreads\] of groups\)/u);
    assert.match(region, /planThreadPatches\(\{ threads: groupThreads \}/u);
  });
});

describe("事件回写：高频路径必须合并写盘（saveSoon）", () => {
  it("applyThreadEvent 之后用 saveSoon(250)", () => {
    const anchor = serviceSource.indexOf("applyThreadEvent(sessionId, event, next)");
    assert.ok(anchor >= 0);
    const around = serviceSource.slice(anchor, anchor + 200);
    assert.match(around, /saveSoon\(250\)/u);
  });
});

describe("客户端轮询：后台标签页不轮询", () => {
  it("详情页 5s 轮询里有 document.hidden 门控", () => {
    // 轮询代码已搬进 chunk（ADR 0030 Stage 4i），且写成多行。这里改为**反向锚定**：
    // 找到 `hidden === true` 门控，再要求同一段里既有 `setInterval(` 也有 `load(true)`。
    const markers = [...clientSource.matchAll(/hidden === true/gu)].map((match) => match.index);
    assert.ok(markers.length > 0, "找不到 document.hidden 门控");
    const gated = markers.some((index) => {
      const region = clientSource.slice(Math.max(0, index - 400), index + 400);
      return /setInterval\(/u.test(region) && /load\(true\)/u.test(region);
    });
    assert.ok(gated, "hidden 门控必须紧邻 setInterval 轮询里的 load(true)");
  });
});

describe("生命周期保护：在跑/等你的线程不许被回收/归档清理/删项目", () => {
  it("reclaimThread 先查 threadBusy；cleanupBranches 跳过 thread-busy", () => {
    const reclaim = methodRegion(serviceSource, "reclaimThread");
    assert.match(reclaim, /threadBusy\(/u);
    assert.match(reclaim, /thread-busy/u);
    const cleanupStart = branchCleanupSource.indexOf("async function cleanupBranches(");
    assert.ok(cleanupStart >= 0, "cleanupBranches 现在在 lib/branch-cleanup.js");
    const cleanup = branchCleanupSource.slice(cleanupStart, cleanupStart + 6000);
    assert.match(cleanup, /thread-busy/u);
  });

  it("deleteProject 是 async、会拒绝在跑的线程，并把 worktree 写进影响面", () => {
    const del = deletionRegion("deleteProject");
    assert.match(del, /isThreadBusy\(/u);
    assert.match(del, /running\/waiting thread/u);
    assert.match(del, /worktrees: preview\.worktrees/u);
  });

  it("purgeTrash 枚举整个 trash 根（不是按现存项目过滤）", () => {
    const start = projectTrashSource.indexOf("  function purgeTrash(");
    assert.ok(start >= 0, "purgeTrash 现在在 lib/project-trash.js");
    const region = projectTrashSource.slice(start, start + 5000);
    assert.match(region, /trashProjectIdOf\(/u);
    assert.doesNotMatch(region, /names\.startsWith/u);
  });

  it("getProject 同时接受 id 与 projectId 两个实参名", () => {
    const start = serviceSource.indexOf("  getProject(");
    assert.ok(start >= 0);
    const region = serviceSource.slice(start, start + 400);
    assert.match(region, /projectId/u);
    assert.match(region, /\?\? id/u);
  });
});

describe("审查 P1 回归防线", () => {
  it("libraryView 有总调用预算与 partial 标记（空目录不再打爆宿主）", () => {
    const start = libraryViewSource.indexOf("async function libraryView(");
    assert.ok(start >= 0, "libraryView 现在在 lib/library-view.js");
    const region = libraryViewSource.slice(start, start + 9000);
    assert.match(region, /budget\.left <= 0/u);
    assert.match(region, /partial: false/u);
    assert.match(region, /const pathCandidates = \["\.", dir\]/u);
  });

  it("threadStates 与 progress 共用 liveSessionFacts / pendingInput", () => {
    const region = methodRegion(serviceSource, "threadStates");
    assert.match(region, /liveSessionFacts\(/u);
    assert.match(region, /pendingInput/u);
    assert.doesNotMatch(region, /state !== "active"/u);
  });

  it("无目录项目的线程 cwd 走 workspaces 专用目录（单一出口 projectWorkspaceDir）", () => {
    const threadSource = readFileSync(join(here, "..", "lib", "thread.js"), "utf8");
    assert.match(threadSource, /projectWorkspaceDir\(/u);
    assert.doesNotMatch(threadSource, /: \[dataRoot\];/u, "不能回落数据根");
  });

  it("AUD-PROJ-01：协调者/定时/提醒的 cwd 都走 projectCwd，不再回落 this.dataRoot", () => {
    // 4 条路径：createCoordinator / updateRoutine / createRoutine / createReminder。
    // 其中 routine 两条在 lib/routine-engine.js（2026-11-29 抽出），其余仍在 service。
    const coordinatorRegion = provisioningRegion("createCoordinator");
    assert.match(
      coordinatorRegion,
      /projectCwd\(project, dataRoot\)/u,
      "createCoordinator 的 cwd 必须同源",
    );
    assert.doesNotMatch(coordinatorRegion, /: dataRoot/u, "createCoordinator 不能回落数据根");
    {
      const region = methodRegion(serviceSource, "createReminder");
      assert.match(
        region,
        /projectCwd\(project, this\.dataRoot\)/u,
        "createReminder 的 cwd 必须同源",
      );
      assert.doesNotMatch(region, /: this\.dataRoot/u, "createReminder 不能回落数据根");
    }
    for (const name of ["updateRoutine", "createRoutine"]) {
      expectRegion(routineRegion(name), {
        must: [[/projectCwd\(project, dataRoot\)/u, `${name} 的 cwd 必须同源`]],
        mustNot: [[/: dataRoot/u, `${name} 不能回落数据根`]],
      });
    }
    assert.doesNotMatch(
      serviceSource,
      /\? project\.dirs\[0\] : this\.dataRoot/u,
      "不允许再出现「无目录 → 插件数据根」的回落",
    );
    // 协调者创建处必须有兜底短路（异常输入时宁可不建，也不把数据根交出去）
    assert.match(provisioningSource, /refusing to use the plugin data root/u);
  });

  it("AUD-PROJ-02：pause/archive/delete 都会对账宿主定时任务", () => {
    for (const name of ["pauseProject", "resumeProject", "archiveProject"]) {
      const region = methodRegion(serviceSource, name);
      assert.match(region, /reconcileSchedules\(/u, `${name} 必须对账宿主定时`);
    }
    assert.match(
      deletionRegion("deleteProject"),
      /reconcileSchedules\(/u,
      "deleteProject 必须对账宿主定时",
    );
    // createRoutine / createReminder / updateRoutine 的项目状态闸
    for (const name of ["createRoutine", "updateRoutine"]) {
      const region = routineRegion(name);
      assert.match(region, /checkProjectAcceptsAutomation\(/u, `${name} 必须检查项目状态`);
    }
    assert.match(
      methodRegion(serviceSource, "createReminder"),
      /checkProjectAcceptsAutomation\(/u,
      "createReminder 必须检查项目状态",
    );
  });

  it("AUD-PROJ-02 回归修正：暂停/归档项目下建自动档 routine 是「建但按住」，不是硬拒绝", () => {
    // 硬拒绝会让用户在建完之后看不到任何行（web 冒烟 B4：routineRow=null）。
    // 唯一正确的收口是「建完立刻按成 paused」：条目可回读/可停用/可删除，但不会到点投递。
    for (const name of ["createRoutine", "updateRoutine"]) {
      const region = routineRegion(name);
      assert.match(region, /holdSchedulePaused\(/u, `${name} 建完要按住宿主条目`);
      assert.doesNotMatch(
        region,
        /return \{ ok: false, reason: (gate|automationGate)\.reason \}/u,
        `${name} 不再用「项目暂停」直接拒绝`,
      );
    }
    // 按住之后必须回读宿主 status（只看「没抛错」是假成功）
    const helper = routineRegion("holdSchedulePaused");
    assert.match(helper, /hostActivePatch\("pause"\)/u);
    assert.match(helper, /classifyHostScheduleResult\(/u);
    assert.match(helper, /outcome\.status !== "paused"/u);
  });

  it("AUD-PROJ-06：merge 审批找不到本项目线程时拒绝，不回落 dirs[0]", () => {
    const executeSource = readFileSync(join(here, "..", "lib", "execute.js"), "utf8");
    // 顶层分支（缩进 2）——`.find((item) => { if (approval.action === "merge") … })` 也含同串
    const start = executeSource.indexOf('\n  if (approval.action === "merge") {');
    assert.ok(start >= 0);
    const region = executeSource.slice(start, start + 2600);
    assert.match(region, /merge\/pr-not-ours/u);
    assert.match(region, /merge\/pr-invalid/u);
  });

  it("AUD-PROJ-26：协调器工具 messageThread 走归属校验", () => {
    const region = methodRegion(serviceSource, "attachCoordinatorTools");
    assert.match(region, /promptOwnedThread\(/u);
    assert.doesNotMatch(region, /messageThread:[\s\S]{0,120}this\.promptThread\(/u);
  });
});

describe("审查 P1（第二批）回归防线", () => {
  it("模板 instructions.md 写到数据根（读路径），不是 dirs[0]/相对路径", () => {
    const start = serviceSource.indexOf("applyProjectTemplate(");
    assert.ok(start >= 0);
    const region = serviceSource.slice(start, start + 3000);
    // 路径一律走 lib/memory-layout.js（布局的唯一权威），且必须基于 this.dataRoot
    assert.match(region, /const instructions = instructionsPath\(this\.dataRoot, project\.id\)/u);
    assert.doesNotMatch(region, /const instructions = join\(base/u);
  });

  it("协调器会话的 token 也归到项目桶（预算闸不再漏账）", () => {
    const start = serviceSource.indexOf("const threadProject = this.store?.projectOfSession");
    assert.ok(start >= 0);
    const region = serviceSource.slice(start, start + 1600);
    assert.match(region, /coordinatorSessionId/u);
    assert.match(region, /addTokenUsage\(usageProject\.id/u);
  });

  it("attachThread 拒绝空 sessionId", () => {
    const start = serviceSource.indexOf("  attachThread(sessionId, projectId) {");
    assert.ok(start >= 0);
    const region = serviceSource.slice(start, start + 400);
    assert.match(region, /sessionId is required/u);
  });
});

describe("审查 P2 回归防线（第三批）", () => {
  it("PR 轮询只在有变化时写审计/写盘，失败原因去重", () => {
    const start = prPollRunnerSource.indexOf("async function pollPrs(");
    assert.ok(start >= 0);
    assert.ok(start >= 0, "pollPrs 现在在 lib/pr-poll-runner.js");
    const region = prPollRunnerSource.slice(start, start + 7000);
    assert.match(region, /lastFailure/u);
    assert.match(region, /if \(totalPatches > 0\)/u);
    assert.doesNotMatch(region, /this\.prPoll\.lastResult = result;\s*\n\s*store\.save\(\);/u);
  });

  it("detachThread 返回 worktree/分支（不让它们变孤儿），createThread 记录 prompt 失败", () => {
    const detachStart = serviceSource.indexOf("  detachThread(");
    assert.ok(detachStart >= 0);
    const detach = serviceSource.slice(detachStart, detachStart + 1600);
    assert.match(detach, /detached:/u);
    assert.match(detach, /worktree/u);
    const create = provisioningRegion("createThread");
    assert.match(create, /thread\/prompt-failed/u);
    assert.match(create, /promptFailed/u);
  });

  it("searchLibraryFiles 遍历多个 dirs（不再只看 dirs[0]）", () => {
    const start = serviceSource.indexOf("async searchLibraryFiles(");
    assert.ok(start >= 0);
    const region = serviceSource.slice(start, start + 4000);
    assert.match(region, /for \(const dir of dirs/u);
    assert.match(region, /dirsSearched/u);
  });

  it("写盘失败会通知（lastSaveError/onSaveError）", () => {
    const storeSource = readFileSync(join(here, "..", "lib", "store.js"), "utf8");
    assert.match(storeSource, /lastSaveError/u);
    assert.match(storeSource, /onSaveError\?\.\(/u);
  });
});

describe("审查 P2（第四批）回归防线", () => {
  it("PR 失败次数真的落盘（give-up 上限才会触发）", () => {
    const start = prFlowSource.indexOf("const tryCount = Number(thread.prAttempts ?? 0) + 1;");
    assert.ok(start >= 0);
    const region = prFlowSource.slice(start, start + 400);
    assert.match(region, /prAttempts: tryCount/u);
  });

  it("不再保留没有调用者的 canAutoMerge（死代码已清）", () => {
    const autoprSource = readFileSync(join(here, "..", "lib", "autopr.js"), "utf8");
    assert.doesNotMatch(autoprSource, /export function canAutoMerge/u);
  });
});

describe("审查 P2（第五批）：删除项目的事务顺序", () => {
  it("manifest 先写、内容搬完再删记录；失败路径有回滚", () => {
    const start = deletionSource.indexOf("  async function deleteProject(");
    assert.ok(start >= 0, "deleteProject 现在在 lib/project-deletion.js");
    const region = deletionSource.slice(start, start + 7000);
    const manifestAt = region.indexOf("manifest(false)");
    const moveAt = region.indexOf("moveInto(preview.contentDir");
    const removeAt = region.indexOf("store.removeProject(id)");
    assert.ok(manifestAt > 0 && moveAt > manifestAt, "manifest 必须在搬内容之前");
    assert.ok(removeAt > moveAt, "删记录必须在内容搬完之后");
    assert.match(region, /rmSync\(trashDir/u); // 失败路径清理回收站残留
    assert.match(region, /renameSync\(`\$\{trashDir\}\/content`, preview\.contentDir\)/u);
    // 无目录项目的 workspaces 目录同样是插件资产：进回收站、失败时一起回滚
    assert.match(region, /moveInto\(preview\.workspaceDir/u);
    assert.match(region, /renameSync\(`\$\{trashDir\}\/workspace`, preview\.workspaceDir\)/u);
    // 事务里 detachSession 只跑一次（以前复制粘贴成两遍）
    assert.equal(region.split("detachSession(thread.sessionId)").length - 1, 1);
  });
});

describe("最终自查补漏", () => {
  it("openPr 数提交也用线程 worktree（多目录不再误报 no-commits）", () => {
    const start = prFlowSource.indexOf("async function openPr(");
    assert.ok(start >= 0, "openPr 现在在 lib/pr-flow.js");
    const region = prFlowSource.slice(start, start + 1500);
    assert.match(region, /pickRepoRoot\(/u);
    assert.doesNotMatch(region, /project\.dirs\[0\]/u);
  });

  it("归档只做元数据操作：不删 worktree/分支（删除不可逆，可恢复语义要成立）", () => {
    const region = methodRegion(serviceSource, "archiveProject");
    assert.doesNotMatch(region, /cleanupBranches\(/u);
    assert.match(region, /project\/archived/u);
    assert.match(region, /skipped-non-destructive/u);
    assert.match(region, /cleanup: null/u);
  });

  it("详情页只在从未加载时显示整页 loading（静默刷新不换掉内容）", () => {
    const raw = readClientHalfSource();
    assert.match(raw, /if \(data\.loading && !data\.progress\)/u);
  });
});

describe("剩余审查项", () => {
  it("routine 更新：按宿主**真实契约**判失败（{code:schedule_not_found|conflict} / 抛错），不写本地", () => {
    // 复审 F1：宿主从不用 {ok:false} 表达失败（失败是抛错或返回 {code}），
    // 以前那两条 `ok === false` 断言保护的是一个永远不成立的分支。
    const region = routineRegion("updateRoutine");
    assert.match(region, /classifyHostScheduleResult\(/u);
    assert.match(region, /create-rejected/u);
    assert.match(region, /schedule-rejected/u);
    assert.doesNotMatch(region, /created\.ok === false/u);
  });

  it("progress 的产物列表只取一次（不再每行克隆）", () => {
    const start = serviceSource.indexOf("const autoRetryEnabled = store.getProject(projectId)");
    assert.ok(start >= 0);
    const region = serviceSource.slice(start, start + 4000);
    assert.match(region, /const artifactRefs = store\.listArtifactRefs\(projectId\)/u);
    assert.doesNotMatch(region, /row\.artifacts = store\s*\n?\s*\.listArtifactRefs/u);
  });
});

describe("第二轮独立复审修复（P0/P1）", () => {
  const executeSource = readFileSync(join(here, "..", "lib", "execute.js"), "utf8");

  it("合并按钮的授权来自「这一次点击」，不再被项目级 danger 开关挡住（B-1b）", () => {
    // 客户端：合并按钮的 disabled 不能再读 danger.autoMerge（那是**模型发起**合并的开关）
    const mergeButtonAt = clientSource.indexOf('"data-projects-thread-pr-merge"');
    assert.ok(mergeButtonAt > 0, "找不到合并按钮");
    const region = clientSource.slice(Math.max(0, mergeButtonAt - 1200), mergeButtonAt + 2400);
    assert.doesNotMatch(
      region,
      /policy\?\.danger\?\.autoMerge/u,
      "UI 合并按钮不该再由 danger.autoMerge 门控（点击本身就是这一次的授权）",
    );
    // 宿主：授权判定要显式传 authorized / quietFolder 两个来源
    const mergeStart = prFlowSource.indexOf("async function mergePr(");
    assert.ok(mergeStart > 0);
    const hostRegion = prFlowSource.slice(mergeStart, mergeStart + 2200);
    assert.match(hostRegion, /authorized: confirm === true/u, "点击即授权的来源要显式传给判定");
    assert.match(hostRegion, /isQuietFolder\(/u, "要读「本文件夹不再询问」标记");
  });

  it("审批合并与 UI 用同一个仓库解析（线程 worktree 优先）与同一套 assessMergePr", () => {
    assert.match(executeSource, /pickRepoRoot\(/u);
    const mergeStart = executeSource.indexOf('if (approval.action === "merge") {');
    const mergeRegion = executeSource.slice(mergeStart, mergeStart + 2500);
    assert.match(mergeRegion, /pickRepoRoot\(/u, "合并仓库必须从线程 worktree 解析");
    assert.doesNotMatch(mergeRegion, /project\.dirs\[0\]/u);
    // 合并执行分支与 UI 按钮必须共用**同一份**判据（2026-11-30 抽成 lib/merge-flow.js）。
    // 判据从「写死函数名」升级为「两侧都从 merge-flow 取，且字段清单只有一处」——
    // 这样改名不会再假红，而**真的各写一份**会红（字段清单重复出现）。
    const execStart = executeSource.indexOf("// merge：走 gh pr merge");
    assert.ok(execStart >= 0);
    const execRegion = executeSource.slice(execStart, execStart + 4200);
    assert.match(execRegion, /assessMerge\(/u, "审批路径必须共用改动量/CI/批准判据");
    assert.match(executeSource, /from "\.\/merge-flow\.js"/u, "审批路径必须从 merge-flow 取内核");
    assert.match(prFlowSource, /from "\.\/merge-flow\.js"/u, "UI 路径必须从 merge-flow 取内核");
    // 字段清单只能有一处（merge-flow.js）；两条路径若各自硬编码，这里会数到 >1 或 0。
    const fieldLiteral =
      /isDraft,mergeable,state,statusCheckRollup,reviews,additions,deletions,changedFiles/gu;
    const fieldCount =
      (executeSource.match(fieldLiteral) ?? []).length +
      (prFlowSource.match(fieldLiteral) ?? []).length;
    assert.equal(fieldCount, 0, "两条路径不应各自硬编码 PR 字段清单（应只存在于 merge-flow.js）");
    const mergeFlowSource = readFileSync(join(here, "..", "lib", "merge-flow.js"), "utf8");
    assert.equal(
      (mergeFlowSource.match(fieldLiteral) ?? []).length,
      1,
      "merge-flow.js 里 PR 字段清单必须恰好一处",
    );
    // 不再读不存在的 policy.danger.merge（注释里提到是可以的，读法不行）
    assert.doesNotMatch(executeSource, /policy\?\.danger\?\.merge|policy\.danger\?\.merge/u);
  });

  it("delete-project 审批 await 真实结果，失败不能报 executed", () => {
    const start = executeSource.indexOf('approval.action === "delete-project"');
    assert.ok(start >= 0);
    const region = executeSource.slice(start, start + 1600);
    assert.match(region, /= await deleteProject\(/u);
    assert.match(region, /executed: false/u);
  });

  it("直推保护分支在执行前也做 refname 校验（不只 planCommand）", () => {
    const start = executeSource.indexOf('approval.action === "push-protected-branch"');
    assert.ok(start >= 0);
    const region = executeSource.slice(start, start + 1200);
    assert.match(region, /checkSafePushRef\(/u);
    assert.doesNotMatch(region, /dirs\?\.\[0\]/u);
  });

  it("归档钩子（宿主 session-archived）也查 threadBusy，不删在跑会话的 worktree", () => {
    const region = methodRegion(serviceSource, "onSessionArchived");
    assert.match(region, /liveSessionFacts\(/u);
    assert.match(region, /this\.threadBusy\(/u);
    assert.match(region, /worktree\/reclaim-skipped/u);
  });

  it("threadStates 与 buildThreadRow 同口径（宿主 archived/running/pending）", () => {
    const region = methodRegion(serviceSource, "threadStates");
    assert.match(region, /archivedIds/u);
    assert.match(region, /resolveLiveRunning\(/u);
    assert.match(region, /settleState\(/u);
  });

  it("回收站条目拒绝 '.'（join 后就是回收站根）", () => {
    const start = projectTrashSource.indexOf("  function deleteTrashEntry(");
    assert.ok(start >= 0, "deleteTrashEntry 现在在 lib/project-trash.js");
    const region = projectTrashSource.slice(start, start + 900);
    assert.match(region, /entryId === "\."/u);
  });

  it("mergePr 先判全部门禁再 pr ready（草稿转正不再是失败前的副作用）", () => {
    // 判据（2026-11-30 第 197 轮）：`preDraft` 那段必须先把 `isDraft: false` 的副本判一遍，
    // 而 `pr ready` 必须出现在它之后。抽 `merge-flow.js` 后调用名从 `assessMergePr` 变成 `assessMerge`——
    // 所以这里**不再写死函数名**，改成断言「非草稿副本 + 顺序」两个语义点（避免同样的守卫再次因改名假红）。
    const region = prFlowRegion("mergePr");
    const preAt = region.indexOf("isDraft: false");
    const readyAt = region.indexOf('"pr", "ready"');
    assert.ok(preAt > 0, "必须先构造非草稿副本（isDraft: false）预判其余门禁");
    assert.ok(readyAt > preAt, "pr ready 必须在预判之后（否则草稿转正成了失败前的副作用）");
  });
});

describe("删除确认框默认焦点统一（约定 §7.4.2：主按钮回车即执行）", () => {
  const clientSource = readClientHalfSource();
  it("列表行删除弹窗：焦点在「确认删除」，取消按钮不再抢默认焦点", () => {
    const cancelStart = clientSource.indexOf('"data-projects-row-delete-cancel": ""');
    assert.ok(cancelStart >= 0);
    const cancelRegion = clientSource.slice(Math.max(0, cancelStart - 260), cancelStart + 260);
    assert.doesNotMatch(cancelRegion, /data-modal-autofocus/u);
    const confirmStart = clientSource.indexOf('"data-projects-row-delete-confirm": ""');
    const confirmRegion = clientSource.slice(confirmStart, confirmStart + 320);
    assert.match(confirmRegion, /data-modal-autofocus/u);
  });
});

describe("第 3 轮复审 P0/P1 守卫", () => {
  const threadSource = readFileSync(join(here, "..", "lib", "thread.js"), "utf8");
  const executeSourceForGate = readFileSync(join(here, "..", "lib", "execute.js"), "utf8");

  it("reclaim worktree 前用 --ignored 判非空（.env/缓存不随目录删除）", () => {
    const start = threadSource.indexOf("export async function reclaimThreadWorktree");
    const region = threadSource.slice(start, start + 1800);
    assert.match(region, /"status",\s*"--porcelain",\s*"--ignored"/u);
  });

  it("deleteProject 的 manifest 记录 workspaceDir，回滚先搬回再清回收站", () => {
    const region = deletionRegion("deleteProject");
    assert.match(region, /workspaceDir: preview\.workspaceDir/u);
    assert.match(region, /rollbackMoves/u);
    assert.match(region, /movedMoves/u);
  });

  it("restoreTrash 把 workspace 搬回去（不是只恢复 content）", () => {
    const start = projectTrashSource.indexOf("  function restoreTrash(");
    assert.ok(start >= 0, "restoreTrash 现在在 lib/project-trash.js");
    const region = projectTrashSource.slice(start, start + 4200);
    assert.match(region, /restoreDir\("workspace"/u);
    assert.match(region, /workspaces/u);
  });

  it("cleanupBranches 删 worktree 需要 confirm 并写 worktree/removed 审计", () => {
    const start = branchCleanupSource.indexOf("  async function cleanupBranches(");
    assert.ok(start >= 0, "cleanupBranches 现在在 lib/branch-cleanup.js");
    const region = branchCleanupSource.slice(start, start + 8000);
    assert.match(region, /const willDelete = dryRun === false && options\?\.confirm === true/u);
    assert.match(region, /action: "worktree\/removed"/u);
    assert.doesNotMatch(
      region,
      /if \(!dryRun\) \{\s*const removed = await runGit\(\["worktree", "remove"/u,
    );
  });

  it("threadBusy 显式接收 sessionId（store 原始记录没有该字段）", () => {
    const start = serviceSource.indexOf("  threadBusy(thread, states, sessionId)");
    assert.ok(start >= 0);
    assert.match(
      serviceSource.slice(start, start + 300),
      /String\(sessionId \?\? thread\?\.sessionId/u,
    );
    const archived = methodRegion(serviceSource, "onSessionArchived");
    const busyAt = archived.indexOf("this.threadBusy(record, live.states, sessionId)");
    const archivedAt = archived.indexOf('setThreadState(sessionId, "archived")');
    assert.ok(busyAt > 0 && archivedAt > busyAt, "busy 判定必须在改成 archived 之前");
  });

  it("actionDirectory 对 merge 也按 worktree/dir 解析（deny 不被 dirs[0] 绕过）", () => {
    assert.match(executeSourceForGate, /String\(action\) === "merge"/u);
    const gateStart = executeSourceForGate.indexOf("const gateThread = gateThreads.find");
    assert.ok(gateStart >= 0);
    const region = executeSourceForGate.slice(gateStart, gateStart + 1200);
    assert.match(region, /approval\.action === "merge"/u);
    assert.match(region, /pickRepoRoot\(/u);
  });
});

describe("第 3 轮 UI 复审补充：行菜单点击不能打开详情", () => {
  const client = readClientHalfSource();
  it("项目行 onClick 忽略行内按钮/菜单的冒泡", () => {
    const start = client.indexOf('"data-projects-row": project.id');
    assert.ok(start >= 0);
    const region = client.slice(start, start + 1800);
    assert.match(region, /closest\?\.\(/u);
    assert.match(region, /\[role=menuitem\]/u);
  });
});

describe("2026-11-28 审计：接线守卫（第二批）", () => {
  it("AUD-PROJ-05：openPr 的 merge 决策交给审批队列，不再落到「push + gh pr create」", () => {
    const region = prFlowRegion("openPr");
    assert.match(region, /decision\.action === "merge"/u);
    assert.match(region, /appendApproval\(\{/u);
    assert.match(region, /action: "merge"/u);
    assert.match(region, /merge\/awaiting-approval/u);
    // merge 分支必须在「push + gh pr create」之前 return（否则会重复开 PR）
    const mergeIndex = region.indexOf('decision.action === "merge"');
    const pushIndex = region.indexOf('runGit(["push", "-u", "origin"');
    assert.ok(mergeIndex >= 0 && pushIndex > mergeIndex, "merge 处理必须早于 push/创建 PR");
    // ciState 要能从线程记录读（否则 auto-merge 档永远停在 wait-ci）
    assert.match(region, /options\?\.ciState \?\? thread\.ciState/u);
  });

  it("AUD-PROJ-04/19：周预算进入暂停闸 + token 入账走合并写盘", () => {
    const region = methodRegion(serviceSource, "enforceTokenBudget");
    assert.match(region, /checkWeeklyTokenBudget\(/u, "周超支也要暂停项目");
    assert.match(region, /reconcileSchedules\(projectId, "pause"\)/u, "暂停要停宿主定时");
    // token 入账不再每条全量 save()，改 saveSoon
    const usageAnchor = serviceSource.indexOf("addTokenUsage(usageProject.id, tokens, nowMs)");
    assert.ok(usageAnchor >= 0);
    const around = serviceSource.slice(usageAnchor, usageAnchor + 420);
    assert.match(around, /saveSoon\(250\)/u);
    assert.doesNotMatch(around, /this\.store\.save\(\);/u);
  });

  it("AUD-PROJ-14：policy 变更审计覆盖 repoGrants / preapprove / pr.tier", () => {
    const region = methodRegion(serviceSource, "updateProject");
    assert.match(region, /grantsChanged/u);
    assert.match(region, /preapproveChanged/u);
    assert.match(region, /prTierChanged/u);
  });

  it("AUD-PROJ-08：启动时回收过期占位", () => {
    assert.match(serviceSource, /releaseStaleApprovals\(/u);
  });

  it("AUD-PROJ-07：listApprovals 返回带影响面的行", () => {
    const region = methodRegion(serviceSource, "listApprovals");
    assert.match(region, /withApprovalImpact\(/u);
  });

  it("AUD-PROJ-24：默认模型写入口做可用性校验，createThread 把失败带到回执", () => {
    for (const name of ["setThreadDefaults", "setCoordinatorDefaults"]) {
      const region = methodRegion(serviceSource, name);
      assert.match(region, /assertModelUsable\(/u, `${name} 写前校验模型`);
    }
    const region = provisioningSource.slice(
      provisioningSource.indexOf("// F42：新线程套用项目级默认模型"),
    );
    assert.match(region.slice(0, 1400), /modelWarning/u, "失败要能被界面看到，不能只写审计");
  });

  it("AUD-PROJ-11：restoreTrash 校验 manifest 里的 project.id", () => {
    const startRestore = projectTrashSource.indexOf("  function restoreTrash(");
    assert.ok(startRestore >= 0, "restoreTrash 现在在 lib/project-trash.js");
    const region = projectTrashSource.slice(startRestore);
    assert.match(region, /isSafeRecordKey\(/u);
    assert.match(region, /unsafe project id/u);
  });
});

describe("AUD-HIST-06：无协调者时不再每轮写 wake/skipped", () => {
  it("maybeWakeCoordinator 的 no-coordinator 分支走限频审计，不再直接 appendAudit+save", () => {
    const region = wakeRegion("maybeWakeCoordinator");
    assert.match(region, /noteWakeSkip\(project\.id, "no-coordinator"/u);
    assert.doesNotMatch(
      region,
      /reason: "no-coordinator"/u,
      "无协调者分支不能再直接写一条无上限的审计",
    );
    // 步数预算的跳过同样限频
    assert.match(region, /noteWakeSkip\(project\.id, stepVerdict\.reason/u);
    // 没有协调者时**不要构造信封**（省上下文渲染）
    const early = region.indexOf('noteWakeSkip(project.id, "no-coordinator"');
    const envelope = region.indexOf("buildEnvelope({");
    assert.ok(early >= 0 && envelope > early, "无协调者必须早于信封构造就返回");
  });

  it("noteWakeSkip 用纯函数判定 + 内存水位，且写盘一次", () => {
    const region = wakeRegion("noteWakeSkip");
    assert.match(region, /shouldRecordWakeSkip\(/u);
    assert.match(region, /wakeSkipAudit/u);
    assert.match(region, /limited: true/u);
    assert.match(serviceSource, /this\.wakeSkipAudit = new Map\(\)/u);
  });

  it("项目详情：没有协调者时显示「唤醒不会执行」提示（AUD-HIST-06 ②）", () => {
    assert.match(
      clientSource,
      /"data-projects-coordinator-wake-hint"/u,
      "coordinator 卡空态必须有提示锚点",
    );
    assert.match(clientSource, /detail\.coordinatorNoWake/u);
  });
});

describe("复审 F1/F2/F3/F4/F5：契约与顺序修正", () => {
  it("F1：全仓不再向宿主发送 patch.status（宿主只认 active:boolean）", () => {
    assert.doesNotMatch(
      serviceSource,
      /patch:\s*\{\s*status:/u,
      "宿主 SchedulePatch 没有 status 字段，发了会被静默忽略（假成功）",
    );
    const schedulesSource = readFileSync(join(here, "..", "lib", "schedules.js"), "utf8");
    assert.doesNotMatch(schedulesSource, /patch:\s*\{\s*status:/u);
    // 唯一的启停写入口是 hostActivePatch（防止再手写一份 patch 字面量）
    assert.doesNotMatch(routineEngineSource, /patch:\s*\{\s*status:/u);
    assert.match(routineEngineSource, /hostActivePatch\(/u);
    assert.match(schedulesSource, /hostActivePatch\(/u);
    // 反向契约：宿主不用 {ok:false} 表达失败，改用分类函数
    const updateRoutine = routineRegion("updateRoutine");
    assert.match(updateRoutine, /classifyHostScheduleResult\(/u);
    assert.doesNotMatch(updateRoutine, /edited\.ok === false/u);
  });

  it("F2：deleteProject 先校验（preview/busy）再删宿主定时", () => {
    const region = deletionRegion("deleteProject");
    const previewAt = region.indexOf("previewDeleteProject(");
    const busyAt = region.indexOf("busy.length > 0");
    const reconcileAt = region.indexOf('reconcileSchedules(id, "delete")');
    assert.ok(previewAt >= 0 && busyAt > previewAt, "preview 在 busy 之前");
    assert.ok(
      reconcileAt > busyAt,
      "删宿主定时必须在 preview/busy 校验之后（否则删除被拒时定时已被静默删掉）",
    );
    // 无 schedule 服务时不阻断，但要留审计
    assert.match(region, /schedules-unavailable/u);
    // 错误文案要可操作（指向宿主页面）
    assert.match(region, /Automation tasks/u);
  });

  it("F2：preview 影响面带宿主定时计数", () => {
    const region = deletionRegion("previewDeleteProject");
    assert.match(region, /collectHostSchedules\(/u);
    assert.match(region, /hostScheduleCount/u);
  });

  it("F3：unarchiveProject 与 archive 对称恢复宿主定时", () => {
    const region = methodRegion(serviceSource, "unarchiveProject");
    assert.match(region, /reconcileSchedules\(id, "resume"\)/u);
  });

  it("F4：PR 卡有「继续 PR 流程」入口，覆盖 auto-merge 审批闭环", () => {
    assert.match(clientSource, /"data-projects-thread-pr-continue"/u);
    // 入口必须调 createPr（openPr 的唯一 UI 调用方），否则 merge 决策仍不可达
    const anchor = clientSource.indexOf('"data-projects-thread-pr-continue"');
    const around = clientSource.slice(anchor, anchor + 900);
    assert.match(around, /createPrFor\(/u);
    // 「已排入合并审批」是正向回执，不能当失败提示
    assert.match(clientSource, /merge\/awaiting-approval/u);
    assert.match(clientSource, /detail\.prPendingApproval/u);
  });

  it("F5：设置页预算包含 weeklyTokens；死导出已删", () => {
    assert.match(clientSource, /"weeklyTokens",/u);
    const budgetSource = readFileSync(join(here, "..", "lib", "budget.js"), "utf8");
    assert.doesNotMatch(budgetSource, /TOKEN_BUDGET_FIELDS/u, "零引用的死导出应删除");
  });

  it("F6c：noDirHint 文案指向项目专用工作区（不再是数据根本身）", () => {
    assert.match(clientSource, /workspaces\/<id>/u);
    // 中文文案不能再写「跑在插件的数据目录里」
    assert.doesNotMatch(clientSource, /线程会跑在插件的数据目录里/u);
  });
});

describe("第 2 轮复审（N1/N5/N11）：契约与文案", () => {
  it("N1：runRoutineNow 任何宿主 code 都不算成功（含 schedule_execution_pending）", () => {
    const region = routineRegion("runRoutineNow");
    assert.match(region, /ranOutcome\.code !== ""/u, "任何 code 都不是任务条目");
    assert.match(region, /run-failed/u, "没投递就不能写 run-now 成功历史");
  });

  it("N5：继续 PR 流程在「不满足条件」时给中性文案，不报开 PR 失败", () => {
    assert.match(clientSource, /detail\.prNotReady/u);
    const anchor = clientSource.indexOf('"data-projects-thread-pr-continue"');
    assert.ok(anchor >= 0);
    // 判定包含 none/give-up/wait-ci/update 四种决策
    const region = clientSource.slice(
      clientSource.indexOf("const notReady ="),
      clientSource.indexOf("const notReady =") + 400,
    );
    assert.match(region, /"none"/u);
    assert.match(region, /"give-up"/u);
    assert.match(region, /"wait-ci"/u);
    assert.match(region, /"update"/u);
  });

  it("N11：patch.status 守卫扫全部 lib/*.js（不是只看两个文件）", () => {
    const libDir = join(here, "..", "lib");
    const offenders = readdirSync(libDir)
      .filter((file) => file.endsWith(".js"))
      .filter((file) => /patch:\s*\{\s*status:/u.test(readFileSync(join(libDir, file), "utf8")));
    assert.deepEqual(offenders, [], "任何 lib 文件都不许向宿主发 patch.status");
  });
});

describe("文案不当协议：线程创建的失败分类必须看结构化字段", () => {
  it("client 不解析 warning 前缀，改用 promptFailed / promptFailureReason", () => {
    const client = readClientHalfSource();
    assert.doesNotMatch(client, /warning\.startsWith\("prompt-failed:"\)/u, "不许按文案前缀分类");
    assert.match(client, /created\?\.promptFailed === true/u, "分类要看结构化 flag");
    const provisioning = readFileSync(join(here, "..", "lib", "thread-provisioning.js"), "utf8");
    assert.match(provisioning, /promptFailureReason/u, "宿主要把失败原因放进结构化字段");
  });
});
