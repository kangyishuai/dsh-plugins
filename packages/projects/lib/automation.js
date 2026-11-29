// @ts-check
// **后台自动化**：五条生命周期的启停与扫描（审计 P2 的 automation supervisor）。
//
//   · auto-resolve：每天一次，把「N 天无活动」的项目视图标记为 resolved；
//   · auto-retry：线程失败后挂一个重试定时器（单例/重查/限次由 lib 的调度器负责）；
//   · PR 轮询：开关 → 定时器 → 一次遍历（遍历本身在 `pr-poll-runner.js`）；
//   · 提醒：定时器生命周期在 `reminder-timers.js`；这里只管启动时的 arm；
//   · 唤醒：对账在 `coordinator-wake.js`。
//
// 为什么集中到一处：这些定时器共享同一个纪律——**进程内资源、`unref()`、dispose 时全部停掉、
// 单例防重入**。散在 7000 行的 service 里时，「谁启动了它、谁负责停」很难一眼看清。
//
// 依赖面全部是端口：取 store、日志、视图标记、调度器、PR 轮询状态与遍历入口。

import { planAutoResolve } from "./autoresolve.js";
import { deriveState, mergeRecord } from "./overview.js";
import { nextPollDelay } from "./pr-poll.js";

/**
 * @param {{
 *   getStore: () => any,
 *   logger?: { info?: (message: string) => void, warn?: (message: string) => void },
 *   markViewResolved: (sessionId: string) => any,
 *   autoRetryScheduler: any,
 *   views: Map<string, any>,
 *   prPoll: { timer: any, running: boolean, lastAt: number, lastResult: any, failures: number, inFlight: boolean, lastFailure: string },
 *   prPollState: () => any,
 *   pollPrs: () => Promise<any>,
 *   timerSlot: { autoResolveTimer?: any },
 * }} input
 */
export function createAutomation(input) {
  const {
    getStore,
    logger,
    markViewResolved,
    autoRetryScheduler,
    views,
    prPoll,
    prPollState,
    pollPrs,
    timerSlot,
  } = /** @type {any} */ (input);

  /**
   * F29：每日一次的自动 resolve 检查（启动时也跑一次）。
   * 只改「无活动 ≥ N 天」的线程；写审计 `thread/auto-resolved` 并同步内存视图
   * （否则下一次 progress 会拿旧的失败视图把状态推回去）。
   * @param {number} [now]
   * @returns {{ ok: true, checked: number, resolved: { projectId: string, sessionId: string, days: number, idleDays: number }[] }}
   */
  function runAutoResolve(now = Date.now()) {
    const store = getStore();
    const projects = store.listProjects();
    const plan = planAutoResolve(projects, store.state?.threads ?? {}, now);
    if (plan.targets.length === 0) return { ok: true, checked: plan.checked, resolved: [] };
    /** @type {{ projectId: string, sessionId: string, days: number, idleDays: number }[]} */
    const done = [];
    for (const target of plan.targets) {
      try {
        store.setThreadResolved(target.sessionId, true);
        store.appendAudit({
          action: "thread/auto-resolved",
          projectId: target.projectId,
          sessionId: target.sessionId,
          days: target.days,
          idleDays: target.idleDays,
        });
        markViewResolved(target.sessionId);
        done.push(target);
      } catch (error) {
        logger?.warn?.(
          `[projects] auto resolve failed for ${target.sessionId.slice(0, 18)}: ${String(/** @type {any} */ (error)?.message ?? error).slice(0, 120)}`,
        );
      }
    }
    if (done.length > 0) store.save();
    return { ok: true, checked: plan.checked, resolved: done };
  }

  /**
   * RPC 入口：手动跑一次自动 resolve 检查（设置页/排障/冒烟用；与每日 timer 同一份逻辑）。
   */
  function checkAutoResolve() {
    return runAutoResolve(Date.now());
  }

  /** F29：每日一次的 timer（幂等；dispose 时清掉）。 */
  function startAutoResolveTimer() {
    if (timerSlot !== null && timerSlot !== undefined) return;
    const timer = setInterval(
      () => {
        try {
          runAutoResolve(Date.now());
        } catch (error) {
          logger?.warn?.(
            `[projects] auto resolve timer failed: ${String(/** @type {any} */ (error)?.message ?? error).slice(0, 160)}`,
          );
        }
      },
      24 * 60 * 60 * 1000,
    );
    // Node 里 unref 让测试/CLI 进程能退出；宿主进程不靠这个 timer 存活。
    timer?.unref?.();
    timerSlot.autoResolveTimer = timer;
  }

  /**
   * 后台扫描：对「当前视图判定为 failed 且重试未超限」的线程挂重试定时器。
   * 调度器内部会再单例/重查/限次，所以这里重复调用是安全的。
   */
  function scanAutoRetry() {
    const store = getStore();
    if (!store) return;
    for (const project of store.listProjects()) {
      if (project.state !== "active") continue;
      if (project.policy?.autoRetry !== true) continue;
      for (const thread of store.listThreads(project.id)) {
        const sessionId = String(thread?.sessionId ?? "");
        if (sessionId === "") continue;
        if (Number(thread?.autoRetryCount ?? 0) >= 2) continue;
        const view = mergeRecord(views.get(sessionId), thread);
        const state = deriveState(view);
        if (state !== "failed") continue;
        // 新鲜度窗口：只对「最近 15 分钟内失败」的线程重试。
        // 否则冷启动会把几天前的陈旧失败也自动「继续」，白烧 token。
        const lastActivity = Number(view.lastActivityAt ?? 0);
        if (lastActivity > 0 && Date.now() - lastActivity > 15 * 60_000) continue;
        autoRetryScheduler.schedule(sessionId);
      }
    }
  }

  /**
   * 给某个线程挂失败自动重试（调度器负责单例/重查/上限）。
   * @param {string} _projectId @param {string} sessionId
   */
  function scheduleAutoRetry(_projectId, sessionId) {
    autoRetryScheduler.schedule(String(sessionId));
  }

  /**
   * F21：起/停轮询定时器（幂等）。由宿主 `start()` 与设置开关驱动；dispose 时清掉。
   * @param {boolean} [enabled]
   */
  function setPrPolling(enabled) {
    const on = enabled !== false;
    if (prPoll.timer !== null) {
      clearTimeout(prPoll.timer);
      prPoll.timer = null;
    }
    prPoll.running = on;
    if (!on) return prPollState();
    const tick = async () => {
      if (!prPoll.running) return;
      try {
        await pollPrs();
      } catch (error) {
        prPoll.failures += 1;
        logger?.warn?.(
          `[projects] pr poll failed: ${String(/** @type {any} */ (error)?.message ?? error).slice(0, 160)}`,
        );
      }
      if (!prPoll.running) return;
      const delay = nextPollDelay({ failures: prPoll.failures });
      prPoll.timer = setTimeout(() => void tick(), delay);
      if (typeof prPoll.timer?.unref === "function") prPoll.timer.unref();
    };
    prPoll.timer = setTimeout(() => void tick(), nextPollDelay({ failures: 0 }));
    if (typeof prPoll.timer?.unref === "function") prPoll.timer.unref();
    return prPollState();
  }

  return {
    runAutoResolve,
    checkAutoResolve,
    startAutoResolveTimer,
    scanAutoRetry,
    scheduleAutoRetry,
    setPrPolling,
  };
}
