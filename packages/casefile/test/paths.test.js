// @ts-check
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";

import {
  casefileRoot,
  casefileRootInfo,
  looksLikeLegacyCasefileLayout,
  resolveDataRoot,
} from "../lib/paths.js";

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
    assert.equal(casefileRootInfo({ dataRoot: dir }, {}, "/home/me").legacy, false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("casefileRoot: 旧布局（含 projects/ 等）按旧语义 + legacy 标记（一版兼容窗口）", () => {
  const dir = mkdtempSync(join(tmpdir(), "casefile-root-legacy-"));
  try {
    mkdirSync(join(dir, "projects"));
    const info = casefileRootInfo({ dataRoot: dir }, {}, "/home/me");
    assert.equal(info.root, dir);
    assert.equal(info.legacy, true);
    assert.equal(casefileRoot({ dataRoot: dir }, {}, "/home/me"), dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("casefileRoot: 默认 <数据根>/casefile；looksLikeLegacyCasefileLayout 只认自家标记", () => {
  assert.equal(
    casefileRoot({}, { DSH_HOME: "/srv/dsh-env" }, "/home/me"),
    resolve("/srv/dsh-env", "casefile"),
  );
  assert.equal(casefileRoot(undefined, {}, "/home/me"), join("/home/me", ".dsh", "casefile"));
  const dir = mkdtempSync(join(tmpdir(), "casefile-layout-"));
  try {
    assert.equal(looksLikeLegacyCasefileLayout(dir), false);
    mkdirSync(join(dir, "trash"));
    assert.equal(looksLikeLegacyCasefileLayout(dir), true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
