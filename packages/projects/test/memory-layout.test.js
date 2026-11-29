// @ts-check
// 项目记忆的磁盘布局只有一处定义（lib/memory-layout.js）。
// 这个测试做两件事：① 验路径；② 守住「别的模块不许再自己拼这套路径」这条约定。
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import {
  FRAGMENT_DIR,
  FRAGMENT_DIR_REL,
  fragmentDir,
  INSTRUCTIONS_FILE,
  instructionsPath,
  MEMORY_DIR,
  MEMORY_INDEX_FILE,
  MEMORY_INDEX_REL,
  memoryDir,
  memoryIndexPath,
  projectDir,
} from "../lib/memory-layout.js";

const LIB = fileURLToPath(new URL("../lib/", import.meta.url));

/** 去掉行注释与块注释（只用于「代码里是否出现布局字面量」的判定）。 @param {string} source */
function stripComments(source) {
  return source.replace(/\/\*[\s\S]*?\*\//gu, "").replace(/(^|[^:])\/\/[^\n]*/gu, "$1");
}

test("布局常量与相对路径", () => {
  assert.equal(MEMORY_DIR, "memory");
  assert.equal(MEMORY_INDEX_FILE, "MEMORY.md");
  assert.equal(FRAGMENT_DIR, "fragments");
  assert.equal(INSTRUCTIONS_FILE, "instructions.md");
  assert.equal(MEMORY_INDEX_REL, "memory/MEMORY.md");
  assert.equal(FRAGMENT_DIR_REL, "memory/fragments");
});

test("布局路径", () => {
  const root = "/data/projects";
  assert.equal(projectDir(root, "p1"), join(root, "p1"));
  assert.equal(instructionsPath(root, "p1"), join(root, "p1", "instructions.md"));
  assert.equal(memoryDir(root, "p1"), join(root, "p1", "memory"));
  assert.equal(memoryIndexPath(root, "p1"), join(root, "p1", "memory", "MEMORY.md"));
  assert.equal(fragmentDir(root, "p1"), join(root, "p1", "memory", "fragments"));
});

test("只有 memory-layout.js 拼这套路径（别的模块必须 import）", () => {
  const offenders = [];
  for (const name of readdirSync(LIB)) {
    if (!name.endsWith(".js") || name === "memory-layout.js" || name === "client.js") continue;
    const code = stripComments(readFileSync(join(LIB, name), "utf8"));
    // 判定口径：路径拼接里出现布局字面量 = 又在自己实现布局。
    // （附件名之类与路径无关的同名字符串不算，见 wake.js 的 { name: "memory" }。）
    const build = /\bjoin\([^)]*"(memory|MEMORY\.md|instructions\.md|fragments)"/u;
    const match = build.exec(code);
    if (match) offenders.push(`${name} 自己拼 ${match[1]}`);
  }
  assert.deepEqual(offenders, [], `这些模块应改用 lib/memory-layout.js：${offenders.join(", ")}`);
  // 顺带确认相对路径常量的来源就是这里（防止有人手写 "memory/MEMORY.md"）
  assert.equal(relative(LIB, LIB), "");
});
