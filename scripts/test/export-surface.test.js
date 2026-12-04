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

// 「只声明不调用」的本地函数同样会掩盖死代码：export 有上面的守卫，局部 helper 没有。
// 判定口径：先屏蔽字符串/注释后找函数声明（避免把浏览器脚本模板里的代码当成本文件的函数），
// 再在**原始文本**里数名字出现次数（模板插值里的引用也算使用，宁缺毋滥）。
const BACKTICK = String.fromCharCode(96);

/** 把字符串/模板/注释替换成空格（保留换行）。 @param {string} text @returns {string} */
function maskCode(text) {
  const NL = String.fromCharCode(10);
  const PREFIX_CHARS = "/(,=:[!&|?{};+~-";
  const isSpace = (ch) => ch === " " || ch === NL || ch === "\t" || ch === "\r";
  const out = [];
  let state = "code";
  let prev = "";
  for (let i = 0; i < text.length; i += 1) {
    const c = text[i];
    const n = text[i + 1];
    if (state === "code") {
      if (c === "/" && (n === "/" || n === "*")) {
        state = n === "/" ? "line" : "block";
        out.push("  ");
        i += 1;
        continue;
      }
      if (c === "'" || c === '"' || c === BACKTICK) {
        state = c === BACKTICK ? "tpl" : c === "'" ? "sq" : "dq";
        out.push(" ");
        continue;
      }
      if (c === "/" && PREFIX_CHARS.includes(prev) && n !== "/" && n !== "*") {
        state = "regex";
        out.push(" ");
        continue;
      }
      out.push(c);
      if (!isSpace(c)) prev = c;
      continue;
    }
    if (state === "line") {
      if (c === NL) {
        state = "code";
        out.push(NL);
      } else out.push(" ");
      continue;
    }
    if (state === "block") {
      if (c === "*" && n === "/") {
        state = "code";
        out.push("  ");
        i += 1;
        continue;
      }
      out.push(c === NL ? NL : " ");
      continue;
    }
    if (state === "sq" || state === "dq") {
      if (c === "\\") {
        out.push("  ");
        i += 1;
        continue;
      }
      if (c === (state === "sq" ? "'" : '"')) state = "code";
      out.push(c === NL ? NL : " ");
      continue;
    }
    if (state === "tpl") {
      if (c === "\\") {
        out.push("  ");
        i += 1;
        continue;
      }
      if (c === BACKTICK) {
        state = "code";
        out.push(" ");
        continue;
      }
      out.push(c === NL ? NL : " ");
      continue;
    }
    if (c === "\\") {
      out.push("  ");
      i += 1;
      continue;
    }
    if (c === "/") {
      state = "code";
      out.push(" ");
      continue;
    }
    out.push(" ");
  }
  return out.join("");
}

/**
 * 判断 `function` 关键字是否处于语句位置（前面是 ; } { 或 export/文件首）。
 * @param {string} masked
 * @param {number} start
 * @returns {boolean}
 */
function isStatementFunction(masked, start) {
  let pos = start;
  for (;;) {
    let i = pos - 1;
    while (i >= 0 && /\s/u.test(masked[i])) i -= 1;
    if (i < 0) return true;
    if (";}{".includes(masked[i])) return true;
    if (masked.slice(Math.max(0, i - 5), i + 1) === "export") {
      pos = i - 5;
      continue;
    }
    return false;
  }
}

test("没有只声明不调用的本地函数（scripts + packages/*/lib，含 client 半）", () => {
  const files = [
    ...sourceFiles(join(root, "scripts")),
    ...sourceFiles(join(root, "packages")).filter(
      (file) => file.includes("/lib/") && !file.includes("/test/"),
    ),
  ];
  const originals = new Map(files.map((file) => [file, readFileSync(file, "utf8")]));
  // 一次性统计所有标识符出现次数：逐函数扫全文会让这条守卫跑 2 分钟。
  /** @type {Map<string, number>} */
  const wordCounts = new Map();
  const allText = [...originals.values()].join("\n");
  for (const match of allText.matchAll(/[A-Za-z0-9_$]+/gu)) {
    const word = String(match[0]);
    wordCounts.set(word, (wordCounts.get(word) ?? 0) + 1);
  }
  /** @type {{ file: string, name: string, exported: boolean }[]} */
  const declared = [];
  for (const [file, text] of originals) {
    const masked = maskCode(text);
    const declRe =
      /(?:^|[^A-Za-z0-9_$])(export\s+)?(?:async\s+)?function\s+([A-Za-z0-9_$]+)\s*\(|(export\s+)?(?:const|let)\s+([A-Za-z0-9_$]+)\s*=\s*(?:async\s*)?(?:\([^)]*\)|[A-Za-z0-9_$]+)\s*=>/gmu;
    for (const match of masked.matchAll(declRe)) {
      // 只统计「语句位置」的 function 声明：`return function`、参数里的 `function Foo()` 是值
      // （可能被 ModuleLoader / slots 取走），不算可删除的本地函数。
      if (!isStatementFunction(masked, match.index)) continue;
      declared.push({
        file,
        name: String(match[2] ?? match[4]),
        exported: match[1] !== undefined || match[3] !== undefined,
      });
    }
  }
  const offenders = [];
  for (const { file, name, exported } of declared) {
    if (exported) continue;
    const count = wordCounts.get(name) ?? 0;
    if (count <= 1) offenders.push(`${relOf(file)}: ${name}`);
  }
  assert.deepEqual(offenders, [], `这些本地函数只声明没调用，删掉：\n${offenders.join("\n")}`);
});

// 同一函数体在多个文件里逐字重复 = 复制粘贴债：改了 A 忘了 B 就会漂移。
// 规范副本（fs-atomic / paths / client 装载块等）由 ARCH008 逐字节锁定，这里排除它们；
// 其余文件之间出现 ≥8 行逐字相同的函数体即红（负向验证过）。
// 规范副本块（ARCH008 锁定）不参与重复检查，但同一个文件的其它函数参与。
/** 把 canonical 块内的非换行字符抹成空格（保留行结构）。 @param {string} text @returns {string} */
function stripCanonicalBlocks(text) {
  return text.replace(
    /\/\/ >>> canonical:start [^\n]*\n[\s\S]*?\/\/ <<< canonical:end [^\n]*/gu,
    (block) => block.replace(/[^\n]/gu, " "),
  );
}

test("非规范副本文件之间没有逐字重复的函数体", () => {
  const files = [
    ...sourceFiles(join(root, "scripts")),
    ...sourceFiles(join(root, "packages")).filter((file) => file.includes("/lib/")),
  ];
  /** @type {Map<string, string[]>} */
  const groups = new Map();
  for (const file of files) {
    const text = stripCanonicalBlocks(readFileSync(file, "utf8"));
    const masked = maskCode(text);
    const declRe = /(?:export\s+)?(?:async\s+)?function\s+([A-Za-z0-9_$]+)\s*\(/gu;
    for (const match of masked.matchAll(declRe)) {
      const start = match.index;
      const brace = masked.indexOf("{", start);
      if (brace < 0) continue;
      let depth = 0;
      let end = -1;
      for (let i = brace; i < masked.length; i += 1) {
        if (masked[i] === "{") depth += 1;
        else if (masked[i] === "}") {
          depth -= 1;
          if (depth === 0) {
            end = i + 1;
            break;
          }
        }
      }
      if (end < 0) continue;
      const body = masked.slice(start, end);
      if (body.split("\n").length < 9) continue;
      const normalized = body.replace(/\s+/gu, " ").trim();
      if (normalized.length < 200) continue;
      const entry = groups.get(normalized) ?? [];
      entry.push(`${relOf(file)}: ${String(match[1])}`);
      groups.set(normalized, entry);
    }
  }
  // B-8 显示格式：副本行为由 scripts/test/format-canonical.test.js 的 COPIES 表逐样本校验，
  // 这里允许它与参考实现同形（不是未登记的复制粘贴）。
  const DUP_ALLOW = new Set([
    "packages/advisor/lib/format.js: formatTokens",
    "packages/btw/lib/format.js: formatTokens",
    "packages/projects/lib/trash.js: formatBytes",
    "packages/session-delete/lib/plan.js: formatBytes",
    "packages/projects/lib/client.js: formatBytes",
    "packages/session-delete/lib/client.js: formatBytes",
  ]);
  console.log("DBG size", groups.size);
  for (const [_k, v] of groups) {
    if (v.some((x) => x.includes("waitUntil"))) console.log("DBG", JSON.stringify(v));
  }
  const offenders = [...groups.values()].filter(
    (entries) =>
      new Set(entries.map((entry) => entry.split(":")[0])).size >= 2 &&
      !entries.every((entry) => DUP_ALLOW.has(entry)),
  );
  assert.deepEqual(
    offenders,
    [],
    "这些函数体在多个文件里逐字重复（抽到 scripts/lib/，或写进 allow 并说明理由）：\n" +
      offenders.map((group) => group.join(" / ")).join("\n"),
  );
});
