// @ts-check
// 契约：回收站模块是**独立门面**（能力注入、不依赖 CaseStore 实例），并守住三条 ADR 0002 不变量。
//
// 为什么单独测它：搬运/恢复/清空是破坏性动作，它的正确性靠的是不变量而不是「调用没报错」：
// ① 只认认识的条目形状；② 来历不明的条目保留并计数；③ 恢复前校验 project.json 与条目名一致。
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { CaseStoreError } from "../lib/core/store.js";
import { createProjectTrash, TRASH_ENTRY_RE } from "../lib/core/trash.js";

/** 建一个只带最小依赖的门面。 @param {string} dataRoot */
function makeTrash(dataRoot) {
  return createProjectTrash({
    dataRoot,
    logger: { warn: () => {} },
    projectDir: (id) => join(dataRoot, "projects", id),
    // 最小 stub：dropProject 只需要「项目存在」这一件事。
    getProject: (id) => ({ id, title: id, state: "active" }),
    // 真实 store 的 readJson 会读盘；这里用同样的语义（读不到返回 null）。
    readJson: (file) => {
      try {
        return JSON.parse(readFileSync(file, "utf8"));
      } catch {
        return null;
      }
    },
    CaseStoreError,
  });
}

test("条目名只认 <ISO 时间戳>-<projectId> 形状", () => {
  assert.ok(TRASH_ENTRY_RE.test("2026-11-29T12-00-00-123Z-demo"));
  for (const bad of [
    "plain",
    "../etc",
    "2026-11-29T12:00:00Z-demo",
    "2026-11-29T12-00-00-123Z-Demo",
  ]) {
    assert.equal(TRASH_ENTRY_RE.test(bad), false, `${bad} 不该被认成条目`);
  }
});

test("scanTrash：认识的条目列出来，不认识的只计数（不删不猜）", () => {
  const root = mkdtempSync(join(tmpdir(), "casefile-trash-"));
  const trash = makeTrash(root);
  const projects = join(root, "projects", "demo");
  mkdirSync(projects, { recursive: true });
  writeFileSync(
    join(projects, "project.json"),
    `${JSON.stringify({ id: "demo", title: "Demo", state: "active" })}\n`,
  );
  trash.dropProject("demo");
  mkdirSync(join(root, "trash", "some-unknown-thing"), { recursive: true });
  const { entries, unknown } = trash.scanTrash();
  assert.equal(entries.length, 1, "清空的目录应作为条目列出来");
  assert.deepEqual(unknown, ["some-unknown-thing"], "不认识的条目单独计数");
  rmSync(root, { recursive: true, force: true });
});

test("restoreTrash：project.json 的 id 与条目名不一致时拒绝并留在回收站", () => {
  const root = mkdtempSync(join(tmpdir(), "casefile-trash-mismatch-"));
  const trash = makeTrash(root);
  const projects = join(root, "projects", "demo");
  mkdirSync(projects, { recursive: true });
  writeFileSync(join(projects, "project.json"), `${JSON.stringify({ id: "demo" })}\n`);
  const { trashedTo } = trash.dropProject("demo");
  // 把 manifest 改成别的 id
  writeFileSync(join(trashedTo, "project.json"), `${JSON.stringify({ id: "other" })}\n`);
  const name = trashedTo.split("/").pop();
  assert.throws(() => trash.restoreTrash(String(name)), /不一致/u);
  assert.equal(readFileSync(join(trashedTo, "project.json"), "utf8").includes("other"), true);
  rmSync(root, { recursive: true, force: true });
});
