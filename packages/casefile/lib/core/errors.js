// @ts-check
// 案卷的**业务错误类型**：带稳定 `code`，由 service 映射成 RemoteError / 工具错误。
//
// 为什么单独一个模块：`CasefileActionError` 原本定义在 `lib/actions.js` 里，但规格包/报告/摄入
// 那一组动作抽到 `lib/spec-actions.js` 之后也要抛同一个类型；两个模块各自 `extends Error` 会变成
// 两个不相等的类（`instanceof` 失效），所以类型本身必须只有一份。

/** 业务错误：带稳定 code（由 service 映射成 RemoteError / 工具错误）。 */
export class CasefileActionError extends Error {
  /**
   * @param {string} code
   * @param {string} message
   */
  constructor(code, message) {
    super(message);
    this.name = "CasefileActionError";
    this.code = code;
  }
}

/**
 * 存储层错误：`code` 形如 `project-not-found` / `invalid-input` / `not-found`。
 *
 * 与 `CasefileActionError` 的区别：这是**存储层**的失败（文件不存在、id 不合法、锁定冲突），
 * 由 store 原语 / 项目库 / 回收站抛出；业务动作层的策略性拒绝用 `CasefileActionError`。
 */
export class CaseStoreError extends Error {
  /**
   * @param {string} code
   * @param {string} message
   */
  constructor(code, message) {
    super(message);
    this.name = "CaseStoreError";
    this.code = code;
  }
}
