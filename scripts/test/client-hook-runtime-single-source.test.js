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

/** 递归列出一个测试目录下的 .js / .mjs 文件。 @param {string} dir @returns {string[]} */
function testFiles(dir) {
  /** @type {string[]} */
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...testFiles(full));
    else if (entry.name.endsWith(".js") || entry.name.endsWith(".mjs")) out.push(full);
  }
  return out;
}

// 例外清单：确实要模拟「chunk 装载失败」等异常语义的桩（当前为空）。
const CHUNK_STUB_ALLOW = new Set();

/** 抓 `require.async = <右侧>` 的右侧首行（共享 helper 必须是 makeChunkAsyncRequire(...)）。 */
const CHUNK_STUB_ASSIGN = /require\.async\s*=\s*(.*)$/gmu;

/** 这一行右侧是不是共享 helper？ @param {string} rhs @returns {boolean} */
function isSharedChunkStub(rhs) {
  return /^makeChunkAsyncRequire\(/u.test(rhs.trim());
}

/** 文件里是否还有手写桩。 @param {string} source @returns {boolean} */
function hasHandwrittenStub(source) {
  return [...source.matchAll(CHUNK_STUB_ASSIGN)].some((match) => !isSharedChunkStub(match[1]));
}

/** 扫描所有包的测试文件，返回仍在手写 require.async 桩的文件。 @returns {string[]} */
function handwrittenChunkStubs() {
  /** @type {string[]} */
  const offenders = [];
  for (const pkg of readdirSync(join(root, "packages"), { withFileTypes: true })) {
    if (!pkg.isDirectory()) continue;
    const testDir = join(root, "packages", pkg.name, "test");
    let files;
    try {
      files = testFiles(testDir);
    } catch {
      continue;
    }
    for (const file of files) {
      const rel = `${pkg.name}/test/${file.slice(testDir.length + 1)}`;
      if (CHUNK_STUB_ALLOW.has(rel)) continue;
      if (hasHandwrittenStub(readFileSync(file, "utf8"))) offenders.push(rel);
    }
  }
  return offenders;
}

// ADR 0030 铁律 5 的机器化：chunk 装载桩只能有一份实现（scripts/lib/client-test-runtime.mjs）。
// 为什么：历史上 6 个手搓 vm 沙箱各漏过一次 require.async，直到真机冒烟才暴露；
// 迁移到 makeChunkAsyncRequire + makeVmChunkDefinitionOf 之后，新沙箱不再有第二套写法。
test("chunk 装载桩只允许共享实现（makeChunkAsyncRequire），不许再手写 require.async", () => {
  const offenders = handwrittenChunkStubs();
  const staleAllow = [...CHUNK_STUB_ALLOW].filter(
    (rel) => !hasHandwrittenStub(readFileSync(join(root, "packages", rel), "utf8")),
  );
  assert.deepEqual(
    { offenders, staleAllow },
    { offenders: [], staleAllow: [] },
    `这些测试还在手写 chunk 装载桩：${offenders.join(", ")}（用 makeChunkAsyncRequire / makeVmChunkDefinitionOf）`,
  );
});

// 测试侧也有「同一语义多份实现」：元素树取文本、Remote 契约扫描曾在 9 / 6 个测试文件里各抄一份。
// 迁移到 `client-test-runtime.mjs` 的 `textOf` 与 `remote-contracts.mjs` 的两个函数之后，这里禁止回流。
/** @type {{ name: string, pattern: RegExp }[]} */
const LOCAL_TEST_HELPERS = [
  { name: "textOf", pattern: /function textOf\(/u },
  { name: "classBodyOf", pattern: /function classBodyOf\(/u },
  { name: "declaredRemotes", pattern: /function declaredRemotes\(/u },
];
/** 允许保留本地副本的测试文件（附原因，只许变短）。 @type {Set<string>} */
const TEST_HELPER_ALLOW = new Set();

test("测试侧公共助手只允许共享实现（textOf / classBodyOf / declaredRemotes）", () => {
  /** @type {string[]} */
  const offenders = [];
  for (const pkg of readdirSync(join(root, "packages"), { withFileTypes: true })) {
    if (!pkg.isDirectory()) continue;
    const testDir = join(root, "packages", pkg.name, "test");
    let files;
    try {
      files = testFiles(testDir);
    } catch {
      continue;
    }
    for (const file of files) {
      const rel = `${pkg.name}/test/${file.slice(testDir.length + 1)}`;
      if (TEST_HELPER_ALLOW.has(rel)) continue;
      const source = readFileSync(file, "utf8");
      for (const helper of LOCAL_TEST_HELPERS) {
        if (helper.pattern.test(source)) offenders.push(`${rel}: ${helper.name}`);
      }
    }
  }
  assert.deepEqual(
    offenders,
    [],
    `这些测试还在本地实现公共助手：\n${offenders.join("\n")}（textOf 用 client-test-runtime，Remote 契约用 remote-contracts）`,
  );
});
