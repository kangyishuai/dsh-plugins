// @ts-check
// 契约：**客户端调用的每个 RPC 都必须在 host 半声明为 Remote**。
//
// 为什么：少一条 `declareRemote` 只会让那**一个**端点 404（docs/runtime 0.2.2-rc.3 §12.6）——
// 页面照常渲染，只有那个动作点了没反应。ARCH012 只查反方向（声明了但没人调 = 死端点），
// 这个方向（调用了但没声明 = 404）此前没有任何守卫。
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..", "..");

/**
 * Remotes 不是逐条 `declareRemote(...)` 声明、而是**遍历方法集**声明的包。
 * 这些包的「唯一权威」是那份方法集本身，所以这里改成核对那份清单。
 */
const LOOP_DECLARED = {
  artifacts: {
    service: "packages/artifacts/lib/service.js",
    methods: "packages/artifacts/lib/library.js",
  },
};

test("客户端调用的 RPC 都有对应的 declareRemote", () => {
  /** @type {string[]} */
  const problems = [];
  for (const pkg of readdirSync(join(root, "packages"))) {
    /** @type {string} */
    let client;
    try {
      client = readFileSync(join(root, "packages", pkg, "lib", "client.js"), "utf8");
    } catch {
      continue;
    }
    /** @type {string} */
    let service;
    try {
      service = readFileSync(join(root, "packages", pkg, "lib", "service.js"), "utf8");
    } catch {
      continue;
    }
    /** @type {Set<string>} */
    const called = new Set();
    for (const match of client.matchAll(
      /(?:call|rpc|invoke|remote)\s*\(\s*(?:[^,()]+,\s*)?"([a-zA-Z][a-zA-Z0-9]*)"/gu,
    )) {
      called.add(String(match[1]));
    }
    if (called.size === 0) continue;
    /** @type {Set<string>} */
    const declared = new Set(
      [...service.matchAll(/declareRemote\(\w+,\s*"([\w$]+)"\)/gu)].map((match) =>
        String(match[1]),
      ),
    );
    const loop = LOOP_DECLARED[pkg];
    if (loop !== undefined) {
      const library = readFileSync(join(root, loop.methods), "utf8");
      for (const match of library.matchAll(/"([a-zA-Z][a-zA-Z0-9]*)",?\n/gu)) {
        declared.add(String(match[1]));
      }
    }
    for (const name of called) {
      if (!declared.has(name)) problems.push(`${pkg}: client 调用了 ${name}()，但 host 半没有声明`);
    }
  }
  assert.deepEqual(problems, [], problems.join("\n"));
});

test("遍历声明的包确实还在遍历（allowlist 不许过期）", () => {
  for (const [pkg, spec] of Object.entries(LOOP_DECLARED)) {
    const service = readFileSync(join(root, spec.service), "utf8");
    assert.match(
      service,
      /for \(const method of [A-Z_]+\) declareRemote\(/u,
      `${pkg} 已改为逐条声明？请从 LOOP_DECLARED 删掉这条`,
    );
  }
});
