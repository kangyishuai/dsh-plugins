// @ts-check
// 冒烟脚本共用的**异步原语**：`sleep` 与 `waitUntil`。
//
// 为什么单独一个模块：`sleep` 在 19 个脚本里各写一份（三种写法语义相同），
// `waitUntil` 是「轮询到条件成立」的通用形态——两者都是「等」这件事的实现。
// 集中之后语义只有一个：**轮询而不是固定等待**（固定 sleep 在慢机器/首次编译时会偶发不足）。

/**
 * 等一段时间。
 *
 * 只用于「让出事件循环 / 给 UI 一点渲染时间」；**等外部效果发生请用 {@link waitUntil}**——
 * 固定等待在慢机器上就是偶发红的来源。
 * @param {number} ms
 * @returns {Promise<void>}
 */
export function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * 轮询直到 `probe()` 返回真值（或超时）。
 *
 * `probe` 抛错视为「还没好」——冒烟里最常见的形态是「元素还没出现」，
 * 让异常中断轮询只会把偶发问题变成必现失败。
 * @template T
 * @param {() => Promise<T> | T} probe
 * @param {{ timeoutMs?: number, stepMs?: number }} [options]
 * @returns {Promise<T | null>} 成功返回 `probe()` 的值，超时返回 null
 */
export async function waitUntil(probe, options = {}) {
  const timeoutMs = options.timeoutMs ?? 12000;
  const stepMs = options.stepMs ?? 200;
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    let value = null;
    try {
      value = await probe();
    } catch {
      value = null;
    }
    if (value) return value;
    if (Date.now() >= deadline) return null;
    await sleep(stepMs);
  }
}
