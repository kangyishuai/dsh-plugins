// @ts-check
// **Routine（定时任务）引擎**：把「六档频率」的项目 routine 映射成宿主的 `schedule`，并负责执行。
//
// 为什么从 service.js 抽出来：这是全仓库**唯一**大量直连宿主 `schedule.*` 的地方
// （创建/更新/启停/删除/立即执行/历史），每处都要「先建再改、必须回读、失败留痕」；
// 分散在 6000 行的 service 里时，任何一处漏掉回读都会变成「假成功」。抽出来后：
//   - 宿主的可用性与契约判定只有一处（`scheduleHost`/`scheduleEntry`/`holdSchedulePaused`）；
//   - 「本地记录 vs 宿主定时」的漂移风险集中在这里读。
//
// 依赖面全部显式注入：取 store、数据根、宿主时区、宿主的 schedule 服务、协调者与线程投递。

import { projectCwd } from "./paths.js";
import { prepareProjectCwdSync } from "./private-storage.js";
import {
  appendRoutineHistory,
  buildRoutineTiming,
  describeRoutineFrequency,
  describeScheduleStatus,
  historyFromDelivery,
  MANUAL_COST_HINT,
  mergeRoutineEditInput,
  newRoutineId,
  planRoutineHostAction,
  planRoutineUpdate,
  ROUTINE_COST_HINT,
  validateRoutineInput,
} from "./routines.js";
import {
  checkProjectAcceptsAutomation,
  classifyHostScheduleResult,
  hostActivePatch,
  reconcileHostSchedules,
  scheduleTargetForDirectory,
} from "./schedules.js";

/**
 * 无目录项目 workspace 准备失败：写审计并返回明确的失败 reason（不调用宿主 schedule.create/update）。
 * @param {any} store
 * @param {string} action
 * @param {Record<string, any>} fields
 * @param {{ ok: false, reason: string, detail: string }} prepared
 * @returns {{ ok: false, reason: string }}
 */
function routineWorkspaceFailure(store, action, fields, prepared) {
  store.appendAudit({
    action,
    ...fields,
    reason: prepared.reason,
    detail: prepared.detail.slice(0, 200),
  });
  store.save();
  return { ok: false, reason: prepared.reason };
}

/**
 * 准备 routine 的会话 cwd；无目录项目 workspace 不可用时写审计并返回失败结果，否则返回 null。
 * @param {any} store
 * @param {string} dataRoot
 * @param {any} project
 * @param {string} cwd
 * @param {string} action
 * @param {Record<string, any>} fields
 * @returns {{ ok: false, reason: string } | null}
 */
function ensureRoutineWorkspace(store, dataRoot, project, cwd, action, fields) {
  const prepared = prepareProjectCwdSync(dataRoot, project, cwd);
  if (prepared.ok) return null;
  return routineWorkspaceFailure(store, action, fields, prepared);
}

/**
 * @param {{
 *   getStore: () => any,
 *   dataRoot: string,
 *   hostTimeZone: () => string,
 *   scheduleHost: () => any,
 *   workspaceRegistry: () => any,
 *   ensureCoordinator: (projectId: string) => Promise<any>,
 *   promptThread: (sessionId: string, text: string) => Promise<any>,
 * }} input
 */
export function createRoutineEngine(input) {
  const { getStore, dataRoot, hostTimeZone, scheduleHost, ensureCoordinator, promptThread } = input;

  /** @returns {any} 宿主的 schedule（按 `ctx.get()` 判空） */

  /**
   * 一条 routine 的宿主侧状态（`schedule.view`），拿不到就如实说没有。
   * @param {string} scheduleId
   * @returns {Promise<any|undefined>}
   */
  async function scheduleEntry(scheduleId) {
    if (scheduleId === "") return undefined;
    const schedule = scheduleHost();
    if (!schedule || typeof schedule.view !== "function") return undefined;
    try {
      return await schedule.view({ id: scheduleId });
    } catch {
      return undefined;
    }
  }

  /**
   * 把一条刚建好的宿主定时**按住**（`patch.active:false`），并回读确认真的 paused。
   *
   * AUD-PROJ-02 的回归修正：暂停/归档项目下新建自动档 routine 时，条目要存在（可停用/可删/
   * 可回读），但不能到点投递。宿主 `create` 没有 `active` 字段（见 docs/runtime §14 的
   * `ScheduleCreateInput`），所以先建再改；**必须回读**——只看「没抛错」会把假成功当成功。
   * @param {string} scheduleId @param {any} schedule
   * @returns {Promise<{ ok: boolean, reason: string }>}
   */
  async function holdSchedulePaused(scheduleId, schedule) {
    if (scheduleId === "") return { ok: false, reason: "no-schedule-id" };
    if (!schedule || typeof schedule.edit !== "function") {
      return { ok: false, reason: "schedule-unavailable" };
    }
    try {
      const edited = await schedule.edit({
        id: scheduleId,
        action: "update",
        patch: hostActivePatch("pause"),
      });
      const outcome = classifyHostScheduleResult(edited);
      if (outcome.kind !== "task") return { ok: false, reason: outcome.code || outcome.kind };
      if (outcome.status !== "paused") {
        return { ok: false, reason: `status-${outcome.status || "unknown"}` };
      }
      return { ok: true, reason: "" };
    } catch (error) {
      return {
        ok: false,
        reason: String(/** @type {any} */ (error)?.message ?? error).slice(0, 160),
      };
    }
  }

  /**
   * F36：Routines 视图（列表 + 每条 routine 的宿主状态 + 历史 + 成本提示）。
   * @param {string} projectId
   * @returns {Promise<any>}
   */
  async function routinesView(projectId) {
    const store = getStore();
    const project = store.getProject(projectId);
    if (!project) throw new Error(`projects: unknown project ${projectId}`);
    const schedule = scheduleHost();
    const available = Boolean(schedule && typeof schedule.create === "function");
    /** @type {any[]} */
    const routines = [];
    for (const routine of store.listRoutines(projectId)) {
      const entry = await scheduleEntry(routine.scheduleId);
      const status = describeScheduleStatus(entry, routine.enabled !== false);
      routines.push({
        ...routine,
        description: describeRoutineFrequency(routine),
        status,
        lastDelivery: entry?.lastDelivery ?? null,
        hostStatus: entry?.status ?? (routine.scheduleId === "" ? "manual" : "missing"),
      });
    }
    return {
      projectId,
      available,
      reason: available ? "" : "schedule-unavailable",
      costHint: ROUTINE_COST_HINT,
      manualHint: MANUAL_COST_HINT,
      timeZone: hostTimeZone(),
      routines,
      // AUD-PROJ-01：这里展示的也该是「定时任务实际会在哪个目录里跑」，与投递 cwd 同源。
      projectDir: projectCwd(project, dataRoot),
    };
  }

  /**
   * F36：新建 routine。先建宿主 schedule（自动档），再落本地记录；本地失败时把宿主条目删掉（补偿）。
   * @param {string} projectId @param {any} input
   * @returns {Promise<any>}
   */
  async function createRoutine(projectId, input) {
    const store = getStore();
    const project = store.getProject(projectId);
    if (!project) throw new Error(`projects: unknown project ${projectId}`);
    const checked = validateRoutineInput({
      ...(input && typeof input === "object" ? input : {}),
      timeZone: hostTimeZone(),
    });
    if (!checked.ok) return { ok: false, reason: checked.reason };
    const value = checked.value;
    const timing = buildRoutineTiming(value.frequency, {
      time: value.time,
      weekday: value.weekday,
      dayOfMonth: value.dayOfMonth,
      timeZone: hostTimeZone(),
    });
    if (!timing.ok) return { ok: false, reason: timing.reason };
    const routineId = newRoutineId();
    /** @type {any} */
    let scheduleId = "";
    // 项目被暂停/归档时，宿主条目建完就按成 paused（见下面的 holdSchedulePaused）。
    let heldPaused = false;
    const schedule = scheduleHost();
    if (timing.timing !== null) {
      // AUD-PROJ-02：暂停/归档的项目不能再「到点自动投递（= 花 token）」。
      // 回归修正（2026-11-28）：以前这里是**硬拒绝**，结果是「用了暂停项目的用户在建完
      // routine 之后看不到任何行，也没有可回读的状态」——静默死锁。真金白银的风险是
      // 「到点自动投递」，所以改成：照常建宿主条目，随后立刻把它按成 paused
      // （`holdSchedulePaused`）；恢复项目时 `resumeProject` 的对账会放开它。
      // 手动档没有宿主条目，根本不会自己花钱，不涉及这一段。
      const gate = checkProjectAcceptsAutomation(project);
      if (!schedule || typeof schedule.create !== "function") {
        return { ok: false, reason: "schedule-unavailable" };
      }
      // AUD-PROJ-01：定时投递的会话 cwd 统一走 projectCwd（绝不回落插件数据根）。
      const cwd = projectCwd(project, dataRoot);
      // 无目录项目 workspace 准备失败必须中止（不调用 schedule.create）；用户目录保持原语义。
      const workspaceFailure = ensureRoutineWorkspace(
        store,
        dataRoot,
        project,
        cwd,
        "routine/create-failed",
        { projectId, frequency: value.frequency },
      );
      if (workspaceFailure) return workspaceFailure;
      try {
        const created = await schedule.create({
          title: `[${String(project.name ?? projectId)}] ${value.name}`.slice(0, 120),
          prompt: value.instructions,
          timing: timing.timing,
          target: await scheduleTargetForDirectory(cwd, input.workspaceRegistry),
        });
        scheduleId = String(created?.id ?? "");
      } catch (error) {
        store.appendAudit({
          action: "routine/create-failed",
          projectId,
          frequency: value.frequency,
          reason: String(/** @type {any} */ (error)?.message ?? error).slice(0, 160),
        });
        store.save();
        return {
          ok: false,
          reason: String(/** @type {any} */ (error)?.message ?? error).slice(0, 200),
        };
      }
      if (scheduleId === "") return { ok: false, reason: "schedule/no-id" };
      // AUD-PROJ-02（回归修正）：暂停/归档项目下新建的自动档「建但按住」——条目存在、
      // 可停用/可删除/可回读，但宿主侧是 paused，不会到点投递。按不住就撤掉条目并如实报错
      // （宁可不建，也不留一条会花钱的孤儿）。
      if (!gate.ok) {
        const held = await holdSchedulePaused(scheduleId, schedule);
        if (!held.ok) {
          if (typeof schedule.edit === "function") {
            try {
              await schedule.edit({ id: scheduleId, action: "delete" });
            } catch {
              /* 撤不掉：下面把 scheduleId 写进审计，用户能在宿主侧清理 */
            }
          }
          store.appendAudit({
            action: "routine/create-failed",
            projectId,
            frequency: value.frequency,
            reason: "hold-paused-failed",
            detail: held.reason,
            scheduleId,
          });
          store.save();
          return { ok: false, reason: `schedule/${held.reason || "hold-paused-failed"}` };
        }
        heldPaused = true;
      }
    }
    try {
      const added = store.addRoutine(projectId, {
        id: routineId,
        name: value.name,
        instructions: value.instructions,
        frequency: value.frequency,
        time: value.time ?? "09:00:00",
        weekday: value.weekday,
        dayOfMonth: value.dayOfMonth,
        timeZone: hostTimeZone(),
        cron: timing.expression,
        enabled: true,
        spaceId: String(projectId),
        scheduleId,
        createdAt: new Date().toISOString(),
        lastRunAt: "",
        history: [],
      });
      store.appendAudit({
        action: "routine/created",
        projectId,
        routineId,
        frequency: value.frequency,
        scheduleId,
        // 暂停/归档项目下建的那条会被按成 paused（本地 enabled 仍是 true，
        // 恢复项目时对账会放开它）——审计里要能区分，不然看起来像「建了就生效了」。
        heldPaused,
      });
      store.save();
      const entry = await scheduleEntry(scheduleId);
      return {
        ok: true,
        routine: {
          ...added.routine,
          description: describeRoutineFrequency(added.routine),
          status: describeScheduleStatus(entry, added.routine.enabled !== false),
        },
        scheduleId,
        heldPaused,
        timing: timing.timing,
      };
    } catch (error) {
      // 补偿：本地没落成，宿主那条要撤掉，否则会静默继续花 token
      if (scheduleId !== "" && schedule && typeof schedule.edit === "function") {
        try {
          await schedule.edit({ id: scheduleId, action: "delete" });
        } catch {
          /* 补偿失败：下面的错误里会带 routine 记录，让用户能在宿主侧清理 */
        }
      }
      return {
        ok: false,
        reason: String(/** @type {any} */ (error)?.message ?? error).slice(0, 200),
      };
    }
  }

  /**
   * 编辑一条 routine（指令/频率/时间）：先同步宿主定时，再改本地记录——
   * 宿主改失败就整体失败，绝不出现「本地说 10:00、宿主还按 09:00 投递」的漂移。
   * @param {string} projectId @param {string} routineId @param {any} input
   */
  async function updateRoutine(projectId, routineId, input) {
    const store = getStore();
    const project = store.getProject(String(projectId ?? ""));
    if (!project) throw new Error(`projects: unknown project ${projectId}`);
    const routine = store
      .listRoutines(project.id)
      .find((/** @type {any} */ item) => String(item.id) === String(routineId));
    if (!routine) return { ok: false, reason: "routine/not-found" };
    const planned = planRoutineUpdate({
      ...mergeRoutineEditInput(routine, input ?? {}),
      timeZone: hostTimeZone(),
    });
    if (!planned.ok) return { ok: false, reason: planned.reason };
    // 定时↔手动必须真的建/删宿主定时：只 update 会让「改成手动」继续按旧频率烧 token，
    // 而「手动改成每天」因为原本没有 scheduleId 会变成永不投递。
    const wantsTiming = Object.hasOwn(planned.hostPatch, "timing");
    const action = planRoutineHostAction({
      scheduleId: String(routine.scheduleId ?? ""),
      wantsTiming,
    });
    // AUD-PROJ-02：只有「手动 → 自动档」（action=create）会**新开**一条会投递的宿主定时，
    // 暂停/归档项目下不能让它真的开始投递（否则 pause 之后还能靠编辑 routine 重新打开花钱的路径）。
    // 回归修正（2026-11-28）：与 createRoutine 同一处置——**建但按住**（paused），不硬拒绝
    // （硬拒绝会让用户在暂停项目里改不动任何 routine，而拒绝理由只在一次性的消息条上闪过）。
    // 改指令 / 改成手动 / 删除都是收窄或无害，照旧放行。
    let heldPaused = false;
    if (action === "create") {
      const automationGate = checkProjectAcceptsAutomation(project);
      heldPaused = !automationGate.ok;
    }
    const schedule = scheduleHost();
    let nextScheduleId = String(routine.scheduleId ?? "");
    if (action === "delete" || action === "update") {
      // 编辑已有宿主 schedule（target 是宿主保存的旧路径）也要校验当前 workspace：
      // 无目录项目 workspace 变成 symlink/不可用时必须中止，不能继续调用 schedule.edit。
      if (action === "update") {
        const cwd = projectCwd(project, dataRoot);
        const workspaceFailure = ensureRoutineWorkspace(
          store,
          dataRoot,
          project,
          cwd,
          "routine/update-failed",
          { projectId: project.id, routineId },
        );
        if (workspaceFailure) return workspaceFailure;
      }
      if (!schedule || typeof schedule.edit !== "function") {
        return { ok: false, reason: "schedule-unavailable" };
      }
      try {
        const edited = await schedule.edit(
          action === "delete"
            ? { id: nextScheduleId, action: "delete" }
            : { id: nextScheduleId, action: "update", patch: planned.hostPatch },
        );
        // 宿主契约：拒绝是**抛错**或返回 `{code:'schedule_not_found'|'schedule_conflict'}`，
        // 没有 `{ok:false}` 这种形状（以前判 ok 的分支永远不成立 → 本地/宿主偷偷漂移）。
        const outcome = classifyHostScheduleResult(edited);
        if (outcome.kind === "not-found" || outcome.kind === "conflict") {
          store.appendAudit({
            action: "routine/update-failed",
            projectId: project.id,
            routineId,
            reason: `${action}-rejected`,
            detail: outcome.code,
          });
          store.save();
          return { ok: false, reason: `schedule/${outcome.code}` };
        }
      } catch (error) {
        store.appendAudit({
          action: "routine/update-failed",
          projectId: project.id,
          routineId,
          reason: action,
          detail: String(/** @type {any} */ (error)?.message ?? error).slice(0, 200),
        });
        store.save();
        return { ok: false, reason: "schedule-failed" };
      }
      if (action === "delete") nextScheduleId = "";
    } else if (action === "create") {
      if (!schedule || typeof schedule.create !== "function") {
        return { ok: false, reason: "schedule-unavailable" };
      }
      // AUD-PROJ-01：定时投递的会话 cwd 统一走 projectCwd（绝不回落插件数据根）。
      const cwd = projectCwd(project, dataRoot);
      // 无目录项目 workspace 准备失败必须中止（不调用 schedule.create）；用户目录保持原语义。
      const workspaceFailure = ensureRoutineWorkspace(
        store,
        dataRoot,
        project,
        cwd,
        "routine/update-failed",
        { projectId: project.id, routineId },
      );
      if (workspaceFailure) return workspaceFailure;
      try {
        const created = await schedule.create({
          title: `[${String(project.name ?? project.id)}] ${String(planned.local.name)}`.slice(
            0,
            120,
          ),
          prompt: String(planned.local.instructions),
          timing: planned.hostPatch.timing,
          target: await scheduleTargetForDirectory(cwd, input.workspaceRegistry),
        });
        // 宿主 `create` 失败是**抛错**（契约里没有 {ok:false}）；返回形状是任务条目。
        // 拿不到 id 就当创建没落地，别继续写本地记录（否则本地/宿主漂移）。
        const createdOutcome = classifyHostScheduleResult(created);
        if (createdOutcome.kind !== "task" || String(created?.id ?? "") === "") {
          store.appendAudit({
            action: "routine/update-failed",
            projectId: project.id,
            routineId,
            reason: "create-rejected",
            detail: createdOutcome.code || "no-id",
          });
          store.save();
          return { ok: false, reason: "schedule-rejected" };
        }
        nextScheduleId = String(created.id);
      } catch (error) {
        store.appendAudit({
          action: "routine/update-failed",
          projectId: project.id,
          routineId,
          reason: "create",
          detail: String(/** @type {any} */ (error)?.message ?? error).slice(0, 200),
        });
        store.save();
        return { ok: false, reason: "schedule-failed" };
      }
      if (nextScheduleId === "") return { ok: false, reason: "schedule/no-id" };
      if (heldPaused) {
        const held = await holdSchedulePaused(nextScheduleId, schedule);
        if (!held.ok) {
          try {
            await schedule.edit({ id: nextScheduleId, action: "delete" });
          } catch {
            /* 撤不掉：审计里带 scheduleId，用户能在宿主侧清理 */
          }
          store.appendAudit({
            action: "routine/update-failed",
            projectId: project.id,
            routineId,
            reason: "hold-paused-failed",
            detail: held.reason,
            scheduleId: nextScheduleId,
          });
          store.save();
          return { ok: false, reason: `schedule/${held.reason || "hold-paused-failed"}` };
        }
      }
    }
    const written = store.patchRoutine(project.id, routineId, {
      ...planned.local,
      scheduleId: nextScheduleId,
    });
    store.appendAudit({
      action: "routine/updated",
      projectId: project.id,
      routineId,
      frequency: planned.local.frequency,
      hostAction: action,
      scheduleId: nextScheduleId,
      heldPaused,
    });
    store.save();
    return { ok: true, routine: written.routine, hostAction: action, heldPaused };
  }

  /**
   * F36：启停（宿主侧 paused/active + 本地 enabled 双写，回读宿主 status）。
   * @param {string} projectId @param {string} routineId @param {boolean} enabled
   * @returns {Promise<any>}
   */
  async function setRoutineEnabled(projectId, routineId, enabled) {
    const store = getStore();
    const routine = store
      .listRoutines(projectId)
      .find((/** @type {any} */ item) => item.id === routineId);
    if (!routine) return { ok: false, reason: "routine/not-found" };
    const project = store.getProject(String(projectId ?? ""));
    if (!project) throw new Error(`projects: unknown project ${projectId}`);
    // AUD-PROJ-02 回归修正：暂停/归档项目里点「启用」不能真把宿主条目放开——否则
    // 「停用 → 启用」一步就绕过了项目暂停，条目在项目仍 paused 时继续到点烧 token。
    // 本地 `enabled` 照实写（恢复项目时对账会放开它），宿主这一侧强制留在 paused。
    const holdPaused = enabled === true && !checkProjectAcceptsAutomation(project).ok;
    const schedule = scheduleHost();
    let hostResult = "manual";
    if (routine.scheduleId !== "") {
      if (!schedule || typeof schedule.edit !== "function")
        return { ok: false, reason: "schedule-unavailable" };
      try {
        // 复审 F1：宿主 SchedulePatch 只认 `active: boolean`（以前写 `{status}` 被静默忽略，
        // Routines 的启停从 0.10.x 起其实从未生效过）。这里也必须判返回值，不能当成功。
        const edited = await schedule.edit({
          id: routine.scheduleId,
          action: "update",
          patch: hostActivePatch(enabled === true && !holdPaused ? "resume" : "pause"),
        });
        const outcome = classifyHostScheduleResult(edited);
        if (outcome.kind === "not-found" || outcome.kind === "conflict") {
          return { ok: false, reason: `schedule/${outcome.code || outcome.kind}` };
        }
        hostResult = enabled === true && !holdPaused ? "active" : "paused";
        // 按住之后回读一次，别把「发了 patch 但宿主没变」当成功
        if (holdPaused && outcome.kind === "task" && outcome.status !== "paused") {
          return { ok: false, reason: `schedule/status-${outcome.status || "unknown"}` };
        }
      } catch (error) {
        return {
          ok: false,
          reason: `schedule/edit-failed:${String(/** @type {any} */ (error)?.message ?? error).slice(0, 160)}`,
        };
      }
    }
    const updated = store.patchRoutine(projectId, routineId, { enabled: enabled === true });
    store.appendAudit({
      action: "routine/toggle",
      projectId,
      routineId,
      enabled: enabled === true,
      hostResult,
      // 项目暂停/归档时「启用」只是把本地开关打开，宿主条目仍按住（恢复项目才放开）。
      heldPaused: holdPaused,
    });
    store.save();
    const entry = await scheduleEntry(routine.scheduleId);
    return {
      ok: true,
      routine: {
        ...updated.routine,
        description: describeRoutineFrequency(updated.routine),
        status: describeScheduleStatus(entry, enabled === true),
      },
      hostResult,
      heldPaused: holdPaused,
    };
  }

  /**
   * F36：删除（先删宿主条目，再删本地；宿主删失败就不动本地，避免留下会花钱的孤儿）。
   * @param {string} projectId @param {string} routineId
   * @returns {Promise<any>}
   */
  async function deleteRoutine(projectId, routineId) {
    const store = getStore();
    const routine = store
      .listRoutines(projectId)
      .find((/** @type {any} */ item) => item.id === routineId);
    if (!routine) return { ok: false, reason: "routine/not-found" };
    const schedule = scheduleHost();
    if (routine.scheduleId !== "") {
      if (!schedule || typeof schedule.edit !== "function")
        return { ok: false, reason: "schedule-unavailable" };
      try {
        const removedHost = await schedule.edit({ id: routine.scheduleId, action: "delete" });
        const outcome = classifyHostScheduleResult(removedHost);
        // `deleted:false + schedule_not_found` = 宿主里本来就没有：目标已达成，不算失败。
        if (outcome.kind === "conflict") {
          return { ok: false, reason: "schedule/schedule_conflict" };
        }
      } catch (error) {
        return {
          ok: false,
          reason: `schedule/delete-failed:${String(/** @type {any} */ (error)?.message ?? error).slice(0, 160)}`,
        };
      }
    }
    const removed = store.removeRoutine(projectId, routineId);
    store.appendAudit({
      action: "routine/deleted",
      projectId,
      routineId,
      removed: removed.removed,
    });
    store.save();
    return { ok: true, ...removed };
  }

  /**
   * F36：Run now（宿主 `schedule.run` 会真投递 = 真花一次模型调用；手动档也要有一个能跑的路径）。
   * @param {string} projectId @param {string} routineId
   * @returns {Promise<any>}
   */
  async function runRoutineNow(projectId, routineId) {
    const store = getStore();
    const project = store.getProject(projectId);
    if (!project) throw new Error(`projects: unknown project ${projectId}`);
    const routine = store
      .listRoutines(projectId)
      .find((/** @type {any} */ item) => item.id === routineId);
    if (!routine) return { ok: false, reason: "routine/not-found" };
    const schedule = scheduleHost();
    const at = new Date().toISOString();
    if (routine.scheduleId !== "" && schedule && typeof schedule.run === "function") {
      try {
        const ran = await schedule.run({ id: routine.scheduleId });
        // 宿主 `run` 的失败形状是 `{code:'schedule_not_found'|'schedule_execution_pending'}`
        // （不抛错），以前会把「没投递」当成功写进历史。
        const ranOutcome = classifyHostScheduleResult(ran);
        // N1：宿主 `run` 的**任何 `code`** 都不是任务条目——`schedule_execution_pending`
        // 表示这次请求被 admission 挡住（同一条任务另一次执行占着），以前会被当成功写
        // lastRunAt/历史（假成功）。只有 kind==="task" 且无 code 才算真的投递了。
        if (ranOutcome.kind !== "task" || ranOutcome.code !== "") {
          store.patchRoutine(projectId, routineId, {
            history: appendRoutineHistory(routine, {
              at,
              status: "run-failed",
              message: String(ranOutcome.code || ranOutcome.kind),
              source: "run-now",
            }),
          });
          store.appendAudit({
            action: "routine/run-failed",
            projectId,
            routineId,
            reason: String(ranOutcome.code || ranOutcome.kind),
          });
          store.save();
          return { ok: false, reason: `schedule/${ranOutcome.code || ranOutcome.kind}` };
        }
        store.patchRoutine(projectId, routineId, {
          lastRunAt: at,
          history: appendRoutineHistory(routine, {
            at,
            status: "run-now",
            message: "通过宿主 schedule.run 投递（会跑一次模型）",
            source: "run-now",
          }),
        });
        store.appendAudit({ action: "routine/run-now", projectId, routineId, via: "schedule" });
        store.save();
        return { ok: true, via: "schedule", at };
      } catch (error) {
        const reason = String(/** @type {any} */ (error)?.message ?? error).slice(0, 200);
        store.patchRoutine(projectId, routineId, {
          history: appendRoutineHistory(routine, {
            at,
            status: "run-failed",
            message: reason,
            source: "run-now",
          }),
        });
        store.appendAudit({ action: "routine/run-failed", projectId, routineId, reason });
        store.save();
        return { ok: false, reason };
      }
    }
    // 手动档：没有宿主条目，直接往协调器会话投一条（协调器不存在就先建）
    const coordinator = await ensureCoordinator(projectId);
    const sessionId = String(coordinator?.sessionId ?? "");
    if (sessionId === "") return { ok: false, reason: "routine/no-target-session" };
    try {
      await promptThread(sessionId, routine.instructions);
      store.patchRoutine(projectId, routineId, {
        lastRunAt: at,
        history: appendRoutineHistory(routine, {
          at,
          status: "run-now",
          message: `投递到协调器会话 ${sessionId.slice(0, 10)}（会跑一次模型）`,
          source: "run-now",
        }),
      });
      store.appendAudit({
        action: "routine/run-now",
        projectId,
        routineId,
        via: "coordinator",
        sessionId,
      });
      store.save();
      return { ok: true, via: "coordinator", sessionId, at };
    } catch (error) {
      const reason = String(/** @type {any} */ (error)?.message ?? error).slice(0, 200);
      store.patchRoutine(projectId, routineId, {
        history: appendRoutineHistory(routine, {
          at,
          status: "run-failed",
          message: reason,
          source: "run-now",
        }),
      });
      store.save();
      return { ok: false, reason };
    }
  }

  /**
   * F36：History（宿主 `schedule.history` 的投递记录 + 本地 Run now 记录，合起来按时间倒序）。
   * @param {string} projectId @param {string} routineId
   * @returns {Promise<any>}
   */
  async function routineHistory(projectId, routineId) {
    const store = getStore();
    const routine = store
      .listRoutines(projectId)
      .find((/** @type {any} */ item) => item.id === routineId);
    if (!routine) return { ok: false, reason: "routine/not-found" };
    const schedule = scheduleHost();
    /** @type {any[]} */
    const deliveries = [];
    let retention = null;
    let hostAvailable = false;
    if (routine.scheduleId !== "" && schedule && typeof schedule.history === "function") {
      try {
        const result = await schedule.history({ id: routine.scheduleId, limit: 20 });
        hostAvailable = true;
        retention = result?.retention ?? null;
        for (const record of Array.isArray(result?.records) ? result.records : []) {
          deliveries.push({ ...historyFromDelivery(record), source: "host" });
        }
      } catch {
        hostAvailable = false;
      }
    }
    const local = (Array.isArray(routine.history) ? routine.history : []).map(
      (/** @type {any} */ row) => ({ ...row, source: row.source || "local" }),
    );
    const rows = [...deliveries, ...local]
      .filter((/** @type {any} */ row) => typeof row.at === "string" && row.at !== "")
      .sort((/** @type {any} */ left, /** @type {any} */ right) => (left.at < right.at ? 1 : -1))
      .slice(0, 20);
    return {
      ok: true,
      routineId,
      scheduleId: routine.scheduleId,
      hostAvailable,
      retention,
      rows,
    };
  }

  /**
   * AUD-PROJ-02：把项目状态对应的处置应用到**宿主定时任务**上。
   *
   * routines 与 schedule 档提醒每次投递 = 一次模型调用（`docs/runtime §14`）。以前
   * pause/archive/delete 只改本地元数据，宿主条目照旧到点投递、继续花 token，而且这批
   * 投递出来的 session 不在 `state.threads` 里，连项目 token 桶都不计——预算闸也管不到。
   *
   * 失败语义：**暂停/恢复**失败只记审计（项目状态已经改了，下一次动作还能再对账）；
   * **删除**失败要往上抛——否则项目记录没了，就再也没有入口去停那批还在烧 token 的条目。
   * @param {string} projectId
   * @param {"pause"|"archive"|"resume"|"delete"} action
   * @returns {Promise<{ ok: boolean, planned: string, handled: any[], failures: any[], skipped: string[], unavailable?: number }>}
   */
  async function reconcileSchedules(projectId, action) {
    const store = getStore();
    const project = store.getProject(projectId);
    if (!project) return { ok: true, planned: "none", handled: [], failures: [], skipped: [] };
    const result = await reconcileHostSchedules({
      project,
      action,
      schedule: scheduleHost(),
      onAudit: (/** @type {any} */ entry) => {
        store.appendAudit({ projectId, ...entry });
      },
    });
    if (result.handled.length > 0 || result.failures.length > 0) {
      store.appendAudit({
        action: "project/schedules-reconciled",
        projectId,
        op: result.planned,
        handled: result.handled.length,
        failures: result.failures.map((/** @type {any} */ item) => ({
          scheduleId: item.scheduleId,
          kind: item.kind,
          reason: item.reason,
        })),
      });
      store.save();
    }
    return result;
  }

  return {
    scheduleEntry,
    holdSchedulePaused,
    routinesView,
    createRoutine,
    updateRoutine,
    setRoutineEnabled,
    deleteRoutine,
    runRoutineNow,
    routineHistory,
    reconcileSchedules,
  };
}
