// @ts-check
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";

import { casefileRoot, resolveDataRoot } from "../lib/paths.js";

// 数据根解析是跨包规范副本（docs/architecture/cross-cutting.md）：这里验语义，
// 副本与文档逐字节一致由 scripts/check-architecture.mjs 保证。

test("resolveDataRoot: 配置 > DSH_HOME > ~/.dsh", () => {
  assert.equal(
    resolveDataRoot({ dataRoot: "/custom/root" }, { DSH_HOME: "/srv/dsh-env" }, "/home/me"),
    resolve("/custom/root"),
  );
  assert.equal(
    resolveDataRoot({ dataRoot: "  " }, { DSH_HOME: "/srv/dsh-env" }, "/home/me"),
    resolve("/srv/dsh-env"),
  );
  assert.equal(
    resolveDataRoot({}, { DSH_HOME: "/srv/dsh-env" }, "/home/me"),
    resolve("/srv/dsh-env"),
  );
  assert.equal(resolveDataRoot(undefined, {}, "/home/me"), join("/home/me", ".dsh"));
  assert.equal(resolveDataRoot({}, { DSH_HOME: "  " }, "/home/me"), join("/home/me", ".dsh"));
});

test("resolveDataRoot: 永远返回绝对路径（相对输入按 cwd 解析）", () => {
  assert.equal(resolveDataRoot({ dataRoot: "rel" }, {}, "/home/me"), resolve("rel"));
  assert.equal(resolveDataRoot({}, { DSH_HOME: "rel-env" }, "/home/me"), resolve("rel-env"));
  assert.ok(resolveDataRoot({}, {}, "/home/me").startsWith("/"));
});

// ADR 0034：dataRoot = 全局数据根；pluginDataDir = 插件目录覆盖；旧布局保留一版兼容窗口。
test("casefileRoot: pluginDataDir 直接指定插件目录，优先级最高", () => {
  assert.equal(
    casefileRoot({ pluginDataDir: "/custom/plugin" }, { DSH_HOME: "/srv/dsh-env" }, "/home/me"),
    resolve("/custom/plugin"),
  );
  assert.equal(
    casefileRoot({ pluginDataDir: "/custom/plugin", dataRoot: "/srv/dsh-env" }, {}, "/home/me"),
    resolve("/custom/plugin"),
  );
});

test("casefileRoot: dataRoot 是全局数据根，落 <dataRoot>/casefile（新语义）", () => {
  const dir = mkdtempSync(join(tmpdir(), "casefile-root-new-"));
  try {
    assert.equal(casefileRoot({ dataRoot: dir }, {}, "/home/me"), join(dir, "casefile"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("casefileRoot: dataRoot 下的旧布局不再特殊对待（旧语义已移除）", () => {
  const dir = mkdtempSync(join(tmpdir(), "casefile-root-legacy-"));
  try {
    mkdirSync(join(dir, "projects")); // 即便看起来像旧布局，也一律按数据根处理
    assert.equal(casefileRoot({ dataRoot: dir }, {}, "/home/me"), join(dir, "casefile"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("casefileRoot: 默认 <数据根>/casefile", () => {
  assert.equal(
    casefileRoot({}, { DSH_HOME: "/srv/dsh-env" }, "/home/me"),
    resolve("/srv/dsh-env", "casefile"),
  );
  assert.equal(casefileRoot(undefined, {}, "/home/me"), join("/home/me", ".dsh", "casefile"));
});
