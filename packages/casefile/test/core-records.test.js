// @ts-check
// 契约：项目内 JSONL 记录的两条规则——**文件表是唯一权威**、**同一 id 后者胜**（文件保持 append-only）。
import assert from "node:assert/strict";
import { appendFileSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { createRecords, RECORD_FILES } from "../lib/core/records.js";

/** @param {string} dataRoot */
function make(dataRoot) {
  return createRecords({
    root: dataRoot,
    projectDir: (id) => join(dataRoot, "projects", id),
    logger: { warn: () => {} },
  });
}

test("文件表覆盖全部记录类型，且文件名不重复", () => {
  const names = Object.values(RECORD_FILES);
  assert.equal(new Set(names).size, names.length, "文件名必须唯一（否则两类记录互相覆盖）");
  for (const name of names) assert.match(name, /\.jsonl$/u);
});

test("同一 id 后者胜，但文件仍是 append-only（两行都在）", () => {
  const root = mkdtempSync(join(tmpdir(), "casefile-records-"));
  const records = make(root);
  records.appendRecord("p1", "claims", { id: "c1", text: "v1" });
  records.appendRecord("p1", "claims", { id: "c1", text: "v2" });
  records.appendRecord("p1", "claims", { id: "c2", text: "other" });
  const rows = records.readRecords("p1", "claims");
  assert.deepEqual(
    rows.map((row) => `${row.id}:${row.text}`),
    ["c1:v2", "c2:other"],
    "同一 id 折叠成最新一版，顺序按首次出现",
  );
  const raw = readFileSync(join(root, "projects", "p1", RECORD_FILES.claims), "utf8");
  assert.equal(raw.trim().split("\n").length, 3, "文件必须保留全部追加行（可 diff、可审计）");
  rmSync(root, { recursive: true, force: true });
});

test("缺少文件读回空数组；坏行跳过不整块失败", () => {
  const root = mkdtempSync(join(tmpdir(), "casefile-records-bad-"));
  const records = make(root);
  assert.deepEqual(records.readRecords("nope", "evidence"), []);
  records.appendRecord("p1", "evidence", { id: "e1" });
  const file = join(root, "projects", "p1", RECORD_FILES.evidence);
  appendFileSync(file, "{坏行\n", "utf8");
  assert.deepEqual(
    records.readRecords("p1", "evidence").map((row) => row.id),
    ["e1"],
  );
  rmSync(root, { recursive: true, force: true });
});

test("readAll 返回的键与文件表一一对应", () => {
  const root = mkdtempSync(join(tmpdir(), "casefile-records-all-"));
  const records = make(root);
  records.appendRecord("p1", "features", { id: "f1" });
  const all = records.readAll("p1");
  assert.deepEqual(Object.keys(all).sort(), Object.keys(RECORD_FILES).sort());
  assert.equal(all.features.length, 1);
  assert.equal(all.claims.length, 0);
  rmSync(root, { recursive: true, force: true });
});
