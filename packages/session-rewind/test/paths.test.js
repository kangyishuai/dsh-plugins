// @ts-check
import assert from "node:assert/strict";
import { join, resolve } from "node:path";
import { test } from "node:test";

import { pluginDataDir, resolveDataRoot } from "../lib/paths.js";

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

test("pluginDataDir: 固定在 <数据根>/session-rewind 下", () => {
  assert.equal(pluginDataDir("/data/dsh"), resolve("/data/dsh", "session-rewind"));
});
