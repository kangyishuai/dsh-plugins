// @ts-check
// core/closure.js：证据闭包的**策略原语**（ADR 0024 的「结论必须有时效」）。
//
// 为什么单独一个模块：24 小时时效这条业务规则此前写在三处闸门里（逐义务关闭、项目级关闭、
// 关闭后的 stale 扫描），各写一遍天数×时分秒的算术。三处各自的**判定口径**确实不同
// （逐义务要 fail-closed、stale 扫描只看是否超时、项目级会回落到 `at` 字段），所以这里只统一
// 「时效常数」与「时间戳 → 年龄」这两件确定的事，判定留给各闸门——避免把不同语义揉成一个函数。

/**
 * 检查结论的时效窗口：证据抓取超过这个时间，结论一律视为 stale。
 * 改这里就是改所有闸门的时效；不要在调用点重写 24h。
 */
export const CHECK_TTL_MS = 24 * 3600 * 1000;

/**
 * 时间戳 → 年龄（毫秒）。**只接受非空 ISO 字符串**；缺失 / 空串 / 非字符串一律返回 `null`
 * （调用方必须按「不新鲜」处理，不许把 null 当 0）。
 *
 * 为什么不用 `Date.parse(value ?? 0)` 的老写法：`Date.parse("0")` 在 V8 里会被解析成
 * 2000-01-01（不是 NaN），于是「缺失 = 很旧 = stale」只是碰巧成立，读代码的人看不出意图。
 * @param {unknown} value ISO 时间串（记录里也见过 `at` 这类同义字段）
 * @param {number} [now]
 * @returns {number | null}
 */
export function ageOfTimestamp(value, now = Date.now()) {
  if (typeof value !== "string" || value.trim() === "") return null;
  const at = Date.parse(value);
  if (!Number.isFinite(at)) return null;
  const age = now - at;
  return Number.isFinite(age) ? age : null;
}

/**
 * 逐义务关闭的判定（spec/03-acceptance.md §1.3）：必须有 fresh 的 PASS，且实现摘要与义务绑定的一致。
 *
 * 为什么放在这里：这条规则是「证据闭包」的核心，此前埋在 actions 的 40 行里，只有走完
 * store/IO 才能测到。判定是纯函数——给记录就能算出 blockers 与被选中的检查。
 * @param {{
 *   obligation: Record<string, any>,
 *   checks: Array<Record<string, any>>,
 *   checkId?: string,
 *   now?: number,
 *   maxAgeMs?: number,
 * }} input
 * @returns {{ blockers: string[], chosen: Record<string, any> | null }}
 */
export function evaluateObligationClosure(input) {
  const now = input.now ?? Date.now();
  const maxAge = input.maxAgeMs ?? CHECK_TTL_MS;
  const checks = input.checks ?? [];
  // fail-closed：解析不出时间 / 时钟回拨（age < 0）都不算新鲜。
  const fresh = checks.filter((item) => {
    const age = ageOfTimestamp(item.evidenceFetchedAt, now);
    return age !== null && age >= 0 && age <= maxAge;
  });
  /** @type {Record<string, any> | null} */
  const chosen =
    input.checkId == null
      ? (fresh.filter((item) => item.verdict === "pass").at(-1) ?? null)
      : (checks.find((item) => item.id === input.checkId) ?? null);
  /** @type {string[]} */
  const blockers = [];
  if (!chosen) {
    // 没有可用的 PASS：如果存在检查，用最近一条的结论作为原因，便于用户看懂。
    const latest = checks.at(-1);
    if (!latest) blockers.push("no-fresh-check");
    else if (latest.verdict === "pass") blockers.push("stale-check");
    else blockers.push(`check-${latest.verdict}`);
  } else if (chosen.verdict !== "pass") {
    blockers.push(`check-${chosen.verdict}`);
  } else if (!fresh.includes(chosen)) {
    blockers.push("stale-check");
  }
  const ownerDigest = input.obligation?.ownerDigest;
  if (chosen && ownerDigest != null && chosen.implementationDigest !== ownerDigest) {
    blockers.push("implementation-mismatch");
  }
  return { blockers, chosen };
}
