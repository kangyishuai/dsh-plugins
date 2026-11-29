// @ts-check
// 契约：共享内核是**零依赖**的，且 `store.js` 仍是这些符号的对外出口（调用方零改动）。
//
// 为什么需要守卫：第 159 轮三次拆分尝试都因为「错误类型 / typedef / 常量住在 store 里、两侧都要用」
// 而失败。内核抽出来之后，必须保证它**不会又把 store 拉回来**（一旦 import store，依赖就成环）。
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

import {
  ARTIFACT_KINDS,
  ArtifactError,
  IMAGE_EXT,
  KIND_INFO,
  MAX_BYTES,
} from "../lib/artifact-types.js";

const root = join(import.meta.dirname, "..");

test("内核零依赖（不 import 任何模块）", () => {
  const source = readFileSync(join(root, "lib", "artifact-types.js"), "utf8");
  const imports = [...source.matchAll(/^import .*$/gmu)].map((match) => match[0]);
  assert.deepEqual(imports, [], `内核不该 import 任何东西（实际：${imports.join(" / ")}）`);
});

test("内核导出常量与错误类型，取值不变（对外契约）", () => {
  assert.equal(MAX_BYTES, 2 * 1024 * 1024);
  assert.deepEqual([...ARTIFACT_KINDS], ["html", "markdown", "json", "csv", "image"]);
  assert.equal(KIND_INFO.html.mime, "text/html; charset=utf-8");
  assert.equal(IMAGE_EXT["image/png"], "png");
  const error = new ArtifactError("artifacts/failed", "boom", { reason: "corrupt-version" });
  assert.equal(error.name, "ArtifactError");
  assert.equal(error.code, "artifacts/failed");
  assert.equal(error.reason, "corrupt-version");
});

test("store.js 仍 re-export 这些符号（调用方不必改 import 路径）", async () => {
  const store = await import("../lib/store.js");
  for (const name of ["ARTIFACT_KINDS", "ArtifactError", "KIND_INFO", "MAX_BYTES"]) {
    assert.ok(name in store, `store.js 应继续导出 ${name}`);
  }
  assert.equal(store.MAX_BYTES, MAX_BYTES);
});
