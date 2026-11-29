// @ts-check
// 契约：**client 半手抄的常量，必须有对照测试**（`docs/plugin-conventions.md` §7.7.5）。
//
// 为什么：client 是 classic script，不能 import host 模块，于是有些常量只能两边各写一份。
// 漂移的后果都很具体：界面少列一个开关（用户永远打不开）、多列一个（点了没用）、
// 分块超过 host 上限（「全选后点了没反应」）。而漂移**不会报错**——两边各自自洽。
//
// 判定：某个全大写常量同时出现在 `lib/client.js` 与该包其它 lib 文件里 = 手抄；
// 该包必须有一个名字含 parity 的测试文件，且里面提到这个常量。
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..", "..");

/** 收集 client 与 host 两侧的常量名。 */
function constantsOf(pkg) {
  const client = readFileSync(join(root, "packages", pkg, "lib", "client.js"), "utf8");
  const clientNames = new Set(
    [...client.matchAll(/(?:var|const|let) ([A-Z][A-Z0-9_]+) = /gu)].map((match) =>
      String(match[1]),
    ),
  );
  /** @type {Set<string>} */
  const hostNames = new Set();
  /** @type {string[]} */
  let libs;
  try {
    libs = readdirSync(join(root, "packages", pkg, "lib"), { recursive: true })
      .filter(
        (name) => typeof name === "string" && name.endsWith(".js") && !name.endsWith("client.js"),
      )
      .map((name) => String(name));
  } catch {
    return { clientNames, hostNames };
  }
  for (const lib of libs) {
    const source = readFileSync(join(root, "packages", pkg, "lib", lib), "utf8");
    for (const match of source.matchAll(/(?:^|\n)(?:export )?const ([A-Z][A-Z0-9_]+) = /gu)) {
      hostNames.add(String(match[1]));
    }
  }
  return { clientNames, hostNames };
}

test("跨半手抄的常量都有对应的 parity 测试", () => {
  /** @type {string[]} */
  const problems = [];
  for (const pkg of readdirSync(join(root, "packages"))) {
    if (!existsSync(join(root, "packages", pkg, "lib", "client.js"))) continue;
    const { clientNames, hostNames } = constantsOf(pkg);
    const copied = [...clientNames].filter((name) => hostNames.has(name));
    if (copied.length === 0) continue;
    /** @type {string[]} */
    let tests;
    try {
      tests = readdirSync(join(root, "packages", pkg, "test")).filter((name) =>
        /parity/i.test(name),
      );
    } catch {
      tests = [];
    }
    const corpus = tests
      .map((name) => readFileSync(join(root, "packages", pkg, "test", name), "utf8"))
      .join("\n");
    for (const name of copied) {
      if (!corpus.includes(name)) {
        problems.push(`${pkg}: ${name} 是跨半手抄常量，但 ${pkg}/test/*parity* 里没有它的对照断言`);
      }
    }
  }
  assert.deepEqual(problems, [], problems.join("\n"));
});
