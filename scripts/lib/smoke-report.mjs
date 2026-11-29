// @ts-check
// web 冒烟的**断言报告**：失败怎么打印、进程退出码怎么置。
//
// 为什么单独一个模块：8 个冒烟脚本原本各写一份逐字节相同的 `fail`（打印 `FAIL …` 并置
// `process.exitCode = 1`）。它看起来只有三行，但决定了两件事——**CI 是否判失败**、
// **失败信息长什么样**。抄 8 份时，改其中一份的措辞就会让日志前后不一致。

/**
 * 报一条失败：打印 `FAIL <消息>` 并把进程退出码置 1。
 *
 * 只标记退出码、不 `process.exit()`：脚本要继续把后面的断言跑完，并留下现场
 * （临时 DSH_HOME、宿主日志尾巴），一次性把问题都暴露出来。
 * @param {string} message
 * @returns {void}
 */
export function fail(message) {
  console.error(`FAIL ${message}`);
  process.exitCode = 1;
}
