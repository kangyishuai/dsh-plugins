// @ts-check
// 契约：**迷你 React 运行时与测试侧的遍历/轮询助手只有一份**（`scripts/lib/client-test-runtime.mjs`）。
//
// 为什么：client 半是 classic script、不能 import，测试只能「真执行源码 + 假 React」驱动组件。
// 这段运行时原来在 6 个测试文件里各抄一份（3,020–3,849 字符不等，已经漂了）：修一个 hook 语义
// 要改六处，而漂移只会在某个包的测试里显形。已迁移 1 处，其余 5 处在下面白名单里（只许变短）。
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..", "..");

/** 还没迁移的副本（只许从这里删，不许新增）。 */
const PENDING = new Set([]);

test("除白名单外，测试里不许再自带迷你 hooks 运行时", () => {
  /** @type {string[]} */
  const offenders = [];
  for (const pkg of readdirSync(join(root, "packages"))) {
    const testDir = join(root, "packages", pkg, "test");
    /** @type {string[]} */
    let files;
    try {
      files = readdirSync(testDir).filter((name) => name.endsWith(".js"));
    } catch {
      continue;
    }
    for (const name of files) {
      const source = readFileSync(join(testDir, name), "utf8");
      if (!/function createHooks\(\)/u.test(source)) continue;
      const rel = `${pkg}/test/${name}`;
      if (PENDING.has(rel)) continue;
      offenders.push(rel);
    }
  }
  assert.deepEqual(
    offenders,
    [],
    `这些测试自带 hooks 运行时：${offenders.join(", ")}（用 scripts/lib/client-test-runtime.mjs）`,
  );
});

test("白名单只许变短：每条都必须真的还有本地副本", () => {
  const missing = [...PENDING].filter((rel) => {
    const source = readFileSync(join(root, "packages", rel), "utf8");
    return !/function createHooks\(\)/u.test(source);
  });
  assert.deepEqual(missing, [], `这些已迁移，请从白名单删掉：${missing.join(", ")}`);
});

test("测试里不许再自带 findElement / waitUntil（用 shared 运行时的版本）", () => {
  const offenders = [];
  for (const pkg of readdirSync(join(root, "packages"))) {
    const testDir = join(root, "packages", pkg, "test");
    let files;
    try {
      files = readdirSync(testDir).filter((name) => name.endsWith(".js"));
    } catch {
      continue;
    }
    for (const name of files) {
      const source = readFileSync(join(testDir, name), "utf8");
      if (/^function findElement\(|^async function waitUntil\(/mu.test(source)) {
        offenders.push(`${pkg}/test/${name}`);
      }
    }
  }
  assert.deepEqual(offenders, [], `这些测试自带遍历/轮询助手：${offenders.join(", ")}`);
});
