// @ts-check
// 「跳过 / 冲突」的原因词表：计划层（算清单）、捕获层（判定能否追踪）、应用层（写回执）共用。
//
// 为什么单独一个模块：这些字符串会出现在 RPC 返回值、回执与界面文案里，是**对外词表**；
// 三层各写一遍字面量时，改一处就会有一处漏（历史上出现过 skip 原因对不上导致界面空白的回归）。

/** entry / 计划里出现过的跳过原因。 */
export const SKIP_REASONS = Object.freeze({
  tooLarge: "too-large",
  binary: "binary",
  symlink: "symlink",
  excluded: "excluded",
  outsideCwd: "outside-cwd",
  notFile: "not-a-file",
  unreadable: "unreadable",
  invalidPath: "invalid-path",
  invalidCwd: "invalid-cwd",
  storageFull: "storage-full",
});

/** 冲突原因（设计 §2.3）。 */
export const CONFLICT_REASONS = Object.freeze({
  modifiedExternally: "modified-externally",
  missing: "missing",
  unexpectedFile: "unexpected-file",
});
