// @ts-check
// 契约：审计文件（`session-trash/audit.log`）**有上限并滚动**，读侧同时读历史与当前文件。
//
// 为什么：审计是取证面。没有上限 → 无界增长（每次删除操作一行，长期跑会把数据根撑爆）；
// 滚动后如果读侧只读当前文件，用户会看到「审计突然清空了」——历史其实在 `.1` 里。
// 与 session-rewind / advisor / next-step 的口径一致（2 MB 滚动）。
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

import { AUDIT_MAX_BYTES, createAudit } from "../lib/audit.js";
import { auditPath } from "../lib/paths.js";

test("超过上限后滚动到 audit.jsonl.1，读侧仍能读到旧条目", async () => {
  const dataRoot = await mkdtemp(path.join(tmpdir(), "session-delete-audit-"));
  const audit = createAudit(dataRoot);
  const file = auditPath(dataRoot);
  await mkdir(path.dirname(file), { recursive: true });
  // 先塞一个「旧条目」，再把文件撑到接近上限
  await writeFile(file, `${JSON.stringify({ ts: "old", action: "plan", result: "ok" })}\n`);
  await writeFile(
    file,
    `${JSON.stringify({ ts: "old", action: "plan", result: "ok" })}\n${"x".repeat(AUDIT_MAX_BYTES - 60)}\n`,
  );

  const result = await audit.append({ action: "trash", result: "ok", sessionId: "s1" });
  assert.equal(result.ok, true);
  const rolled = await stat(`${file}.1`).then(
    (s) => s.size,
    () => 0,
  );
  assert.ok(rolled > 0, "超过上限应把旧内容滚到 .1");

  const read = await audit.read(10);
  assert.ok(
    read.some((entry) => entry.action === "trash"),
    "读侧要能读到刚写的条目",
  );
  assert.equal(await readFile(file, "utf8").then((t) => t.includes("trash")), true);

  await rm(dataRoot, { recursive: true, force: true });
});
