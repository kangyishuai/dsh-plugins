// @ts-check
// 危险操作审计里的「谁发起的」。
//
// `case_<x>` 工具由模型发起、界面走 Remote，两条路最终都进同一个 action。以前全部硬编码
// `actor: "user"`，事后无法回答「这次删除是我点的，还是模型自己决定的」。现在两个入口各自
// 显式传 `actor`（工具 → `agent`，UI → `user`），没传就记 `unknown`——宁可如实标不确定，也不猜成用户。
//
// 为什么单独一个模块：回收站、项目删除、规格包导出等多处都要用它；放在 actions.js 里时，
// 抽出去的动作模块就得各写一份（口径一旦分叉，审计字段就不可比）。

/**
 * @param {{ actor?: unknown, sessionId?: unknown } | null | undefined } [options]
 * @returns {{ actor: "user" | "agent" | "unknown", sessionId: string | null }}
 */
export function auditOriginOf(options) {
  const actor = options?.actor === "agent" || options?.actor === "user" ? options.actor : "unknown";
  const raw = options?.sessionId;
  const sessionId = typeof raw === "string" && raw.trim() !== "" ? raw.trim().slice(0, 200) : null;
  return { actor, sessionId };
}
