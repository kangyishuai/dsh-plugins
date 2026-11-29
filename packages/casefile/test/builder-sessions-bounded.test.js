// @ts-check
// 契约：builder 会话索引（`builder-sessions.jsonl`）**不会无界增长**。
//
// 为什么：它是「只增不减」的集合——每个 builder 会话一行。用途只是拦住还在跑的 builder 会话
// （写类工具遇到它要拒绝），所以只需要近期数据；但历史上每次记录都无条件追加，重复 id 也会再写一行。
// 长期使用下文件会一直长大，而读者每次都要整文件解析。
import assert from "node:assert/strict";
import { statSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

import { CaseStore } from "../lib/core/store.js";

test("同一 builder 会话重复记录不会让文件变大", async () => {
  const dataRoot = await mkdtemp(path.join(tmpdir(), "casefile-builder-sessions-"));
  const store = new CaseStore({ dataRoot });
  store.recordBuilderSession("builder-1");
  const sizeAfterFirst = statSync(store.builderSessionsFile).size;
  store.recordBuilderSession("builder-1");
  store.recordBuilderSession("builder-1");
  assert.equal(statSync(store.builderSessionsFile).size, sizeAfterFirst, "重复 id 不该再追加行");
  assert.deepEqual([...store.listBuilderSessions()], ["builder-1"]);
  await rm(dataRoot, { recursive: true, force: true });
});

test("超过上限后压缩：只留唯一 id，且读取仍然完整", async () => {
  const dataRoot = await mkdtemp(path.join(tmpdir(), "casefile-builder-compact-"));
  const store = new CaseStore({ dataRoot });
  // 造足够多的唯一 id 触发压缩（每行约 60 字节，256 KiB 上限 → 5000 条左右）
  for (let i = 0; i < 5200; i += 1) store.recordBuilderSession(`builder-${i}`);
  const after = statSync(store.builderSessionsFile).size;
  assert.ok(after <= 300 * 1024, `压缩后应回到上限附近，实际 ${after} 字节`);
  const ids = store.listBuilderSessions();
  assert.ok(ids.has("builder-5199"), "最新一条必须保留");
  assert.ok(ids.size >= 4900, `应保留接近上限的条数，实际 ${ids.size}`);
  const lines = (await readFile(store.builderSessionsFile, "utf8")).split("\n").filter(Boolean);
  assert.equal(lines.length, ids.size, "压缩后不应再有重复行");
  await rm(dataRoot, { recursive: true, force: true });
});
