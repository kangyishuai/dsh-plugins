// @ts-check
// 契约：artifacts 的 `meta.json` 是**持久格式**，写入时必须带结构版本。
//
// 为什么：没有版本号时，「以后改字段语义」无法安全迁移——旧条目会被新代码按新语义读错，
// 而且读侧根本不知道自己读的是哪一代（`normalizeMeta` 只能靠字段缺失猜）。
// 与 advisor 设置文件（第 69 轮）是同一个教训：**结构版本是纯增量契约**。
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

import { createArtifactStore, META_SCHEMA } from "../lib/store.js";

test("新建工件的 meta.json 带 schema 版本", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "artifacts-meta-schema-"));
  try {
    const store = createArtifactStore({ root });
    const created = await store.create({
      title: "带版本的工件",
      kind: "markdown",
      content: "# hi\n",
    });
    const metaPath = path.join(root, "artifacts", created.id, "meta.json");
    const meta = JSON.parse(await readFile(metaPath, "utf8"));
    assert.equal(meta.schema, META_SCHEMA, "meta.json 必须声明结构版本");
    assert.equal(meta.id, created.id, "原有字段不能被覆盖");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("读侧忽略不认识的字段：带额外字段的旧 meta 仍能读出", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "artifacts-meta-tolerate-"));
  try {
    const store = createArtifactStore({ root });
    const created = await store.create({ title: "t", kind: "html", content: "<b>x</b>" });
    const metaPath = path.join(root, "artifacts", created.id, "meta.json");
    const meta = JSON.parse(await readFile(metaPath, "utf8"));
    const { writeFile } = await import("node:fs/promises");
    await writeFile(metaPath, JSON.stringify({ ...meta, futureField: "unknown" }));
    const listed = await store.list({});
    assert.ok(
      listed.some((item) => item.id === created.id),
      "不认识的字段不该让条目消失",
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
