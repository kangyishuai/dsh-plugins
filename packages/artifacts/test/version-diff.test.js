// @ts-check
// 版本差异单测：纯函数，不碰文件系统。
import assert from "node:assert/strict";
import { test } from "node:test";

import { diffLines } from "../lib/version-diff.js";

test("行切分（经 diff 观察）：CRLF 归一、尾部换行忽略、空行保留", () => {
  // toLines 是内部细节：用 diffLines 的结果间接断言（CRLF 不该产生差异）。
  assert.equal(diffLines("a\r\nb\n", "a\nb").identical, true);
  assert.equal(diffLines("a\n\nb", "a\nb").removed, 1);
  assert.equal(diffLines("", "a").added, 1);
});

test("文本相同：identical=true 且零增删", () => {
  const result = diffLines("a\nb\nc", "a\nb\nc");
  assert.equal(result.identical, true);
  assert.equal(result.added, 0);
  assert.equal(result.removed, 0);
  assert.equal(result.unchanged, 3);
  assert.deepEqual(result.hunks, []);
});

test("纯追加：只给 + 行，且行号落在尾部", () => {
  const result = diffLines("a\nb", "a\nb\nc\nd");
  assert.equal(result.added, 2);
  assert.equal(result.removed, 0);
  assert.equal(result.hunks.length, 1);
  const [hunk] = result.hunks;
  // hunk 起点是"第一行显示行"：上下文把 a/b 也带上了，所以从第 1 行开始。
  assert.equal(hunk.afterStart, 1);
  assert.equal(hunk.lines[hunk.lines.length - 1].text, "d");
  assert.equal(hunk.lines[hunk.lines.length - 1].kind, "+");
  assert.deepEqual(
    hunk.lines.filter((line) => line.kind === "+").map((line) => line.text),
    ["c", "d"],
  );
});

test("纯删除：只给 - 行", () => {
  const result = diffLines("a\nb\nc\nd", "a\nd");
  assert.equal(result.removed, 2);
  assert.equal(result.added, 0);
  const removedText = result.hunks.flatMap((hunk) =>
    hunk.lines.filter((line) => line.kind === "-").map((line) => line.text),
  );
  assert.deepEqual(removedText, ["b", "c"]);
});

test("中部替换：hunks 带上下文，且未改动行标记为空格", () => {
  const result = diffLines("1\n2\n3\n4\n5\n6\n7\n8\n9", "1\n2\n3\nX\n5\n6\n7\n8\n9");
  assert.equal(result.added, 1);
  assert.equal(result.removed, 1);
  assert.equal(result.hunks.length, 1);
  const [hunk] = result.hunks;
  const kinds = hunk.lines.map((line) => line.kind).join("");
  assert.ok(kinds.includes("-+"), kinds);
  assert.ok(kinds.includes(" "), `上下文行缺失：${kinds}`);
  assert.equal(hunk.beforeStart, 1);
  assert.ok(
    hunk.lines.some((line) => line.kind === "-" && line.text === "4"),
    "被替换的旧行应出现",
  );
  assert.ok(
    hunk.lines.some((line) => line.kind === "+" && line.text === "X"),
    "新行应出现",
  );
});

test("多处改动：hunk 相互独立（间隔大于上下文时不合并且）", () => {
  const before = Array.from({ length: 30 }, (_, index) => `l${index + 1}`).join("\n");
  const afterLines = before.split("\n");
  afterLines[1] = "CHANGED-EARLY";
  afterLines[27] = "CHANGED-LATE";
  const result = diffLines(before, afterLines.join("\n"));
  assert.equal(result.hunks.length, 2);
  assert.equal(result.added, 2);
  assert.equal(result.removed, 2);
});

test("空 → 内容 / 内容 → 空", () => {
  const growth = diffLines("", "a\nb");
  assert.equal(growth.added, 2);
  assert.equal(growth.beforeLines, 0);
  const shrink = diffLines("a\nb", "");
  assert.equal(shrink.removed, 2);
  assert.equal(shrink.afterLines, 0);
});

test("有界：超出 maxLines 时截断并显式标记 truncated", () => {
  const before = Array.from({ length: 40 }, (_, index) => `old-${index}`).join("\n");
  const after = Array.from({ length: 40 }, (_, index) => `new-${index}`).join("\n");
  const result = diffLines(before, after, { limits: { maxLines: 5 } });
  assert.equal(result.truncated, true);
  const shown = result.hunks.reduce((sum, hunk) => sum + hunk.lines.length, 0);
  assert.ok(shown <= 5, String(shown));
  // 增删计数是全文口径：不因截断而变小
  assert.equal(result.added, 40);
  assert.equal(result.removed, 40);
});

test("中间段过大：退化成整段替换，并标记 truncated", () => {
  // maxMiddle 是内部预算（1200）：造一段明显超过它的内容
  const before = Array.from({ length: 1300 }, (_, i) => `a${i}`).join("\n");
  const after = Array.from({ length: 1300 }, (_, i) => `b${i}`).join("\n");
  const result = diffLines(before, after);
  assert.equal(result.hunks.length, 1);
  assert.equal(result.truncated, true);
  assert.ok(result.hunks[0].lines.some((line) => line.kind === "-"));
  assert.ok(result.hunks[0].lines.some((line) => line.kind === "+"));
});

test("CRLF 与 LF 视为同一内容（不产生假增删）", () => {
  const result = diffLines("a\r\nb\r\n", "a\nb\n");
  assert.equal(result.identical, true);
});
