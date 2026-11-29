// @ts-check
// 契约：危险操作的审计必须**总有落一条**（ADR 0002），而且只允许一处实现。
//
// 以前 archive / remove / restore / purge 各写一遍 try/catch/finally，改一处要同步四处，
// 漏掉 finally 就等于「失败的操作没有审计」。现在统一走 `audited(method, run)`。
// 这条测试守两件事：不许再出现手写的 finally-audit 样板；四个方法都真的走了包装。
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

const serviceSource = readFileSync(join(import.meta.dirname, "..", "lib", "service.js"), "utf8");

test("不再手写 finally-audit 样板（统一走 audited）", () => {
  // 剥掉注释：`audited` 的文档里就写着这段样板，不剥会永远假红。
  const code = serviceSource.replace(/\/\*[\s\S]*?\*\//gu, "").replace(/^\s*\/\/.*$/gmu, "");
  const boilerplate = /finally \{\s*this\.audit\(describeAudit\(/u;
  assert.doesNotMatch(code, boilerplate);
});

test("四个破坏性动作都走了 audited 包装", () => {
  for (const method of ["archive", "remove", "restore", "purge"]) {
    assert.match(
      serviceSource,
      new RegExp(`return this\\.audited\\("${method}"`, "u"),
      `${method} 必须走 audited(method, run) 才能保证失败也有审计`,
    );
  }
});
