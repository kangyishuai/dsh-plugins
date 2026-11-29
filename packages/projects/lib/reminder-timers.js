// @ts-check
// **提醒的定时器生命周期**：把「到点要发生的事」挂成宿主进程内的 timer，并负责到点写回。
//
// 为什么从 service.js 抽出来：提醒的**持久化 CRUD**（create/cancel/complete/due/ack）与
// **进程内定时器**是两种职责——前者是数据，后者是「随进程生灭的资源」。抽出来之后：
//   - 定时器与 arming 状态有了明确的拥有者（service 的 dispose 调本模块的 dispose）；
//   - 提前唤醒（setTimeout 2^31 上限）、重启后补投（planReminderRecovery）这些边界只在一处读。
//
// 约定：timer 一律 `unref()`，不阻止进程退出；写到盘上的动作仍由 store 负责。

import { markFired, planReminderRecovery } from "./reminders.js";

/**
 * @param {{
 *   getStore: () => any,
 *   logger?: { info?: (message: string) => void },
 * }} input
 */
export function createReminderTimers(input) {
  const { getStore, logger } = input;

  /** @type {Map<string, any>} 提醒 id → setTimeout 句柄 */
  const timers = new Map();
  /** 上一次 arm 的结论（给 UI/诊断读）。 */
  let arming = { at: 0, armed: 0, overdue: 0 };

  /**
   * F30：按盘上记录重建本机计时器。启动、创建/取消/完成之后都调一次（幂等）。
   * 返回的 `armed/overdue` 是「现在有几条真的在等」的证据，UI 直接显示。
   * @returns {{ at: number, armed: number, overdue: number }}
   */
  function armReminders() {
    for (const timer of timers.values()) {
      try {
        clearTimeout(timer);
      } catch {
        /* ignore */
      }
    }
    timers.clear();
    if (!getStore()) {
      arming = { at: Date.now(), armed: 0, overdue: 0 };
      return arming;
    }
    const pending = getStore()
      .listAllReminders()
      .filter(
        (/** @type {any} */ reminder) => reminder.mode === "timer" && reminder.state === "pending",
      );
    const now = Date.now();
    const plan = planReminderRecovery(pending, now);
    for (const item of plan.arm) {
      const reminder = pending.find((/** @type {any} */ record) => record.id === item.id);
      if (!reminder) continue;
      const projectId = String(reminder.projectId ?? "");
      // setTimeout 的上限是 2^31-1 ms（约 24.8 天）；更远的先挂一段，到点再判断。
      const delay = Math.min(item.delayMs, 2_000_000_000);
      const timer = setTimeout(() => {
        timers.delete(item.id);
        fireReminder(projectId, item.id);
      }, delay);
      timer?.unref?.();
      timers.set(item.id, timer);
    }
    arming = { at: now, armed: plan.arm.length, overdue: plan.overdue.length };
    logger?.info?.(
      `[projects] reminders armed: ${plan.arm.length} (overdue ${plan.overdue.length})`,
    );
    return arming;
  }

  /**
   * F30：一条提醒到点。到期就写回盘（state=fired + unread），没到期就再排一次
   * （`>>>` 上限导致的提前唤醒会走到这里；重启恢复的「关机期间到点」也是这条路径）。
   * @param {string} projectId @param {string} reminderId
   * @returns {any}
   */
  function fireReminder(projectId, reminderId) {
    const store = getStore();
    if (!store) return { ok: false, reason: "store-unavailable" };
    const reminder = store
      .listReminders(projectId)
      .find((/** @type {any} */ item) => item.id === reminderId);
    if (reminder?.state !== "pending") return { ok: false, reason: "reminder/not-pending" };
    const dueAt = Date.parse(String(reminder.at));
    const now = Date.now();
    if (Number.isFinite(dueAt) && dueAt > now) {
      const timer = setTimeout(
        () => {
          timers.delete(reminderId);
          fireReminder(projectId, reminderId);
        },
        Math.min(dueAt - now, 2_000_000_000),
      );
      timer?.unref?.();
      timers.set(reminderId, timer);
      return { ok: false, reason: "reminder/not-due-yet" };
    }
    const patched = store.patchReminder(projectId, reminderId, markFired(reminder, now));
    store.appendAudit({ action: "reminder/fired", projectId, reminderId });
    store.save();
    return { ok: true, reminder: patched.reminder };
  }

  /** 停掉所有定时器（service 的 dispose 调用）。 */
  function dispose() {
    for (const timer of timers.values()) {
      try {
        clearTimeout(timer);
      } catch {
        /* ignore */
      }
    }
    timers.clear();
  }

  return {
    armReminders,
    fireReminder,
    dispose,
    state: () => arming,
  };
}
