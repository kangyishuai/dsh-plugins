// @ts-check
// session-delete 的错误原语：消息归一 + 带 code/details 的失败。
//
// 为什么单独一个模块：`messageOf` 此前在 operations.js 与 recovery.js 各写一份，
// health 段抽出去之后会变成第三份；`failure` 也要给 health 用。两个函数、一处定义。

/**
 * 错误 → 可展示的消息（非 Error 也归一成字符串，日志里不会出现 `[object Object]`）。
 * @param {unknown} error
 * @returns {string}
 */
export function messageOf(error) {
  return error instanceof Error ? error.message : String(error);
}

/**
 * 带稳定错误码的失败（客户端按 code 分支，见 README 的错误码表）。
 * @param {string} code
 * @param {string} message
 * @param {Record<string, unknown>} [details]
 * @returns {Error & { code: string, details?: Record<string, unknown> }}
 */
export function failure(code, message, details) {
  return /** @type {any} */ (Object.assign(new Error(message), { code, details }));
}
