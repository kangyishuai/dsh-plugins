// @ts-check
// ADR 0002 的回收站不变量：**未知/坏掉的条目必须保留并告警**，不能静默跳过。
//
// 为什么：静默跳过的后果是「面板里少了一条、用户以为清干净了」，而目录还占着磁盘；
// 反过来说，如果实现改成「删掉不认识的东西」，那就是数据丢失。这条测试把「保留 + 告警」钉住。
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

import { createFileStore } from "../lib/files.js";

test("listTrash：manifest 坏掉的条目被跳过，但**保留在磁盘上并告警**", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "session-rewind-trash-unknown-"));
  const home = path.join(root, "data");
  const cwd = path.join(root, "work");
  await mkdir(cwd, { recursive: true });
  const store = createFileStore({
    home,
    now: () => 1_700_000_000_000,
    randomHex: () => "abcd1234",
  });

  // 造一个「不认识」的回收站条目：有目录、没有 manifest.json
  // 布局：<dataRoot>/session-rewind/trash/<sessionId>/<auditId>（插件目录由 files.js 追加）
  const unknownDir = path.join(home, "session-rewind", "trash", "s1", "op-unknown");
  await mkdir(unknownDir, { recursive: true });
  await writeFile(path.join(unknownDir, "leftover.txt"), "别删我");

  /** @type {string[]} */
  const warnings = [];
  const original = console.warn;
  console.warn = (/** @type {any} */ message) => warnings.push(String(message));
  /** @type {any[]} */
  let listed;
  try {
    listed = await store.listTrash({ sessionId: "s1" });
  } finally {
    console.warn = original;
  }

  assert.deepEqual(listed, [], "坏条目不该出现在结果里（不能当正常操作渲染）");
  assert.ok(warnings.length >= 1, "必须告警，不能静默跳过");
  assert.match(warnings[0], /op-unknown/u, "告警里要能定位到具体条目");
  // 关键：目录与内容都还在
  const { readdir } = await import("node:fs/promises");
  assert.deepEqual((await readdir(unknownDir)).sort(), ["leftover.txt"]);

  await rm(root, { recursive: true, force: true });
});
