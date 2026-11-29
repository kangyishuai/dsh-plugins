// @ts-check
// `formatBytes` 的单测。
//
// 背景：`projects` 的 client 里原本有**两份**字节格式化实现 —— 文件作用域一份（B/KiB/MiB）、
// `ProjectDetail` 闭包里一份（B/KB/MB）。同一个面板上，「回收站行」和「文件表」显示的写法不同，
// 而这种差异不会报错。现在只保留文件作用域那一份，闭包里的调用点自然解析到它。
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

const here = dirname(fileURLToPath(import.meta.url));
const source = readFileSync(join(here, "..", "lib", "client.js"), "utf8");

/** 从源码里取出文件作用域的那个 formatBytes 并求值（client 是 classic script，不能 import）。 */
function loadFormatBytes() {
  const match = /(function formatBytes\(value\) \{[\s\S]*?\n {4}\})/u.exec(source);
  assert.ok(match, "client.js 里找不到文件作用域的 formatBytes");
  const sandbox = {};
  vm.createContext(sandbox);
  vm.runInContext(`${match[1]}\nthis.formatBytes = formatBytes;`, sandbox);
  return /** @type {any} */ (sandbox).formatBytes;
}

const formatBytes = loadFormatBytes();

test("只有一份字节格式化实现（避免 KB / KiB 两种写法并存）", () => {
  const count = (source.match(/function formatBytes\(/gu) ?? []).length;
  assert.equal(count, 1, `client.js 里有 ${count} 份 formatBytes，应只保留一份`);
});

test("formatBytes：0 / 非法输入 / 三档单位", () => {
  assert.equal(formatBytes(0), "0 B");
  assert.equal(formatBytes(Number.NaN), "0 B");
  assert.equal(formatBytes(-1), "0 B");
  assert.equal(formatBytes(512), "512 B");
  assert.equal(formatBytes(1024), "1.0 KiB");
  assert.equal(formatBytes(1536), "1.5 KiB");
  assert.equal(formatBytes(1024 * 1024), "1.0 MiB");
  assert.equal(formatBytes(5 * 1024 * 1024), "5.0 MiB");
});
