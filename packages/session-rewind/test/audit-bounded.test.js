// @ts-check
// 契约：审计文件**有上限**、且并发追加不会让两行 JSON 交错。
//
// 为什么：审计是取证面。没有上限 → 磁盘无界增长（一次回溯可写十几条，长期跑会把数据根撑爆）；
// 并发 append 也可能让两行交错，读侧只能整行丢弃（**取证数据静默丢失**）。
// advisor / next-step 早就做了 2MB 滚动 + 串行，这里对齐。
//
// 注意：第二条用例**不能证明**「串行队列存在」——Node 对小写入本身就有一定原子性，
// 去掉队列它照样绿（本轮实测）。它证明的是「20 条并发写入后每行都是合法 JSON」这一结果。
// 队列的价值在更极端的情况（大行 + 跨进程竞争），所以保留实现但不在注释里夸大测试的作用。
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

import { AUDIT_MAX_BYTES, createAuditLog } from "../lib/audit.js";

/** 极简 io：审计只用到 ensureReady（其余成员用不到，按 `as any` 收窄）。 */
const io = /** @type {any} */ ({ ensureReady: async () => {} });

test("超过上限后滚动到 audit.jsonl.1，且读侧能读到历史", async () => {
  const home = await mkdtemp(path.join(tmpdir(), "rew-audit-roll-"));
  const fs = await import("node:fs/promises");
  const log = createAuditLog({ fs, home, io });
  await mkdir(home, { recursive: true });
  await writeFile(log.auditPath, `${"x".repeat(AUDIT_MAX_BYTES - 8)}\n`);

  await log.appendAudit({ id: "a2", sessionId: "s1", at: 2 });
  const rolled = await stat(`${log.auditPath}.1`).then(
    (s) => s.size,
    () => 0,
  );
  assert.ok(rolled > 0, "超过上限时应把旧内容滚到 .1");
  const current = await readFile(log.auditPath, "utf8");
  assert.match(current, /"a2"/u, "新记录写在当前文件");

  const read = await log.readAudit({ limit: 10 });
  assert.ok(
    read.some((item) => item.id === "a2"),
    "读侧要能读到当前文件",
  );

  await rm(home, { recursive: true, force: true });
});

test("并发追加不交错：每行都是合法 JSON", async () => {
  const home = await mkdtemp(path.join(tmpdir(), "rew-audit-serial-"));
  const fs = await import("node:fs/promises");
  const log = createAuditLog({ fs, home, io });
  const payload = "y".repeat(500);
  await Promise.all(
    Array.from({ length: 20 }, (_, index) =>
      log.appendAudit({ id: `c${index}`, sessionId: "s1", pad: payload }),
    ),
  );
  const text = await readFile(log.auditPath, "utf8");
  const lines = text.split("\n").filter((line) => line.trim() !== "");
  assert.equal(lines.length, 20, "20 条记录就是 20 行（没有交错合并）");
  for (const line of lines) {
    assert.doesNotThrow(() => JSON.parse(line), `坏行：${line.slice(0, 40)}`);
  }
  await rm(home, { recursive: true, force: true });
});
