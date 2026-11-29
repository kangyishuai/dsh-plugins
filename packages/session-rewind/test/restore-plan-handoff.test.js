// @ts-check
// 契约：`applyRestore` 必须消费**预演时算出的那份计划**，不许自己重算（W2）。
//
// 为什么这条重要：文件计划（恢复哪些、哪些冲突、哪些跳过）是唯一真相源。执行若自己再算一遍，
// 用户看到的预演清单和实际写盘就可能不一致——确认框写「恢复 3 个」，实际恢复 2 个，而且不报错。
// 结构上已经是对的（`rewind-flow` 先 `planRestore`，再把结果作为 `plan` 传给 `applyRestore`），
// 这条测试把「传进去的那份说了算」钉住。
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

import { createFileStore } from "../lib/files.js";

/** @param {Record<string, any>} [options] */
async function makeStore(options = {}) {
  const root = await mkdtemp(path.join(tmpdir(), "session-rewind-plan-handoff-"));
  const home = path.join(root, "data");
  const cwd = path.join(root, "work");
  await mkdir(cwd, { recursive: true });
  let counter = 0;
  const store = createFileStore({
    home,
    options,
    now: () => 1_700_000_000_000,
    randomHex: () => {
      counter += 1;
      return counter.toString(16).padStart(8, "0");
    },
  });
  return { root, cwd, store };
}

test("applyRestore 使用传入的 plan（不自己重算成空计划）", async () => {
  const { root, cwd, store } = await makeStore();
  await writeFile(path.join(cwd, "kept.txt"), "original");
  await store.recordChange({
    sessionId: "s",
    cwd,
    anchorSeq: 7,
    tool: "apply_patch",
    callId: "c1",
    path: "kept.txt",
    beforeContent: "original",
    afterContent: "changed",
  });
  await writeFile(path.join(cwd, "kept.txt"), "changed");

  const previewed = await store.planRestore({ sessionId: "s", targetSeq: 7, cwd });
  assert.equal(previewed.actions.length, 1, "预演应算出一条恢复动作");

  // 关键区分：`planRestoreShell()`（不传 plan 时的兜底）是**空计划**。所以
  //   - 真的用了传入的 plan → 文件被恢复；
  //   - 自己重算成 shell → 一个文件都不动。
  // 用「传入真计划、断言恢复成功」就能把两种实现分开。
  const result = await store.applyRestore({
    sessionId: "s",
    cwd,
    plan: previewed,
    auditId: "audit-handoff",
  });
  assert.deepEqual(result.restored, ["kept.txt"], "执行必须照传入的计划恢复");
  assert.equal(await readFile(path.join(cwd, "kept.txt"), "utf8"), "original");

  await rm(root, { recursive: true, force: true });
});
