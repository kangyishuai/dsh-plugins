// @ts-check
// 契约**反向**校验（backlog 最后一项）：§8.3 只校验"文档写了 → 源码存在"；
// 这里反过来——**源码实际返回的顶层字段，必须都能在 §8.3 该方法的行里找到**。
// 做法是运行时驱动真实 library（临时目录），把每个方法的成功响应收集起来，再和文档逐字段对账。
// 好处：不靠正则猜实现，改字段一定会让这条测试红。
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { createArtifactLibrary } from "../lib/library.js";
import { createArtifactStore } from "../lib/store.js";

const DOCS_URL = new URL("../../../docs/plugin-conventions.md", import.meta.url);

/** 从 §8.3 表格里取某个方法的整行文本。 @param {string} docs @param {string} method */
function docRowOf(docs, method) {
  const pattern = new RegExp(`^\\| \`artifacts/${method}\`[^\\n]*$`, "mu");
  const match = pattern.exec(docs);
  assert.ok(match, `§8.3 缺少 artifacts/${method} 的行`);
  return match[0];
}

/**
 * 用回收站里的第一条 `trashKey` 调一次 `purge({ dryRun: true })`。
 * `purge` 要求显式选择器（`ids` 或 `projectId`），空调用会回 `artifacts/invalid`。
 * @param {any} library
 * @returns {Promise<any>}
 */
async function purgeDryRunWithTrashKey(library) {
  const listed = await library.trash();
  const key = listed?.artifacts?.[0]?.trashKey;
  assert.ok(typeof key === "string" && key !== "", "回收站里应有条目可供 purge 对账");
  return library.purge({ ids: [key], dryRun: true });
}

/**
 * 从文档行里抽出"文档提到的标识符"集合：只认反引号代码段里的 token，
 * 避免 `id` 这种子串在普通文字里被误判成"已记录"。
 * @param {string} row
 * @returns {Set<string>}
 */
function documentedTokens(row) {
  /** @type {Set<string>} */
  const tokens = new Set();
  for (const span of row.matchAll(/`([^`]+)`/gu)) {
    for (const token of span[1].matchAll(/[A-Za-z][A-Za-z0-9_]*/gu)) tokens.add(token[0]);
  }
  return tokens;
}

/**
 * 收集一次成功响应里**除信封外**的顶层字段。
 * @param {any} result
 * @returns {string[]}
 */
function fieldsOf(result) {
  assert.equal(result?.ok, true, "该用例必须是成功响应用来对账字段");
  return Object.keys(result).filter((key) => key !== "ok" && key !== "contract");
}

test("§8.3 反向校验：每个方法的成功响应字段都能在文档行里找到", async () => {
  const root = await mkdtemp(join(tmpdir(), "dsh-artifacts-contract-fields-"));
  const docs = await readFile(DOCS_URL, "utf8");
  try {
    const store = createArtifactStore({ root });
    const library = createArtifactLibrary({ store });
    const created = await store.create({ title: "Fields", html: "<h1>v1</h1>" });
    await store.append(created.id, { html: "<h1>v2</h1>" });

    /** @type {Array<[string, any]>} */
    const successes = [
      ["version", await library.version()],
      ["list", await library.list({})],
      ["latest", await library.latest({ id: created.id })],
      ["latest", await library.latest({ id: created.id, since: 2 })],
      ["diff", await library.diff({ id: created.id })],
      ["annotate", await library.annotate({ id: created.id, text: "一条批注" })],
      ["notes", await library.notes({ id: created.id })],
      [
        "share",
        await library.share({
          id: created.id,
          mode: "password",
          password: "contract-fields",
          iterations: 100_000,
        }),
      ],
      ["archive", await library.archive({ ids: [created.id], archived: true })],
      ["restore", await library.restore({ ids: [created.id] })],
      ["remove", await library.remove({ ids: [created.id] })],
      ["trash", await library.trash()],
      // purge 必须带选择器：从回收站列表里拿 trashKey 再 dryRun（真实链路）
      ["purge", await purgeDryRunWithTrashKey(library)],
    ];

    for (const [method, result] of successes) {
      const tokens = documentedTokens(docRowOf(docs, method));
      for (const field of fieldsOf(result)) {
        assert.ok(
          tokens.has(field),
          `artifacts/${method} 返回了未写进 §8.3 的字段 \`${field}\`（反向校验失败）`,
        );
      }
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
