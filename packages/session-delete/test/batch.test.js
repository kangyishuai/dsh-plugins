// @ts-check
// lib/batch.js：批量动作的共享骨架（上限、逐条执行、结果汇总）。
import assert from "node:assert/strict";
import { test } from "node:test";

import { BATCH_CHUNK, batchIdsOf, MAX_BATCH_IDS, runBatch } from "../lib/batch.js";

test("batchIdsOf：空选择与非字符串条目", () => {
  assert.throws(() => batchIdsOf({}), /没有选择任何条目/u);
  assert.throws(() => batchIdsOf({ entryIds: [] }), /没有选择任何条目/u);
  assert.deepEqual(batchIdsOf({ entryIds: ["a", 2] }), ["a", "2"]);
});

test("batchIdsOf：超过防御性上限直接拒绝（带错误码）", () => {
  const ids = Array.from({ length: MAX_BATCH_IDS + 1 }, (_v, i) => `e${i}`);
  try {
    batchIdsOf({ entryIds: ids });
    assert.fail("应当抛错");
  } catch (error) {
    assert.equal(/** @type {any} */ (error).code, "session-delete/invalid-request");
    assert.match(
      /** @type {any} */ (error).message,
      new RegExp(`一次最多 ${MAX_BATCH_IDS} 条`, "u"),
    );
  }
  // 恰好到上限是允许的
  assert.equal(batchIdsOf({ entryIds: ids.slice(0, MAX_BATCH_IDS) }).length, MAX_BATCH_IDS);
});

test("BATCH_CHUNK：小于上限（界面分批才有意义）", () => {
  assert.ok(BATCH_CHUNK > 0 && BATCH_CHUNK < MAX_BATCH_IDS);
});

test("runBatch：单条失败不影响其它条目，结果逐条带回", async () => {
  const seen = /** @type {string[]} */ ([]);
  const result = await runBatch(
    { entryIds: ["a", "b", "c"] },
    {
      run: async (entryId) => {
        seen.push(entryId);
        if (entryId === "b") throw new Error("boom");
        return { bytes: entryId.length };
      },
      describeOk: (value) => ({ bytes: value.bytes }),
    },
  );
  assert.deepEqual(seen, ["a", "b", "c"], "失败后必须继续处理后面的条目");
  assert.equal(result.total, 3);
  assert.equal(result.succeeded, 2);
  assert.equal(result.ok, false, "有条目失败时整体 ok=false");
  assert.deepEqual(result.results[0], { entryId: "a", ok: true, bytes: 1 });
  assert.equal(result.results[1].ok, false);
  assert.match(result.results[1].error, /boom/u);
});

test("runBatch：全部成功时 ok=true", async () => {
  const result = await runBatch(
    { entryIds: ["a"] },
    {
      run: async () => ({ sessionId: "s1" }),
      describeOk: (value) => ({ sessionId: value.sessionId }),
    },
  );
  assert.equal(result.ok, true);
  assert.equal(result.succeeded, 1);
  assert.deepEqual(result.results, [{ entryId: "a", ok: true, sessionId: "s1" }]);
});
