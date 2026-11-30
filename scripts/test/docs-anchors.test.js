// @ts-check
// 契约：**测试文档里提到的插件锚点，必须在 client 半里真的存在**。
//
// 为什么：`docs/testing/<plugin>.md` 用 `data-*` 锚点描述断言（「点 `[data-x]`」「断言它存在」）。
// 锚点是**跨 agent 的契约**：另一个 agent 照着文档写冒烟脚本时，如果那个锚点早被改名/删掉，
// 它只会得到「找不到元素」——而且没人会怀疑文档写错了。
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..", "..");

/**
 * 文档提到、但**故意不在 client 里**的锚点（每条都要说明为什么）。
 * 新增条目请先确认：它是不是宿主的锚点（那就不是我们的契约），或者文档说的是「断言不存在」。
 */
const ALLOWED = {
  casefile: ["data-casefile-settings-save"], // 负向断言：文档要求「不存在保存按钮」
  "session-delete": ["data-session-delete-settings-save"], // 同上：改即存，不该有保存按钮
};

/** 从文档里抽「看起来属于该插件」的锚点。 @param {string} doc @param {string} pkg @returns {string[]} */
function anchorsOf(doc, pkg) {
  const prefix = pkg === "artifacts" ? "data-dsh-artifact" : `data-${pkg}`;
  return [...new Set([...doc.matchAll(/\[?(data-[a-z0-9-]+)/gu)].map((m) => m[1]))].filter((name) =>
    name.startsWith(prefix),
  );
}

test("docs/testing 里提到的插件锚点都在 client 半存在（或已在 ALLOWED 里说明）", () => {
  /** @type {string[]} */
  const problems = [];
  for (const pkg of readdirSync(join(root, "packages"))) {
    /** @type {string} */
    let doc;
    try {
      doc = readFileSync(join(root, "docs", "testing", `${pkg}.md`), "utf8");
    } catch {
      continue;
    }
    /** @type {string} */
    let client;
    try {
      // client 半可以拆成 chunk（ADR 0030）：锚点可能住在 `lib/client.<name>.js` 里。
      const libDir = join(root, "packages", pkg, "lib");
      const chunkSrc = readdirSync(libDir)
        .filter((name) => /^client\.[A-Za-z0-9._-]+\.js$/u.test(name))
        .map((name) => readFileSync(join(libDir, name), "utf8"));
      client = [readFileSync(join(libDir, "client.js"), "utf8"), ...chunkSrc].join("\n");
    } catch {
      // 没有 client 半的包：文档里的锚点无从谈起，跳过。
      continue;
    }
    const allowed = ALLOWED[/** @type {keyof typeof ALLOWED} */ (pkg)] ?? [];
    for (const anchor of anchorsOf(doc, pkg)) {
      if (client.includes(anchor)) continue;
      if (allowed.includes(anchor)) continue;
      problems.push(`${pkg}: 文档提到 [${anchor}]，但 client 半里没有`);
    }
  }
  assert.deepEqual(problems, [], problems.join("\n"));
});

test("ALLOWED 里的条目确实是「负向断言」（文档里紧邻否定词）", () => {
  for (const [pkg, list] of Object.entries(ALLOWED)) {
    for (const anchor of list) {
      const doc = readFileSync(join(root, "docs", "testing", `${pkg}.md`), "utf8");
      const line = doc.split("\n").find((item) => item.includes(anchor)) ?? "";
      assert.match(
        line,
        /不存在|不该有|不应有|没有/u,
        `${pkg}: ${anchor} 的允许理由应写在文档里（否定断言）`,
      );
    }
  }
});
