// @ts-check
// 契约：**`lib/` 里的导出必须真的有人在用**。
//
// 为什么：`export` 会掩盖死代码——TS 的 `noUnusedLocals` 对导出符号不生效，一个只为「可能有人用」
// 而导出的常量可以活很久。2026-11 的扫描发现 **202 个**这样的符号（占全部导出约 1/5）；
// 收窄后 `projects::ARTIFACT_KINDS` 立刻暴露成死常量。这条测试防止反弹。
//
// 判定口径（与当时的清理一致）：
//   - 引用面 = 同包其它 lib 文件 + 本包测试 + `scripts/` + `templates/` + `docs/`；
//   - 无论 `import { x }` 还是 `export { x } from "./y.js"`（index.js 的转发）都算引用；
//   - 规范副本（`fs-atomic.js` / `paths.js`）与 client 半不参与（前者逐字节锁定，后者不 import）。
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..", "..");
const SKIP_FILES = new Set(["client.js", "fs-atomic.js", "paths.js"]);

/** @param {string} text @returns {Set<string>} */
function exportedNames(text) {
  return new Set(
    [...text.matchAll(/^export (?:async )?(?:function|const|class) ([A-Za-z0-9_$]+)/gmu)].map((m) =>
      String(m[1]),
    ),
  );
}

test("lib/ 里没有「只在本文件用」的导出", () => {
  /** @type {string[]} */
  const offenders = [];
  for (const pkg of readdirSync(join(root, "packages"))) {
    const libDir = join(root, "packages", pkg, "lib");
    /** @type {string[]} */
    let files;
    try {
      files = readdirSync(libDir).filter((name) => name.endsWith(".js"));
    } catch {
      continue;
    }
    /** @type {Map<string, string>} */
    const sources = new Map(files.map((name) => [name, readFileSync(join(libDir, name), "utf8")]));
    // 引用面：本包测试 + 脚本 + 模板 + 文档 + 同包其它 lib（含 index.js 的 export ... from）
    const packageTestDir = join(root, "packages", pkg, "test");
    let tests = "";
    try {
      tests = readdirSync(packageTestDir)
        .filter((name) => name.endsWith(".js"))
        .map((name) => readFileSync(join(packageTestDir, name), "utf8"))
        .join("\n");
    } catch {
      /* 没有测试目录的包 */
    }
    for (const [name, text] of sources) {
      if (SKIP_FILES.has(name)) continue;
      const others = [...sources]
        .filter(([other]) => other !== name)
        .map(([, source]) => source)
        .join("\n");
      for (const symbol of exportedNames(text)) {
        const re = new RegExp(`\\b${symbol}\\b`, "u");
        if (re.test(others) || re.test(tests)) continue;
        offenders.push(`${pkg}/lib/${name}: ${symbol}`);
      }
    }
  }
  // scripts/ + docs/ 里按名字引用的常量（如 SETTINGS_FILE）属于真实公开面，单独放行。
  const allow = [
    "advisor/lib/budget.js: BUDGET_FILE",
    "advisor/lib/ledger.js: LEDGER_FILE",
    "advisor/lib/prompt.js: ADVISOR_SYSTEM_PROMPT",
    "advisor/lib/settings.js: SETTINGS_FILE",
    "advisor/lib/settings.js: SETTINGS_SCHEMA_VERSION",
    "btw/lib/settings.js: SETTINGS_FILE",
    "btw/lib/settings.js: SETTINGS_SCHEMA_VERSION",
    "next-step/lib/settings.js: readSettingsFile",
    "projects/lib/store.js: normalizePolicy",
    "projects/lib/store.js: normalizeThreadDefaults",
  ];
  assert.deepEqual(
    offenders.filter((row) => !allow.includes(row)),
    [],
    "这些导出没有调用方，去掉 export（或写进本测试的 allow 清单并说明用途）",
  );
});

/** 递归列出目录下所有 JS / MJS 源文件（跳过 node_modules 与隐藏目录）。 */
function sourceFiles(dir) {
  /** @type {string[]} */
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "node_modules" || entry.name.startsWith(".")) continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...sourceFiles(full));
    else if (entry.name.endsWith(".js") || entry.name.endsWith(".mjs")) out.push(full);
  }
  return out;
}

/** 仓库相对路径（用于报错信息）。 @param {string} abs @returns {string} */
function relOf(abs) {
  return abs.replace(`${root}/`, "");
}

// 工具链的公共面同样要收窄：无人引用的 export 会把「看起来的 API」变成死代码来源。
// 参考面 = scripts / packages / templates 下的全部 JS/MJS（含测试）；docs 里按名字引用的常量进 allow。
test("scripts/lib 的导出也必须真的有人用", () => {
  /** @type {string[]} */
  const offenders = [];
  const libFiles = sourceFiles(join(root, "scripts", "lib"));
  const all = [
    ...sourceFiles(join(root, "scripts")),
    ...sourceFiles(join(root, "packages")),
    ...sourceFiles(join(root, "templates")),
  ];
  /** @type {Map<string, string>} */
  const cache = new Map(all.map((name) => [name, readFileSync(name, "utf8")]));
  for (const name of libFiles) {
    const text = cache.get(name);
    if (text === undefined) continue;
    const others = [...cache]
      .filter(([other]) => other !== name)
      .map(([, otherText]) => otherText)
      .join("\n");
    for (const symbol of exportedNames(text)) {
      const re = new RegExp(`\\b${symbol}\\b`, "u");
      if (re.test(others)) continue;
      offenders.push(`${relOf(name)}: ${symbol}`);
    }
  }
  assert.deepEqual(
    offenders,
    [],
    `这些 scripts/lib 导出没有调用方，去掉 export（或进 allow 清单并说明）：\n${offenders.join("\n")}`,
  );
});
