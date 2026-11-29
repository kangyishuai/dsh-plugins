// @ts-check
// 契约：两种错误类型**各只有一份定义**，且分层清楚——存储层失败用 `CaseStoreError`，
// 业务动作的策略性拒绝用 `CasefileActionError`；它们的 `name` 与 `code` 是对外契约。
//
// 为什么需要守卫：这两个类曾经分别定义在 `core/store.js` 与 `lib/actions.js` 里，后来又被不同模块
// 各自 `extends Error` 过——那会造出**两个不相等的类**（`instanceof` 判定失效，错误码分类静默走错分支）。
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

import { CasefileActionError, CaseStoreError } from "../lib/core/errors.js";

const root = join(import.meta.dirname, "..");

test("两种错误类型都从 core/errors.js 导出，且 name/code 稳定", () => {
  const storeError = new CaseStoreError("invalid-input", "坏输入");
  assert.equal(storeError.name, "CaseStoreError");
  assert.equal(storeError.code, "invalid-input");
  assert.ok(storeError instanceof Error);

  const actionError = new CasefileActionError("confirm-required", "需要确认");
  assert.equal(actionError.name, "CasefileActionError");
  assert.equal(actionError.code, "confirm-required");
  assert.ok(actionError instanceof Error);

  // 两者不能是同一个类（分层不同），也不能互相 instanceof。
  assert.equal(storeError instanceof CasefileActionError, false);
  assert.equal(actionError instanceof CaseStoreError, false);
});

test("全仓只有 core/errors.js 定义这两个类（禁止各模块自行 extends Error 造副本）", () => {
  const errorsSource = readFileSync(join(root, "lib", "core", "errors.js"), "utf8");
  assert.equal(
    (errorsSource.match(/export class CaseStoreError/gu) ?? []).length,
    1,
    "CaseStoreError 必须只有一份定义",
  );
  assert.equal(
    (errorsSource.match(/export class CasefileActionError/gu) ?? []).length,
    1,
    "CasefileActionError 必须只有一份定义",
  );
  // store.js 不许再定义它，也不许 re-export（否则又出现两条 import 路径）
  const storeSource = readFileSync(join(root, "lib", "core", "store.js"), "utf8");
  assert.equal(
    (storeSource.match(/class CaseStoreError/gu) ?? []).length,
    0,
    "store 不许再定义 CaseStoreError",
  );
  assert.doesNotMatch(
    storeSource,
    /export \{ CaseStoreError \}/u,
    "store 不许 re-export（保持单一入口）",
  );
});
