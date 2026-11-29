// @ts-check
// 契约：`lastSkip`（「为什么没出卡片」）**只有一个写入点**。
//
// 为什么：状态面板、诊断、`/next-step status` 都读这条记录。它曾经由 4 个方法各写一份对象字面量
// （markAbort / markFailure / markSkip / markSuperseded），其中三处漏了 `slice(0, 160)` 的截断——
// 于是同一块面板上，有的原因被截断、有的把整段错误信息铺满一行。这类「形状复制」不会报错，
// 只会让不同来源的原因长得不一样。
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
// lastSkip 的写入者现在在 diagnostics.js（容器），service 只读它。
const source = readFileSync(join(here, "..", "lib", "diagnostics.js"), "utf8");
const service = readFileSync(join(here, "..", "lib", "service.js"), "utf8");

test("diagnostics.js 里只有一处给 lastSkip 写对象；service 不直接写它", () => {
  // 只数「写对象字面量」的那种：`lastSkip = { … }`（容器内的局部变量）。`= null` 是初始化。
  const writers = [...source.matchAll(/lastSkip = \{/gu)].length;
  assert.equal(writers, 1, `lastSkip 有 ${writers} 个对象写入点，应统一走 setLastSkip()`);
  assert.equal(
    [...service.matchAll(/this\.diag\.lastSkip = \{/gu)].length,
    0,
    "service 不许绕过容器直接写 lastSkip",
  );
});

test("setLastSkip 统一截断原因文案", () => {
  const block = /setLastSkip\(kind, reason\) \{([\s\S]*?)\n {2}\}/u.exec(source);
  assert.ok(block, "找不到 setLastSkip");
  assert.match(block[1], /slice\(0, 160\)/u, "原因文案必须截断（面板一行放不下整段错误）");
  assert.match(block[1], /at: Date\.now\(\)/u, "必须带时间戳（面板按它排序）");
});
