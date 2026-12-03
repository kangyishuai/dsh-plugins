// @ts-check
// 可读性格式化：成本行里的 token 数。
//
// 为什么单独一个模块：它被 `run-advisor.js` 的成本行用，也被单测直接验证「不允许出现 1234.0k」。
// `btw` 有一份口径相同但档位更全的实现（`btw/lib/format.js`，K/M/B/T）。两个包**不共享运行时依赖**
// （ADR 0025：插件包之间不共享依赖，用规范副本 + 守卫），所以各留一份；行为对齐记录在
// `docs/architecture/tasks.md §5` 的 B-8 条目里。

/**
 * 自适应 token 数：999 → "999"；1234 → "1.2k"；1_234_567 → "1.2M"。
 *
 * 负数、NaN、非数字一律按 0 处理（宁可显示 0 也不显示 NaN）。
 * @param {unknown} value
 * @returns {string}
 */
export function formatTokens(value) {
  const number = Math.max(0, Math.round(Number(value) || 0));
  if (number < 1000) return String(number);
  const units = [
    { scale: 1e3, suffix: "K" },
    { scale: 1e6, suffix: "M" },
    { scale: 1e9, suffix: "B" },
    { scale: 1e12, suffix: "T" },
  ];
  let index = 0;
  for (let i = 0; i < units.length; i += 1) {
    if (number >= units[i].scale) index = i;
  }
  let scaled = number / units[index].scale;
  if (index < units.length - 1 && scaled >= 999.5) {
    index += 1;
    scaled = number / units[index].scale;
  }
  const text = scaled < 100 ? scaled.toFixed(1).replace(/\.0$/u, "") : String(Math.round(scaled));
  return `${text}${units[index].suffix}`;
}
