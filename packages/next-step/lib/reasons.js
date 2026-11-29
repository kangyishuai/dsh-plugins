// @ts-check
// **reason 词表的唯一权威**：这一轮「为什么不出卡 / 为什么失败」的全部合法取值。
//
// 为什么要单独一个模块：这三组原因散落在三个模块里各自写字面量（`gates.js` 的跳过闸、
// `turn-dispatch.js` 的「这一轮不判定」、`service.js` 的失败分支），词表没有任何机械约束——
// 新增一条拼错的 reason 不会有任何测试红，只会在界面上变成一条读不懂的英文短句。
//
// 三组**语义不同，不能合并**（这是它分成三个数组而不是一个枚举的原因）：
//   · SKIP_REASONS      —— 判过了，结论是「不出卡」，界面原样展示给人看；
//   · NO_CONSIDER_REASONS —— 压根没判（子代理回合 / 没有回合），不构成「不出卡」的结论；
//   · FAILURE_REASONS   —— 判过、也想出卡，但生成失败了，界面要翻译成人话（见 client 的两张映射表）。

/** 便宜闸判定「这一轮不出卡」的原因（`cheapSkipReason` 的返回值）。 */
export const SKIP_REASONS = Object.freeze([
  "disabled",
  "paused",
  "no-context",
  "queued",
  "duplicate",
  "budget",
  "turn-error",
  "short-answer",
]);

/** 这一轮「不做判定」的原因：不是结论，只是没进入判定。 */
export const NO_CONSIDER_REASONS = Object.freeze(["subagent", "no-turn"]);

/** 判定要出卡、但生成失败的原因：客户端必须能翻译成用户可读文案。 */
export const FAILURE_REASONS = Object.freeze([
  "budget",
  "cancelled",
  "disabled",
  "exists",
  "hidden",
  "inflight",
  "missing",
  "no-context",
  "no-turn",
  "schema",
  "stale",
  "timeout",
  "ungrounded",
]);
