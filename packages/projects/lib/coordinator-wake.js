// @ts-check
// **协调者唤醒**：线程推进后判断「是否该给协调者投递一个信封」，以及重启后的对账。
//
// 为什么从 service.js 抽出来：唤醒是全插件最复杂的**判定链**（单线程步数预算 → 并发闸 →
// 项目级唤醒闸 → 信封构造 → 投递），还要做**限频留痕**（同一项目 6 小时内不重复写审计）。
// 抽出来之后这条链与「谁在跑、何时该说话」的规则集中在一处，service 只做转发与生命周期挂载。
//
// 所有依赖都是端口：取 store、最近消息、会话控制器、上下文渲染器、统计、唤醒闸与留痕状态。

import { checkStepBudget } from "./budget.js";
import { initialStats } from "./observability.js";
import { buildPersona } from "./persona.js";
import { buildEnvelope, decideWake, pendingWakes, shouldRecordWakeSkip } from "./wake.js";

/**
 * @param {{
 *   getStore: () => any,
 *   lastMessages: Map<string, string>,
 *   sessionController: () => any,
 *   stats: Map<string, any>,
 *   wakeGuard: { shouldInject: (wakeId: string) => boolean, size: () => number, reset: () => void },
 *   wakeSkipAudit: Record<string, any>,
 *   logger?: { info?: (message: string) => void, warn?: (message: string) => void },
 *   renderProjectContextFor: (project: any) => string,
 *   renderMemoryIndexFor: (project: any) => string,
 *   renderRecentThreadFor: (project: any, sessionId: string) => string,
 * }} input
 */
export function createCoordinatorWake(input) {
  const {
    getStore,
    lastMessages,
    sessionController,
    stats,
    wakeGuard,
    wakeSkipAudit,
    logger,
    renderProjectContextFor,
    renderMemoryIndexFor,
    renderRecentThreadFor,
  } = input;

  /**
   * AUD-HIST-06：记一条「跳过唤醒」审计，**按项目 + 理由限频**（冷却窗口见
   * `WAKE_SKIP_AUDIT_COOLDOWN_MS`）。返回是否真的写了。
   * @param {string} projectId
   * @param {string} reason
   * @param {Record<string, any>} [extra]
   * @returns {boolean}
   */
  function noteWakeSkip(projectId, reason, extra) {
    const store = getStore();
    const key = `${projectId}:${reason}`;
    const now = Date.now();
    const record = shouldRecordWakeSkip({ lastAt: wakeSkipAudit.get(key), now });
    if (!record) return false;
    wakeSkipAudit.set(key, now);
    if (wakeSkipAudit.size > 1000) wakeSkipAudit.clear(); // 长跑不无限增长
    store.appendAudit({
      action: "wake/skipped",
      projectId,
      reason,
      limited: true,
      ...(extra ?? {}),
    });
    store.save();
    return true;
  }

  /**
   * 线程一轮结束时唤醒协调器（同一轮只唤醒一次）。
   * 失败只记日志，不影响线程本身。
   *
   * AUD-HIST-06：没有协调者的项目**不做任何唤醒工作**，也不每次写审计——
   * 以前每个 `turn/end` 都写一条 `wake/skipped:no-coordinator` 并全量落盘（166KB 重写）。
   * @param {string} sessionId
   * @param {any} view
   */
  async function maybeWakeCoordinator(sessionId, view) {
    try {
      const store = getStore();
      if (!store) return;
      const project = store.projectOfSession(sessionId);
      if (!project) return;
      const coordinatorSessionId = project.coordinatorSessionId;
      if (typeof coordinatorSessionId !== "string" || coordinatorSessionId === "") {
        // 没有协调者 → 没有可投递对象，连信封都不构造（省掉上下文渲染）。
        // 审计限频：第一次留一条可排查，之后同项目 6 小时内静默（AUD-HIST-06）。
        noteWakeSkip(project.id, "no-coordinator", { sessionId });
        return;
      }
      const thread = store
        .listThreads(project.id)
        .find((/** @type {any} */ item) => item.sessionId === sessionId);
      if (!thread) return;
      // 单线程步数预算（规格 §7.7.4）：超限只停唤醒，不杀会话——人还可以继续用
      const stepVerdict = checkStepBudget({
        maxSteps: project.budget?.maxStepsPerThread,
        steps: (stats.get(sessionId) ?? initialStats()).steps,
      });
      if (!stepVerdict.ok) {
        // 同一项目连续多轮超步数时不该每轮写一条（AUD-HIST-06 同款限频）。
        noteWakeSkip(project.id, stepVerdict.reason, {
          sessionId,
          steps: stepVerdict.steps,
          limit: stepVerdict.limit,
        });
        return;
      }

      const turn = Number(view?.turn ?? 0);

      const envelope = buildEnvelope({
        reason: "thread-activity",
        trust: "principal",
        project: { id: project.id, name: project.name },
        thread: {
          sessionId,
          state: view?.state ?? "done",
          turn,
          branch: thread.branch ?? null,
        },
        context: renderProjectContextFor(project),
        // F10：协调者上下文 = 最近消息（report）+ 最近线程（recentThread）+ 记忆索引（memoryIndex）
        memoryIndex: renderMemoryIndexFor(project),
        recentThread: renderRecentThreadFor(project, sessionId),
        // 人格同样走信封：宿主的 runtime-context 投递不到协调器会话（§11.24）
        persona: buildPersona({
          projectName: project.name,
          persona: project.policy?.persona ?? "",
        }),
        report: lastMessages.get(sessionId) ?? "",
        next:
          view?.state === "failed"
            ? "tell the user which thread failed and why, in one sentence"
            : "tell the user the thread's result in one short sentence",
        wakeId: `thread-activity:${sessionId}:${turn}`,
      });

      const decision = decideWake({
        turn,
        lastWakeTurn: Number(thread.lastWakeTurn ?? 0),
        wakeId: envelope.wakeId,
        guard: wakeGuard,
      });
      if (decision !== "send") {
        store.appendAudit({
          action: decision === "skip-dedupe" ? "wake/deduped" : "wake/skipped",
          projectId: project.id,
          sessionId,
          turn,
          wakeId: envelope.wakeId,
          reason: decision,
        });
        store.save();
        return;
      }
      if (wakeGuard.size() > 1000) wakeGuard.reset(); // 长跑不无限增长

      const sc = sessionController();
      if (!sc) return;
      await sc.prompt(
        {
          requestId: `projects-wake-${envelope.wakeId}`,
          sessionId: coordinatorSessionId,
          mode: "queue",
          content: [{ type: "text", text: envelope.text }],
        },
        new AbortController().signal,
      );
      store.setThreadWakeState(sessionId, turn);
      store.appendAudit({
        action: "wake/sent",
        projectId: project.id,
        sessionId,
        turn,
        wakeId: envelope.wakeId,
      });
      store.save();
    } catch (error) {
      logger?.warn?.(
        `[projects] wake failed: ${String(/** @type {any} */ (error)?.message ?? error)}`,
      );
    }
  }

  /**
   * 冷会话唤醒：启动后补发「应用关着时欠下的」协调器信封。
   * 为什么需要：wake 原本只在 turn/end 触发；应用关着时线程跑完，协调器永远不知道。
   * 只处理需要人看的终态（done/failed/waiting-user），且由 decideWake 统一去重。
   * @returns {Promise<{ scanned: number, woken: number }>}
   */
  async function reconcileWakes() {
    const store = getStore();
    let scanned = 0;
    let woken = 0;
    for (const project of store.listProjects()) {
      if (project?.state !== "active") continue;
      if (typeof project.coordinatorSessionId !== "string" || project.coordinatorSessionId === "")
        continue;
      const threads = store.listThreads(project.id);
      scanned += threads.length;
      /** @type {Map<string, any>} */
      const views = new Map();
      for (const thread of threads) {
        const view = views.get(thread.sessionId);
        if (view) views.set(thread.sessionId, view);
      }
      for (const pending of pendingWakes(threads, views)) {
        await maybeWakeCoordinator(pending.sessionId, {
          turn: pending.turn,
          state: pending.state,
        });
        woken += 1;
      }
    }
    if (woken > 0) logger?.info?.(`[projects] cold-session wake: ${woken}/${scanned}`);
    return { scanned, woken };
  }

  return { noteWakeSkip, maybeWakeCoordinator, reconcileWakes };
}
