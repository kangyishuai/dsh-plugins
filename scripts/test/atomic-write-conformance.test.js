// @ts-check
// 跨包规范副本的行为对照测试：8 个包的 lib/fs-atomic.js 必须**行为一致**。
// 文本一致性由 scripts/check-architecture.mjs（ARCH008）保证；这里保证行为——
// 只写一份测试、对 8 份副本各跑一遍，避免测试也跟着抄 8 份。
import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { listPluginDirs, REPO_ROOT } from "../lib/repo.mjs";

/** @param {string} plugin */
async function load(plugin) {
  return import(`../../packages/${plugin}/lib/fs-atomic.js`);
}

const plugins = listPluginDirs(REPO_ROOT);

test("每个包都有 lib/fs-atomic.js，且导出同一组原语", async () => {
  assert.ok(plugins.length >= 8, `插件数量异常：${plugins.length}`);
  for (const plugin of plugins) {
    const mod = await load(plugin);
    for (const name of [
      "isTempSibling",
      "writeFileAtomic",
      "writeFileAtomicSync",
      "writeJsonAtomic",
      "writeJsonAtomicSync",
    ]) {
      assert.equal(typeof mod[name], "function", `${plugin} 缺 ${name}`);
    }
  }
});

for (const plugin of plugins) {
  test(`${plugin}: 原子写语义`, async () => {
    const { isTempSibling, writeFileAtomic, writeJsonAtomic, writeFileAtomicSync } =
      await load(plugin);
    const dir = mkdtempSync(join(tmpdir(), `dsh-atomic-${plugin}-`));
    try {
      // 自动建父目录、JSON 格式统一、不残留临时文件
      const json = join(dir, "nested", "a.json");
      await writeJsonAtomic(json, { a: 1 });
      assert.equal(readFileSync(json, "utf8"), '{\n  "a": 1\n}\n');
      assert.deepEqual(readdirSync(join(dir, "nested")), ["a.json"]);

      // 并发整份替换：内容总是某一次完整结果，且不留临时文件
      await Promise.all(Array.from({ length: 24 }, (_v, i) => writeFileAtomic(json, `v${i}`)));
      assert.match(readFileSync(json, "utf8"), /^v\d+$/u);
      assert.deepEqual(readdirSync(join(dir, "nested")), ["a.json"]);

      // mode 保留（可执行位）
      const exe = join(dir, "run.sh");
      await writeFileAtomic(exe, "#!/bin/sh\n", { mode: 0o755 });
      assert.equal(statSync(exe).mode & 0o777, 0o755);

      // 同步版与异步版同一命名/格式
      const syncFile = join(dir, "sync.json");
      writeFileAtomicSync(syncFile, "sync\n", { mode: 0o600 });
      assert.equal(readFileSync(syncFile, "utf8"), "sync\n");
      assert.equal(statSync(syncFile).mode & 0o777, 0o600);

      // 识别新命名与历史残留
      assert.equal(isTempSibling("a.json.123-1-abcd.tmp"), true, "新命名");
      assert.equal(isTempSibling("a.json.tmp"), true, "历史固定名");
      assert.equal(isTempSibling("a.json.tmp-1712"), true, "历史 tmp- 名");
      assert.equal(isTempSibling("a.json"), false);
      assert.equal(isTempSibling("a.tmp.json"), false, "数据文件不能误判为临时文件");

      // 写失败：抛出原始错误、目标不变、临时文件被清理
      const before = readFileSync(json, "utf8");
      const failing = {
        async mkdir() {},
        async writeFile() {
          throw Object.assign(new Error("disk full"), { code: "ENOSPC" });
        },
        async chmod() {},
        async rename() {},
        async rm() {
          throw new Error("rm failed too");
        },
      };
      await assert.rejects(() => writeFileAtomic(json, "bad", { fs: failing }), /disk full/u);
      assert.equal(readFileSync(json, "utf8"), before, "失败不能改动目标文件");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
}

test("规范副本与文档逐字节一致（ARCH008 的测试侧守卫）", async () => {
  const { canonicalFromDoc, canonicalFromFile, normalizeBlock } = await import(
    "../check-architecture.mjs"
  );
  const doc = readFileSync(join(REPO_ROOT, "docs", "architecture", "cross-cutting.md"), "utf8");
  const expected = canonicalFromDoc(doc, "atomic-write");
  assert.ok(expected, "文档缺 canonical:atomic-write 块");
  for (const plugin of plugins) {
    const file = readFileSync(join(REPO_ROOT, "packages", plugin, "lib", "fs-atomic.js"), "utf8");
    const actual = canonicalFromFile(file, "atomic-write");
    assert.ok(actual, `${plugin} 缺标记块`);
    assert.equal(normalizeBlock(actual), normalizeBlock(expected), `${plugin} 副本与文档不一致`);
  }
});
