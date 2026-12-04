// @ts-check
// Remote 端点**契约快照**（静态扫描；service.js 依赖只在宿主里存在的包，不能在单测里 import）。
//
// 宿主网关只 claim「声明过 Remote 且方法在原型上」的端点，所以这份名单**就是插件对客户端的
// 公开契约**：删一个 → 已发布客户端 404；加一个 → 多开一扇门。快照让两种改动都必须显式改本文件。
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { classBodyOf, declaredRemotes } from "../../../scripts/lib/remote-contracts.mjs";

const serviceSource = readFileSync(new URL("../lib/service.js", import.meta.url), "utf8");

/** 已发布的 Remote 端点（增删都要改这里，并同步 README 的接口表）。 */
const REMOTE_SNAPSHOT = [
  "audit",
  "candidates",
  "clearTrash",
  "cuts",
  "ghost",
  "health",
  "preview",
  "rescues",
  "restoreRescue",
  "restoreTrash",
  "rewind",
  "trash",
];

test("Remote 端点与快照一致（增删都要显式改本文件）", () => {
  assert.deepEqual(declaredRemotes(serviceSource, "SessionRewindService").sort(), REMOTE_SNAPSHOT);
});

test("没有重复声明（重复不会报错，但会让契约表难读）", () => {
  const declared = declaredRemotes(serviceSource, "SessionRewindService");
  assert.equal(new Set(declared).size, declared.length, `重复: ${declared.join(",")}`);
});

test("每个 Remote 声明都有同名方法（与 ARCH017 双向覆盖）", () => {
  const body = classBodyOf(serviceSource, "SessionRewindService");
  for (const name of REMOTE_SNAPSHOT) {
    assert.match(body, new RegExp(`^ {2}(?:async )?${name}\\s*\\(`, "mu"), `${name} 没有方法体`);
  }
});
