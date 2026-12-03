// @ts-check
// 显示格式的唯一规格：字节数与 token 数（B-8）。
//
// 为什么要有这个文件：同一个语义在四个包里有五份实现（projects / session-delete / artifacts /
// advisor / btw），单位名（KB vs KiB）、精度（1 位 vs 0 位）、非法值（"0 B" vs "?"）各不相同。
// 统一后这里当**参考实现**：各包里的副本必须与它逐样本一致，由
// scripts/test/format-canonical.test.js 守（提取各实现源码求值后对比，不靠人评审）。
//
// 规格（两处 UI 都按同一张表用户可见）：
//   字节：0/非法 → "0 B"；<1024 → 四舍五入整数 B；否则按 1024 进档 KB/MB/GB/TB，
//         缩放后 <10 保留 1 位小数（去尾 .0）、≥10 取整；999.5 进位到下一档。
//   token：<1000 → 整数；否则按 1000 进档 K/M/B/T，缩放后 <100 保留 1 位（去尾 .0）、
//         ≥100 取整；999.5 进位到下一档。

const BYTE_UNITS = ["B", "KB", "MB", "GB", "TB"];
const TOKEN_UNITS = [
  { scale: 1e3, suffix: "K" },
  { scale: 1e6, suffix: "M" },
  { scale: 1e9, suffix: "B" },
  { scale: 1e12, suffix: "T" },
];

/** @param {number} value */
const trimZero = (value) => {
  const text = value.toFixed(1);
  return text.endsWith(".0") ? text.slice(0, -2) : text;
};

/**
 * @param {unknown} bytes
 * @returns {string}
 */
export function formatBytesCanonical(bytes) {
  const value = Number(bytes);
  if (!Number.isFinite(value) || value <= 0) return "0 B";
  if (value < 1024) return `${Math.round(value)} B`;
  let scaled = value / 1024;
  let index = 1;
  while (scaled >= 999.5 && index < BYTE_UNITS.length - 1) {
    scaled /= 1024;
    index += 1;
  }
  return `${scaled < 10 ? trimZero(scaled) : String(Math.round(scaled))} ${BYTE_UNITS[index]}`;
}

/**
 * @param {unknown} tokens
 * @returns {string}
 */
export function formatTokensCanonical(tokens) {
  const value = Math.max(0, Math.round(Number(tokens) || 0));
  if (value < 1000) return String(value);
  let index = 0;
  for (let i = 0; i < TOKEN_UNITS.length; i += 1) {
    if (value >= TOKEN_UNITS[i].scale) index = i;
  }
  let scaled = value / TOKEN_UNITS[index].scale;
  if (index < TOKEN_UNITS.length - 1 && scaled >= 999.5) {
    index += 1;
    scaled = value / TOKEN_UNITS[index].scale;
  }
  return `${scaled < 100 ? trimZero(scaled) : String(Math.round(scaled))}${TOKEN_UNITS[index].suffix}`;
}

/** 参考样本（各包副本必须与这些输出一致；新增档位时同步扩表）。 */
export const CANONICAL_SAMPLES = {
  bytes: [
    0,
    1,
    512,
    1023,
    1024,
    1536,
    10_240,
    1_048_576,
    1_572_864,
    10_485_760,
    1_073_741_824,
    1_099_511_627_776,
    1_099_511_627_776 * 2,
    -1,
    Number.NaN,
  ],
  tokens: [0, 1, 999, 1000, 1234, 12_345, 123_456, 999_999, 1_000_000, 1_234_567, 3_400_000_000],
};
