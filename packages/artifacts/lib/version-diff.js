// @ts-check
// 版本差异（v0.3）：把同一工件的两版文本按行比较，产出**有界**的 hunks（可直接渲染）。
//
// 设计取舍：
// - 先剥掉公共前缀/后缀，再对中间段做 LCS。工件绝大多数改动是"尾部追加/局部改写"，
//   这一步能把常见情况降到很小，避免对整篇做 O(n·m)。
// - 有界：行数、字符数、hunk 数都有上限；超出就截断并置 `truncated`（宁可少显示，也不把
//   面板拖死）。截断是**显式**事实，不是静默丢内容。
// - 不引入依赖、不写文件：纯函数，可在 host 与单测里直接跑。

/** 上下文行数（与常见 diff 工具一致）。 */
const DIFF_CONTEXT = 3;

/** @type {{ maxLines: number, maxChars: number, maxHunks: number, maxMiddle: number }} */
const DIFF_LIMITS = Object.freeze({
  maxLines: 400,
  maxChars: 24_000,
  maxHunks: 40,
  maxMiddle: 1_200,
});

/**
 * @typedef {{ kind: "+" | "-" | " ", text: string }} DiffLine
 * @typedef {{ beforeStart: number, beforeEnd: number, afterStart: number, afterEnd: number, lines: DiffLine[] }} DiffHunk
 */

/**
 * 把文本切成行：统一 CRLF，去掉尾部换行，保留空行。
 * @param {string} text
 * @returns {string[]}
 */
function toLines(text) {
  const normalized = String(text ?? "").replace(/\r\n?/gu, "\n");
  const trimmed = normalized.endsWith("\n") ? normalized.slice(0, -1) : normalized;
  return trimmed === "" ? [] : trimmed.split("\n");
}

/**
 * 最长公共子序列长度表（只在中间段上算，带上限）。
 * @param {string[]} left
 * @param {string[]} right
 * @returns {Uint16Array}
 */
function lcsTable(left, right) {
  const rows = left.length + 1;
  const cols = right.length + 1;
  const table = new Uint16Array(rows * cols);
  for (let i = 1; i < rows; i += 1) {
    const leftLine = left[i - 1];
    const rowBase = i * cols;
    const prevBase = (i - 1) * cols;
    for (let j = 1; j < cols; j += 1) {
      table[rowBase + j] =
        leftLine === right[j - 1]
          ? table[prevBase + j - 1] + 1
          : Math.max(table[prevBase + j], table[rowBase + j - 1]);
    }
  }
  return table;
}

/**
 * 比较两段文本，返回有界的 hunks。
 * 契约：`added` / `removed` 是**全文**口径的增删行数（不受截断影响），`truncated` 表示
 * `hunks` 被截断过。
 * @param {string} beforeText
 * @param {string} afterText
 * @param {{ context?: number, limits?: Partial<typeof DIFF_LIMITS> }} [options]
 * @returns {{
 *   added: number,
 *   removed: number,
 *   unchanged: number,
 *   beforeLines: number,
 *   afterLines: number,
 *   hunks: DiffHunk[],
 *   truncated: boolean,
 *   identical: boolean,
 * }}
 */
export function diffLines(beforeText, afterText, options = {}) {
  const limits = { ...DIFF_LIMITS, ...(options.limits ?? {}) };
  const context = Math.max(0, Number(options.context ?? DIFF_CONTEXT));
  const before = toLines(beforeText);
  const after = toLines(afterText);
  const base = {
    beforeLines: before.length,
    afterLines: after.length,
    unchanged: 0,
    hunks: /** @type {DiffHunk[]} */ ([]),
    truncated: false,
  };
  if (beforeText === afterText || (before.length === 0 && after.length === 0)) {
    return { ...base, added: 0, removed: 0, unchanged: before.length, identical: true };
  }

  // 1) 剥公共前后缀
  let start = 0;
  while (start < before.length && start < after.length && before[start] === after[start])
    start += 1;
  let tail = 0;
  while (
    tail < before.length - start &&
    tail < after.length - start &&
    before[before.length - 1 - tail] === after[after.length - 1 - tail]
  ) {
    tail += 1;
  }
  const left = before.slice(start, before.length - tail);
  const right = after.slice(start, after.length - tail);
  if (left.length === 0 && right.length === 0) {
    // 只差 CRLF / 尾部换行这类"字节不同、内容相同"的情况：不算差异。
    return { ...base, added: 0, removed: 0, unchanged: before.length, identical: true };
  }

  // 2) 中间段过大：退化成"整段替换"，并如实标记截断（不假装做过 LCS）
  if (left.length > limits.maxMiddle || right.length > limits.maxMiddle) {
    /** @type {DiffLine[]} */
    const lines = [];
    let chars = 0;
    let truncated = false;
    // 预算对半分：宁可两侧各显示一部分，也不要出现"只有 - 没有 +"的误导性 hunks。
    const perSide = Math.max(1, Math.floor(limits.maxLines / 2));
    const pushSide = (/** @type {"-" | "+"} */ kind, /** @type {string[]} */ source) => {
      let shown = 0;
      for (const line of source) {
        if (shown >= perSide || chars + line.length > limits.maxChars) {
          truncated = true;
          break;
        }
        lines.push({ kind, text: line });
        chars += line.length + 1;
        shown += 1;
      }
    };
    pushSide("-", left);
    pushSide("+", right);
    return {
      ...base,
      added: right.length,
      removed: left.length,
      unchanged: before.length - left.length,
      hunks: [
        {
          beforeStart: start + 1,
          beforeEnd: start + left.length,
          afterStart: start + 1,
          afterEnd: start + right.length,
          lines,
        },
      ],
      truncated: truncated || left.length + right.length > limits.maxLines,
      identical: false,
    };
  }

  // 3) LCS 回溯出逐行操作
  const table = lcsTable(left, right);
  const cols = right.length + 1;
  /** @type {DiffLine[]} */
  const ops = [];
  let i = left.length;
  let j = right.length;
  while (i > 0 || j > 0) {
    if (i > 0 && j > 0 && left[i - 1] === right[j - 1]) {
      ops.push({ kind: " ", text: left[i - 1] });
      i -= 1;
      j -= 1;
    } else if (j > 0 && (i === 0 || table[i * cols + j - 1] >= table[(i - 1) * cols + j])) {
      ops.push({ kind: "+", text: right[j - 1] });
      j -= 1;
    } else {
      ops.push({ kind: "-", text: left[i - 1] });
      i -= 1;
    }
  }
  ops.reverse();
  // 把被剥掉的公共前后缀作为"未改动行"补回 ops：否则 hunks 里没有任何上下文行
  // （面板上只看到孤零零的 -/+，读不出改动位置）。
  for (let index = start - 1; index >= 0; index -= 1)
    ops.unshift({ kind: " ", text: before[index] });
  for (let index = before.length - tail; index < before.length; index += 1) {
    ops.push({ kind: " ", text: before[index] });
  }

  const added = ops.filter((op) => op.kind === "+").length;
  const removed = ops.filter((op) => op.kind === "-").length;

  // 4) 切成 hunks（改动点 ± context，近邻合并）
  /** @type {{ from: number, to: number }[]} */
  const windows = [];
  for (let index = 0; index < ops.length; index += 1) {
    if (ops[index].kind === " ") continue;
    const from = Math.max(0, index - context);
    const to = Math.min(ops.length, index + context + 1);
    const last = windows[windows.length - 1];
    if (last !== undefined && from <= last.to) last.to = Math.max(last.to, to);
    else windows.push({ from, to });
  }

  /** @type {DiffHunk[]} */
  const hunks = [];
  let linesBudget = limits.maxLines;
  let charsBudget = limits.maxChars;
  let truncated = false;
  // 前缀已被剥掉：窗口坐标是"中间段"口径，对外换算成全文行号（1 基）。
  for (const window of windows) {
    if (hunks.length >= limits.maxHunks || linesBudget <= 0 || charsBudget <= 0) {
      truncated = true;
      break;
    }
    /** @type {DiffLine[]} */
    const lines = [];
    let beforeCount = 0;
    let afterCount = 0;
    let beforeCursor = 0;
    let afterCursor = 0;
    // 窗口开头之前有多少行只属于一侧，用"已消费行"推算起点
    for (let index = 0; index < window.from; index += 1) {
      if (ops[index].kind === " ") {
        beforeCursor += 1;
        afterCursor += 1;
      } else if (ops[index].kind === "-") beforeCursor += 1;
      else afterCursor += 1;
    }
    for (let index = window.from; index < window.to; index += 1) {
      const op = ops[index];
      if (linesBudget <= 0 || charsBudget - op.text.length < 0) {
        truncated = true;
        break;
      }
      lines.push(op);
      linesBudget -= 1;
      charsBudget -= op.text.length + 1;
      if (op.kind === " ") {
        beforeCount += 1;
        afterCount += 1;
      } else if (op.kind === "-") beforeCount += 1;
      else afterCount += 1;
    }
    if (lines.length === 0) continue;
    hunks.push({
      beforeStart: beforeCursor + 1,
      beforeEnd: beforeCursor + beforeCount,
      afterStart: afterCursor + 1,
      afterEnd: afterCursor + afterCount,
      lines,
    });
  }

  return {
    ...base,
    added,
    removed,
    unchanged: before.length - tail - start - removed,
    hunks,
    truncated,
    identical: false,
  };
}
