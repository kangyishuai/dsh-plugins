#!/usr/bin/env node
// @ts-check
// 用法：node scripts/check-architecture.mjs
//
// 把 [docs/architecture/README.md] 里的架构规则变成机器检查：包隔离、半分割、入口叶子、
// 跨包概念的规范副本（逐字节锁）、文件体积棘轮（ARCH006）、函数体积棘轮（ARCH018）。
// error 让 `pnpm verify` 失败，warn 只提示。
//
// 设计原则：这里只放**确定性、无歧义**的规则——能用一行正则判定的，就不要靠人评审。
// 「同一个概念有多种实现」这种需要语义判断的检查不适合放这里（会误报），
// 改成「规范化后逐字节相同」这种可判定的形式。
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, posix } from "node:path";
import { isMain, listPluginDirs, REPO_ROOT } from "./lib/repo.mjs";

/** @typedef {{ level: "error" | "warn", rule: string, message: string }} Issue */

const BASELINE_REL = join("scripts", "architecture-baseline.json");
const CONCEPTS_DOC_REL = join("docs", "architecture", "cross-cutting.md");
/** 宿主满足的运行时依赖：`react` 由宿主 client 运行时提供，其余一律必须是 `@deepseek-ai/*` seam。 */
const RUNTIME_ALLOWED = new Set(["react"]);
/** 宿主 seam 前缀：运行时由宿主提供，插件不声明依赖。 */
const SEAM_PREFIX = "@deepseek-ai/";
/** host 半里不该出现的宿主包前缀（那是给 client 半的）。 */
const CLIENT_ONLY_PREFIX = "@deepseek-ai/dsh-client-";

/**
 * @type {{
 *   fileLineCeiling: number,
 *   oversize: Record<string, number>,
 *   legacy: { dataRootSites: Record<string, number>, unusedRemotes: Record<string, string[]> },
 * }}
 */
/**
 * @typedef {{
 *   fileLineCeiling: number,
 *   oversize: Record<string, number>,
 *   oversizeAdjustments: Record<string, Array<{ delta: number, reason: string, adr: string, at: string }>>,
 *   functionLineCeiling: number,
 *   functionSizes: Record<string, number>,
 *   functionSizeAdjustments: Record<string, Array<{ delta: number, reason: string, adr: string, at: string }>>,
 *   legacy: { dataRootSites: Record<string, number>, unusedRemotes: Record<string, string[]> },
 * }} ArchBaseline
 */

/** @type {ArchBaseline} */
export const DEFAULT_BASELINE = {
  fileLineCeiling: 2000,
  oversize: {},
  oversizeAdjustments: {},
  functionLineCeiling: 250,
  functionSizes: {},
  functionSizeAdjustments: {},
  legacy: { dataRootSites: {}, unusedRemotes: {} },
};

/**
 * 递归列出目录下的 `.js` / `.mjs` 文件（POSIX 相对路径，跳过 node_modules 与点目录）。
 * @param {string} root
 * @param {string} rel
 * @returns {string[]}
 */
function listSourceFiles(root, rel) {
  const dir = join(root, rel);
  if (!existsSync(dir)) return [];
  /** @type {string[]} */
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "node_modules" || entry.name.startsWith(".")) continue;
    const childRel = posix.join(rel, entry.name);
    if (entry.isDirectory()) out.push(...listSourceFiles(root, childRel));
    else if (entry.isFile() && /\.(?:js|mjs)$/u.test(entry.name)) out.push(childRel);
  }
  return out;
}

/**
 * 参与棘轮与规则检查的全部源码（插件 lib / 插件 test / scripts）。
 * @param {string} root
 * @returns {string[]}
 */
export function listCheckedFiles(root) {
  const files = [];
  for (const plugin of listPluginDirs(root)) {
    files.push(...listSourceFiles(root, posix.join("packages", plugin, "lib")));
    files.push(...listSourceFiles(root, posix.join("packages", plugin, "test")));
  }
  files.push(...listSourceFiles(root, "scripts"));
  return files.sort();
}

/**
 * 行数：与 `wc -l` 同口径（末尾换行不算一行）。
 * @param {string} text
 * @returns {number}
 */
export function countLines(text) {
  if (text === "") return 0;
  return text.split("\n").length - (text.endsWith("\n") ? 1 : 0);
}

/**
 * 函数体的起始行：
 * - `function` 声明（含 `export` / `async` 前缀）；
 * - 赋值给 const/let/var 的**块体**箭头函数（`const X = (…) => {`，含 async）。
 * 类方法仍不匹配（需要类作用域信息，见 ADR 0031 的已知边界）。
 */
const FUNCTION_DECL_RE =
  /^[ \t]*(?:(?:export\s+)?(?:async\s+)?function\s+([A-Za-z_$][\w$]*)\s*\(|(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s*)?(?:\([^)]*\)|[A-Za-z_$][\w$]*)\s*=>\s*\{)/u;

/**
 * 列出源码里的 `function` 声明及其行数（含嵌套函数；按花括号配对切界）。
 *
 * 只做确定性判定：花括号在字符串/模板里也会被计数，因此对「切不到闭合」的函数返回
 * `lines: -1`（调用方按未知处理，不参与棘轮），避免把未知当成超限。
 * @param {string} text
 * @returns {Array<{ name: string, lines: number, start: number }>}
 */
export function listFunctions(text) {
  const lines = text.split("\n");
  /** @type {Array<{ name: string, lines: number, start: number }>} */
  const out = [];
  for (let i = 0; i < lines.length; i += 1) {
    const match = FUNCTION_DECL_RE.exec(lines[i]);
    if (match === null) continue;
    let depth = 0;
    let started = false;
    let j = i;
    for (; j < lines.length; j += 1) {
      for (const ch of lines[j]) {
        if (ch === "{") {
          depth += 1;
          started = true;
        } else if (ch === "}") {
          depth -= 1;
        }
      }
      if (started && depth <= 0) break;
    }
    const closed = j < lines.length;
    const fnName = match[1] ?? match[2];
    out.push({ name: fnName, lines: closed ? j - i + 1 : -1, start: i + 1 });
    if (closed) i = j;
  }
  return out;
}

/**
 * 抽出所有模块引用：静态 import / export-from / 动态 import() / require()。
 * 只做词法匹配，不建 AST——插件源码风格统一，够用且没有解析器依赖。
 * 会跳过以引号开头的行：那是字符串/模板里的示例代码，不是真的引用（本仓库的测试与文档里都有）。
 * @param {string} source
 * @returns {string[]}
 */
export function listSpecifiers(source) {
  /** @type {Set<string>} */
  const found = new Set();
  /** @param {string} spec */
  const add = (spec) => found.add(spec);
  for (const line of source.split("\n")) {
    const trimmed = line.trimStart();
    if (/^["'`]/u.test(trimmed)) continue;
    if (/^(?:import|export)\b/u.test(trimmed)) {
      const from = /\bfrom\s*["']([^"'\s]+)["']/u.exec(line);
      const sideEffect = /^import\s+["']([^"'\s]+)["']/u.exec(trimmed);
      if (from) add(from[1]);
      if (sideEffect) add(sideEffect[1]);
    }
    for (const match of line.matchAll(/\bimport\s*\(\s*["']([^"'\s]+)["']/gu)) add(match[1]);
    for (const match of line.matchAll(/\brequire\s*\(\s*["']([^"'\s]+)["']/gu)) add(match[1]);
  }
  return [...found];
}

/**
 * @param {string} specifier
 * @returns {boolean}
 */
function isRelative(specifier) {
  return specifier.startsWith("./") || specifier.startsWith("../");
}

/**
 * 从 `packages/<pkg>/lib/x.js` 里的相对引用推出目标仓库相对路径。
 * @param {string} fromRel
 * @param {string} specifier
 * @returns {string}
 */
export function resolveTarget(fromRel, specifier) {
  return posix.normalize(posix.join(posix.dirname(fromRel), specifier));
}

/**
 * 抽出 `<!-- canonical:start id -->` 后的第一个围栏代码块。
 * @param {string} text
 * @param {string} id
 * @returns {string | null}
 */
export function canonicalFromDoc(text, id) {
  const startMarker = `<!-- canonical:start ${id} -->`;
  const start = text.indexOf(startMarker);
  if (start < 0) return null;
  const fenceStart = text.indexOf("```", start);
  if (fenceStart < 0) return null;
  const bodyStart = text.indexOf("\n", fenceStart);
  const fenceEnd = text.indexOf("```", bodyStart);
  if (bodyStart < 0 || fenceEnd < 0) return null;
  return text.slice(bodyStart + 1, fenceEnd);
}

/**
 * 抽出包内文件里 `// >>> canonical:start id` 与 `// <<< canonical:end id` 之间的内容。
 * @param {string} text
 * @param {string} id
 * @returns {string | null}
 */
export function canonicalFromFile(text, id) {
  const startMarker = `// >>> canonical:start ${id}`;
  const endMarker = `// <<< canonical:end ${id}`;
  const start = text.indexOf(startMarker);
  const end = text.indexOf(endMarker);
  if (start < 0 || end < 0 || end < start) return null;
  const bodyStart = text.indexOf("\n", start);
  if (bodyStart < 0) return null;
  return text.slice(bodyStart + 1, end);
}

/**
 * 按登记值剥掉 client 半规范块的嵌套缩进（Markdown 代码块会被格式化到 0 缩进）
 * @param {string} text
 * @param {number} spaces
 * @returns {string | null} 任一行缺缩进时返回 null（让调用方明确报错）
 */
export function stripNesting(text, spaces) {
  if (spaces <= 0) return text;
  const prefix = " ".repeat(spaces);
  const lines = text.split("\n");
  for (const line of lines) {
    if (line !== "" && !line.startsWith(prefix)) return null;
  }
  return lines.map((line) => (line === "" ? line : line.slice(spaces))).join("\n");
}

/**
 * 比对用的规范化：去掉每行行尾空白与首尾空行。保留缩进与空行——缩进也是内容。
 * @param {string} text
 * @returns {string}
 */
export function normalizeBlock(text) {
  const lines = text.split("\n").map((line) => line.trimEnd());
  while (lines.length > 0 && lines[0] === "") lines.shift();
  while (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();
  return lines.join("\n");
}

/**
 * 去掉注释后的代码（用于「字面量是否出现在**代码**里」这类判定）。
 * 只做粗粒度剥离：字符串里出现 `//` 会截断本行，但本文件只用它查 DSH_HOME 这类标识符，
 * 截断导致的漏报比误报安全（漏报由人工评审兜底）。
 * @param {string} source
 * @returns {string}
 */
export function stripComments(source) {
  return source.replace(/\/\*[\s\S]*?\*\//gu, "").replace(/(^|[^:])\/\/[^\n]*/gu, "$1");
}

/**
 * @param {string} root
 * @param {string} rel
 * @returns {string}
 */
function readText(root, rel) {
  return readFileSync(join(root, rel), "utf8");
}

/**
 * 纯函数版检查：给定根目录与基线，返回问题列表。单测用 mkdtemp 造 fixture 直接调它。
 * @param {{ root: string, baseline?: typeof DEFAULT_BASELINE }} options
 * @returns {Issue[]}
 */
export function findArchitectureIssues({ root, baseline = DEFAULT_BASELINE }) {
  /** @type {Issue[]} */
  const issues = [];
  /** @param {"error" | "warn"} level @param {string} rule @param {string} message */
  const report = (level, rule, message) => issues.push({ level, rule, message });

  const plugins = listPluginDirs(root);
  const checked = listCheckedFiles(root);
  /** @type {Map<string, string>} */
  const sources = new Map(checked.map((rel) => [rel, readText(root, rel)]));

  // ---- ARCH001 包隔离：包之间不许互相 import（各包独立发布，跨包依赖会破坏单包装载） ----
  // ---- ARCH002 依赖声明：只允许 node: 内置模块、宿主 seam、显式白名单 ----
  for (const [rel, source] of sources) {
    const plugin = rel.split("/")[1] ?? "";
    const inPackage = rel.startsWith("packages/");
    for (const specifier of listSpecifiers(source)) {
      if (isRelative(specifier)) {
        const target = resolveTarget(rel, specifier);
        if (!target.startsWith("packages/")) continue;
        const targetPlugin = target.split("/")[1] ?? "";
        if (inPackage && targetPlugin !== plugin) {
          report("error", "ARCH001", `${rel} 跨包引用 ${specifier}（${plugin} → ${targetPlugin}）`);
        }
        if (!inPackage) {
          // 冒烟脚本可以 import 纯领域模块来断言（比在脚本里重写一遍逻辑好），
          // 但入口/接线层是宿主契约，脚本绕过去就测不出真实链路。
          const banned = ["index.js", "service.js", "client.js"];
          if (banned.includes(posix.basename(target))) {
            report(
              "error",
              "ARCH001",
              `${rel} 引用了插件的 ${posix.basename(target)}：脚本只许用纯领域模块`,
            );
          }
        }
        continue;
      }
      if (specifier.startsWith("node:") || specifier.startsWith("/")) continue;
      if (specifier.startsWith(SEAM_PREFIX) || RUNTIME_ALLOWED.has(specifier)) continue;
      report(
        "error",
        "ARCH002",
        `${rel} 引用了 ${specifier}：插件运行时零第三方依赖，只能用 node: / 宿主 seam / react`,
      );
    }
  }

  // ---- ARCH014 脚本只经由 scripts/lib/ 共享：CLI 入口之间不许互相 import ----
  // 两个 CLI 互相 import 会把加载顺序、退出码、运行环境要求焊在一起；共享代码放 lib/。
  // 允许的依赖方向：CLI → lib、lib → lib。反向（lib → CLI）同样禁止。测试文件豁免
  // （端到端断言会驱动 CLI）。
  for (const [rel, source] of sources) {
    if (!rel.startsWith("scripts/") || rel.startsWith("scripts/test/")) continue;
    const fromLib = rel.startsWith("scripts/lib/");
    for (const specifier of listSpecifiers(source)) {
      if (!isRelative(specifier)) continue;
      const target = resolveTarget(rel, specifier);
      if (!target.startsWith("scripts/")) continue;
      const toLib = target.startsWith("scripts/lib/");
      if (toLib) continue; // 任何方向引用 lib 都合法
      if (!fromLib && !target.endsWith(".mjs")) continue; // 非共享资源不在此规则内
      report(
        "error",
        "ARCH014",
        `${rel} import 了 ${target}：脚本之间只许经由 scripts/lib/ 共享（CLI 入口之间、lib 反向依赖 CLI 都不行）`,
      );
    }
  }

  // ---- ARCH017 Remote 声明必须有对应方法 ----
  // 宿主的网关只 claim「声明过 Remote 且方法在原型上」的端点（runtime §6.10）。声明了却没有方法体时，
  // **整批 /api/<plugin>/* 会 404**，而且本地单测全绿（它们直接调实例方法）。这条规则把
  // 「声明与实现漂移」变成构建期错误。
  for (const plugin of plugins) {
    const servicePath = `packages/${plugin}/lib/service.js`;
    if (!existsSync(join(root, servicePath))) continue;
    const source = sources.get(servicePath) ?? readText(root, servicePath);
    const declared = [
      ...source.matchAll(/declareRemote\(\s*([A-Za-z0-9_$]+)\s*,\s*"([^"]+)"\s*\)/gu),
    ];
    if (declared.length === 0) continue;
    // 收集每个类的类体（花括号配平，从 `class X` 到匹配的 `}`）
    /** @type {Map<string, string>} */
    const classBodies = new Map();
    for (const match of source.matchAll(/class\s+([A-Za-z0-9_$]+)[^{]*\{/gu)) {
      const name = match[1];
      let depth = 0;
      const start = match.index + match[0].length - 1;
      for (let i = start; i < source.length; i += 1) {
        if (source[i] === "{") depth += 1;
        else if (source[i] === "}") {
          depth -= 1;
          if (depth === 0) {
            classBodies.set(name, source.slice(start, i + 1));
            break;
          }
        }
      }
    }
    for (const [, className, method] of declared) {
      const body = classBodies.get(className);
      if (body === undefined) {
        report("error", "ARCH017", `${servicePath}: declareRemote 用了未知类 ${className}`);
        continue;
      }
      const re = new RegExp(`(?:^|\\n)\\s+(?:async\\s+)?${method}\\s*\\(`, "u");
      if (!re.test(body)) {
        report(
          "error",
          "ARCH017",
          `${servicePath}: declareRemote(${className}, "${method}") 没有对应方法——宿主网关不会 claim 这个端点，运行期整批 404`,
        );
      }
    }
  }

  // ---- ARCH016 架构地图必须提到每个领域模块 ----
  // `docs/architecture/README.md` §2.1 是「新增功能该放哪」的速查表：里面的模块清单必须覆盖
  // 每个包 lib/ 下的领域模块（名字出现即可）。**它的价值在新鲜度**——模块新增/改名后文档不更新，
  // 并行 agent 就会按过期的地图找位置。基础设施（client/index/规范副本）不在此列。
  {
    const readmePath = "docs/architecture/README.md";
    const readme = existsSync(join(root, readmePath)) ? readText(root, readmePath) : null;
    if (readme !== null) {
      // 只排除**跨包规范副本**与入口/client：`errors.js` / `reasons.js` / `workspace-path.js`
      // 这类文件在不同包里可能是真领域模块（next-step 的 reasons 是词表、session-delete 的 errors
      // 是错误原语），按文件名一刀切会漏掉该列的东西。
      const infraModules = new Set(["client.js", "index.js", "fs-atomic.js", "paths.js"]);
      for (const plugin of plugins) {
        const libDir = join(root, "packages", plugin, "lib");
        if (!existsSync(libDir)) continue;
        // 递归：`lib/core/*.js` 这类子目录模块也是领域模块（casefile 有 10 个），
        // 只扫顶层会让它们整批绕过架构地图新鲜度检查（2026-11-29 第 80 轮发现）。
        const entries = readdirSync(libDir, { recursive: true, withFileTypes: true });
        for (const entry of entries) {
          if (!entry.isFile() || !entry.name.endsWith(".js")) continue;
          if (infraModules.has(entry.name)) continue;
          const rel =
            entry.parentPath === libDir
              ? entry.name
              : `${entry.parentPath.slice(libDir.length + 1)}/${entry.name}`;
          if (readme.includes(`\`${rel}\``) || readme.includes(`\`${entry.name}\``)) continue;
          report(
            "error",
            "ARCH016",
            `packages/${plugin}/lib/${rel} 没有出现在 ${readmePath} 的模块清单里（新增/改名后要同步架构地图）`,
          );
        }
      }
    }
  }

  // ---- ARCH015 堆叠 JSDoc：一段多行注释结束紧接另一段注释开始 ----
  // 两个来源：① 「叙事 + 签名/类型」两段本该合并；② 方法被搬走后留下的孤儿文档
  // （文档描述的东西已经不在原处）。两者都让读者对注释失去信任，所以禁止。
  // 注意规则只覆盖「前一段是多行块（以 `*/` 收尾）」的形态；单行 `/** … */` 注释后面
  // 紧跟 `/** @type … */` 是既有写法（TypeScript 需要独立的类型注解），不在本条范围内。
  // 例外：独立的 `@typedef` 声明块可以相邻（类型别名本身是声明）。
  for (const [rel, source] of sources) {
    if (!rel.startsWith("packages/") && !rel.startsWith("scripts/")) continue;
    const lines = source.split("\n");
    for (let index = 0; index + 1 < lines.length; index += 1) {
      if (lines[index].trim() !== "*/") continue;
      const next = lines[index + 1].trim();
      if (!next.startsWith("/**")) continue;
      if (/^\/\*\*\s*@typedef\b/u.test(next)) continue;
      const firstLine = lines[index + 2]?.trim() ?? "";
      if (firstLine.startsWith("* @typedef")) continue;
      report(
        "error",
        "ARCH015",
        `${rel}:${index + 2} 堆叠 JSDoc：上一段注释没有对应声明（或应与下一段合并）`,
      );
    }
  }

  for (const plugin of plugins) {
    const base = posix.join("packages", plugin);
    const libFiles = listSourceFiles(root, posix.join(base, "lib"));
    const clientRel = posix.join(base, "lib", "client.js");

    // ---- ARCH003 半分割：host 半不许碰 client 专属宿主包 / react ----
    for (const rel of libFiles) {
      if (rel === clientRel) continue;
      const source = sources.get(rel) ?? "";
      if (source.includes(CLIENT_ONLY_PREFIX)) {
        report(
          "error",
          "ARCH003",
          `${rel} 是 host 半，却引用了 client 专属宿主包 ${CLIENT_ONLY_PREFIX}*`,
        );
      }
      if (/\brequire\s*\(\s*["']react["']\s*\)/u.test(source)) {
        report("error", "ARCH003", `${rel} 是 host 半，不许 require("react")`);
      }
    }

    // ---- ARCH004 入口是叶子：谁都不许 import 包的入口文件 ----
    for (const [rel, source] of sources) {
      if (!rel.startsWith(`${base}/`)) continue;
      for (const specifier of listSpecifiers(source)) {
        if (!isRelative(specifier)) continue;
        const target = resolveTarget(rel, specifier);
        if (posix.dirname(target) !== posix.join(base, "lib")) continue;
        const basename = posix.basename(target);
        if (basename === "index.js" && target !== rel) {
          report(
            "error",
            "ARCH004",
            `${rel} 引用了入口 ${target}（入口只导出，不许被内部模块反向依赖）`,
          );
        }
        if (basename === "client.js") {
          report(
            "error",
            "ARCH004",
            `${rel} 引用了 client 半 ${target}（两半之间只能走 Remote 线缆）`,
          );
        }
      }
    }

    // ---- ARCH005 接线层唯一：service.js 只由入口 import，domain 模块不许反向依赖 ----
    const serviceRel = posix.join(base, "lib", "service.js");
    const entryRel = posix.join(base, "lib", "index.js");
    if (sources.has(serviceRel)) {
      for (const [rel, source] of sources) {
        if (rel === serviceRel || rel === entryRel) continue;
        if (
          !listSpecifiers(source).some((s) => isRelative(s) && resolveTarget(rel, s) === serviceRel)
        )
          continue;
        report("error", "ARCH005", `${rel} 引用了 ${serviceRel}（只有 ${entryRel} 允许）`);
      }
    }

    // ---- ARCH012 Remote 端点必须真的有人调：client 半或冒烟脚本里出现不到的名字 = 死线缆面 ----
    if (sources.has(serviceRel)) {
      const serviceSource = sources.get(serviceRel) ?? "";
      // client 半可以拆成 chunk（ADR 0030）：Remote 调用可能住在 `lib/client.<name>.js` 里，
      // 所以「有人调」的判定要把同目录 chunk 一起算上，否则搬走调用点就会误报死端点。
      const clientChunkDir = clientRel.replace(/client\.js$/u, "");
      const clientChunkSource = [...sources.keys()]
        .filter((rel) =>
          new RegExp(`^${clientChunkDir}client\\.[A-Za-z0-9._-]+\\.js$`, "u").test(rel),
        )
        .map((rel) => sources.get(rel) ?? "")
        .join("\n");
      const clientSource = `${sources.get(clientRel) ?? ""}\n${clientChunkSource}`;
      const smokeSources = [`scripts/smoke-${plugin}.mjs`, `scripts/smoke-${plugin}-desktop.mjs`]
        .map((rel) => sources.get(rel) ?? "")
        .join("\n");
      const declared = [...serviceSource.matchAll(/declareRemote\(\w+,\s*"([\w$]+)"\)/gu)].map(
        (match) => match[1],
      );
      const reachable = `${clientSource}\n${smokeSources}`;
      const unused = declared.filter((name) => !reachable.includes(name));
      const baselined = baseline.legacy?.unusedRemotes?.[plugin] ?? [];
      for (const name of unused) {
        if (baselined.includes(name)) continue;
        report(
          "error",
          "ARCH012",
          `${serviceRel} 声明的 Remote「${name}」在 client 半与冒烟脚本里都没有引用（死端点）`,
        );
      }
      for (const name of baselined) {
        if (!unused.includes(name)) {
          report("warn", "ARCH012", `${plugin} 的 Remote「${name}」已有人调用，把基线里这条删掉`);
        }
      }
    }

    // ---- ARCH011 client 半是浏览器 classic script：不许用 node 内置 / process ----
    if (sources.has(clientRel)) {
      const source = sources.get(clientRel) ?? "";
      if (
        /\brequire\s*\(\s*["']node:/u.test(source) ||
        /\bprocess\.(?:env|argv|cwd)\b/u.test(source)
      ) {
        report(
          "error",
          "ARCH011",
          `${clientRel} 是浏览器 classic script，不许用 node 内置模块或 process`,
        );
      }
    }

    // ---- ARCH007 标准模块必须存在：数据根解析与原子写各只有一个位置 ----
    for (const [name, symbol, why] of [
      ["paths.js", "resolveDataRoot", "数据根解析的唯一位置"],
      ["fs-atomic.js", "writeFileAtomic", "原子写的唯一位置"],
    ]) {
      const rel = posix.join(base, "lib", name);
      const source = sources.get(rel);
      if (source === undefined) {
        report("error", "ARCH007", `${base} 缺少 lib/${name}（${why}）`);
      } else if (!new RegExp(`export (?:async )?function ${symbol}\\s*\\(`, "u").test(source)) {
        report("error", "ARCH007", `${rel} 没有导出 ${symbol}`);
      }
    }
  }

  // ---- ARCH008 规范副本锁：跨包概念的实现必须与 docs/architecture 里的代码块逐字节一致 ----
  const conceptsRel = CONCEPTS_DOC_REL;
  if (existsSync(join(root, conceptsRel))) {
    const doc = readText(root, conceptsRel);
    /** canonical id → 必须包含它的文件（按包名推导） */
    const canonicalTargets = /** @type {Record<string, string[]>} */ ({
      "data-root": plugins.map((plugin) => posix.join("packages", plugin, "lib", "paths.js")),
      "atomic-write": plugins.map((plugin) =>
        posix.join("packages", plugin, "lib", "fs-atomic.js"),
      ),
      "client-chunk-loader": plugins
        .map((plugin) => posix.join("packages", plugin, "lib", "client.js"))
        .filter((rel) => sources.has(rel)),
      "client-chunk-ready": [
        "packages/advisor/lib/client.js",
        "packages/projects/lib/client.js",
        "packages/session-rewind/lib/client.js",
      ].filter((rel) => sources.has(rel)),
    });
    /**
     * client 半的规范块写在 factory 里（4 空格缩进），Markdown 代码块格式化后是 0 缩进。
     * 比对前按这里的登记值剥掉嵌套缩进；副本乱重缩进会被 stripNesting 判为 null 并报错。
     */
    const canonicalNesting = /** @type {Record<string, number>} */ ({
      "client-chunk-loader": 4,
      "client-chunk-ready": 4,
    });
    /**
     * 需要「发现式」检查的概念：不是每个包都有副本，硬编码文件清单会让 fixture 里的
     * 最小仓库误报。做法是**扫描所有包内文件**里带同名标记的副本并逐个比对文档
     * （副本被删不会报错，但留在仓库里的副本一旦漂移立刻红——这是能接受的口径）。
     *
     * 清单**从文档推导**：文档里写了 `canonical:start <id>` 且不在上面的显式映射里，
     * 就走发现式检查。这样新增概念只要「文档有块 + 文件有标记」就自动受锁，
     * 不必再改检查器（第 67 轮手工登记过一次，第 79 轮又忘了登记两个，教训足够）。
     */
    const discoveredConcepts = [...doc.matchAll(/<!-- canonical:start ([a-z0-9-]+) -->/gu)]
      .map((match) => String(match[1]))
      .filter((id) => !(id in canonicalTargets));
    for (const [id, files] of Object.entries(canonicalTargets)) {
      if (files.length === 0) continue; // 最小 fixture 仓库没有 client 半，该概念不存在
      const expected = canonicalFromDoc(doc, id);
      if (expected === null) {
        report("error", "ARCH008", `${conceptsRel} 里找不到 canonical:${id} 代码块`);
        continue;
      }
      for (const rel of files) {
        const actual = sources.get(rel);
        if (actual === undefined) {
          report("error", "ARCH008", `${rel} 不存在（canonical:${id} 的副本必须存在于每个包）`);
          continue;
        }
        const block = canonicalFromFile(actual, id);
        if (block === null) {
          report(
            "error",
            "ARCH008",
            `${rel} 缺少 canonical:${id} 标记块（从 ${conceptsRel} 原样复制，标记也要带上）`,
          );
          continue;
        }
        const nesting = canonicalNesting[id] ?? 0;
        const unnested = stripNesting(block, nesting);
        if (unnested === null) {
          report(
            "error",
            "ARCH008",
            `${rel} 的 canonical:${id} 副本缩进不符合登记（应为 ${nesting} 空格嵌套）`,
          );
          continue;
        }
        if (normalizeBlock(unnested) !== normalizeBlock(expected)) {
          report(
            "error",
            "ARCH008",
            `${rel} 的 canonical:${id} 副本与 ${conceptsRel} 不一致（先改文档，再同步所有副本）`,
          );
        }
      }
    }
    for (const id of discoveredConcepts) {
      const expected = canonicalFromDoc(doc, id);
      // 文档里没这个概念就跳过：fixture 用的最小仓库只写了 data-root / atomic-write。
      if (expected === null) continue;
      const startMarker = `// >>> canonical:start ${id}`;
      for (const [rel, text] of sources) {
        if (!rel.startsWith("packages/") || !rel.endsWith(".js")) continue;
        if (!text.includes(startMarker)) continue;
        const block = canonicalFromFile(text, id);
        if (block === null) {
          report("error", "ARCH008", `${rel} 的 canonical:${id} 标记不完整`);
          continue;
        }
        if (normalizeBlock(block) !== normalizeBlock(expected)) {
          report(
            "error",
            "ARCH008",
            `${rel} 的 canonical:${id} 副本与 ${conceptsRel} 不一致（先改文档，再同步所有副本）`,
          );
        }
      }
    }
  }

  // ---- ARCH009 数据根单一位置（棘轮）：paths.js 之外不许再出现 DSH_HOME ----
  const legacySites = baseline.legacy?.dataRootSites ?? {};
  /** @type {Map<string, number>} */
  const actualSites = new Map();
  for (const rel of checked) {
    // 只查生产代码：测试文件本来就要注入 DSH_HOME 验证解析语义。
    if (!rel.startsWith("packages/") || !rel.includes("/lib/")) continue;
    if (posix.basename(rel) === "paths.js") continue;
    const hits = stripComments(sources.get(rel) ?? "").match(/DSH_HOME/gu)?.length ?? 0;
    if (hits > 0) actualSites.set(rel, hits);
  }
  for (const [rel, hits] of actualSites) {
    const allowed = legacySites[rel];
    if (allowed === undefined) {
      report(
        "error",
        "ARCH009",
        `${rel} 自己解析数据根（DSH_HOME 出现 ${hits} 次）：请改用到 lib/paths.js`,
      );
    } else if (hits > allowed) {
      report("error", "ARCH009", `${rel} 的 DSH_HOME 出现次数从基线 ${allowed} 涨到 ${hits}`);
    } else if (hits < allowed) {
      report("warn", "ARCH009", `${rel} 已降到 ${hits} 次，可以更新基线（只减不增）`);
    }
  }
  for (const rel of Object.keys(legacySites)) {
    if (!actualSites.has(rel)) report("warn", "ARCH009", `基线里的 ${rel} 已无 DSH_HOME，删掉这条`);
  }

  // ---- ARCH010 临时文件命名的知识只属于 lib/fs-atomic.js（其余文件不许出现 .tmp 字面量） ----
  for (const [rel, source] of sources) {
    if (!rel.startsWith("packages/") || !rel.includes("/lib/")) continue;
    if (posix.basename(rel) === "fs-atomic.js") continue;
    if (stripComments(source).includes(".tmp")) {
      report(
        "error",
        "ARCH010",
        `${rel} 自己拼临时文件名：原子写走 lib/fs-atomic.js（识别残留用 isTempSibling）`,
      );
    }
  }

  // ---- ARCH006 文件体积棘轮：超限文件只能变小，新文件不许超限 ----
  //
  // 例外通道（2026-11-30 加）：**新增功能**确实会让超限文件变长。这时不能默默改基线——
  // 必须在 `oversizeAdjustments` 里登记「加了多少行、为什么、依据在哪」，机器按**有效上限**
  // （基线 + 已登记增量）判定。没有登记的增量会立刻红；登记项本身由
  // `scripts/test/baseline-adjustments.test.js` 强制写清 reason/adr/date。
  const ceiling = baseline.fileLineCeiling ?? 2000;
  const oversize = baseline.oversize ?? {};
  /** @type {Record<string, number>} 每个文件的已登记增量之和 */
  const adjustments = Object.fromEntries(
    Object.entries(baseline.oversizeAdjustments ?? {}).map(([rel, rows]) => [
      rel,
      Array.isArray(rows) ? rows.reduce((sum, row) => sum + Number(row?.delta ?? 0), 0) : 0,
    ]),
  );
  for (const [rel, source] of sources) {
    const lines = countLines(source);
    const baselineLines = oversize[rel];
    const effectiveCeiling =
      baselineLines === undefined ? undefined : baselineLines + (adjustments[rel] ?? 0);
    if (lines > ceiling) {
      if (baselineLines === undefined) {
        report(
          "error",
          "ARCH006",
          `${rel} 有 ${lines} 行，超过新文件上限 ${ceiling}：拆开，或先在基线登记并说明理由`,
        );
      } else if (lines > /** @type {number} */ (effectiveCeiling)) {
        report(
          "error",
          "ARCH006",
          `${rel} 从基线 ${baselineLines} 行（已登记增量 ${adjustments[rel] ?? 0}）涨到 ${lines} 行` +
            "（超限文件只许变小；新增功能请先登记 oversizeAdjustments）",
        );
      }
    } else if (baselineLines !== undefined) {
      report("warn", "ARCH006", `${rel} 已降到 ${lines} 行（上限内），把基线里这条删掉`);
    }
  }
  for (const rel of Object.keys(oversize)) {
    if (!sources.has(rel)) report("warn", "ARCH006", `基线里的 ${rel} 已不存在，删掉这条`);
  }

  // ---- ARCH018 函数体积棘轮：超长函数只能变小，新函数不许超过上限 ----
  //
  // 与 ARCH006 同一套「基线 + 登记增量」语义，粒度落到函数（文件内拆分是 ADR 0026 允许的
  // 唯一方向，函数级同理：把一个 600 行函数拆成三个 200 行函数不会让文件变大）。
  // 判定范围：`function` 声明（含嵌套）与**块体箭头函数**（`const X = (…) => {`）；类方法仍不在
  // 规则内（需要类作用域信息）。模板渲染函数（巨大 template literal）按普通函数计。
  const fnCeiling = baseline.functionLineCeiling ?? 250;
  const fnSizes = baseline.functionSizes ?? {};
  const fnAdjustments = Object.fromEntries(
    Object.entries(baseline.functionSizeAdjustments ?? {}).map(([key, rows]) => [
      key,
      Array.isArray(rows) ? rows.reduce((sum, row) => sum + Number(row?.delta ?? 0), 0) : 0,
    ]),
  );
  /** @type {Set<string>} */
  const seenFunctions = new Set();
  for (const [rel, source] of sources) {
    const seenInFile = new Map();
    for (const fn of listFunctions(source)) {
      if (fn.lines < 0) continue; // 花括号无法配对：按未知处理，不参与棘轮
      const occurrence = (seenInFile.get(fn.name) ?? 0) + 1;
      seenInFile.set(fn.name, occurrence);
      const key = `${rel}::${fn.name}${occurrence > 1 ? `#${occurrence}` : ""}`;
      seenFunctions.add(key);
      const baselineLines = fnSizes[key];
      const effectiveCeiling =
        baselineLines === undefined ? undefined : baselineLines + (fnAdjustments[key] ?? 0);
      if (fn.lines > fnCeiling) {
        if (baselineLines === undefined) {
          report(
            "error",
            "ARCH018",
            `${key} 有 ${fn.lines} 行，超过函数上限 ${fnCeiling}：拆开，或先在基线 functionSizes 登记并说明理由`,
          );
        } else if (fn.lines > /** @type {number} */ (effectiveCeiling)) {
          report(
            "error",
            "ARCH018",
            `${key} 从基线 ${baselineLines} 行（已登记增量 ${fnAdjustments[key] ?? 0}）涨到 ${fn.lines} 行` +
              "（超限函数只许变小；新增功能请先在 functionSizeAdjustments 登记）",
          );
        }
      } else if (baselineLines !== undefined) {
        report("warn", "ARCH018", `${key} 已降到 ${fn.lines} 行（上限内），把基线里这条删掉`);
      }
    }
  }
  for (const key of Object.keys(fnSizes)) {
    if (!seenFunctions.has(key))
      report("warn", "ARCH018", `基线里的函数 ${key} 已不存在，删掉这条`);
  }

  return issues;
}

/**
 * 读基线文件（缺文件时用默认值，便于在 fixture 里只测规则）。
 * @param {string} root
 * @returns {typeof DEFAULT_BASELINE}
 */
export function readBaseline(root) {
  const file = join(root, BASELINE_REL);
  if (!existsSync(file)) return DEFAULT_BASELINE;
  const parsed = JSON.parse(readFileSync(file, "utf8"));
  return {
    fileLineCeiling: parsed.fileLineCeiling ?? DEFAULT_BASELINE.fileLineCeiling,
    oversize: parsed.oversize ?? {},
    // 新增功能造成的增量必须显式登记（见 ARCH006/ARCH018 的注释与 baseline-adjustments 守卫）。
    oversizeAdjustments: parsed.oversizeAdjustments ?? {},
    functionLineCeiling: parsed.functionLineCeiling ?? DEFAULT_BASELINE.functionLineCeiling,
    functionSizes: parsed.functionSizes ?? {},
    functionSizeAdjustments: parsed.functionSizeAdjustments ?? {},
    legacy: {
      dataRootSites: parsed.legacy?.dataRootSites ?? {},
      unusedRemotes: parsed.legacy?.unusedRemotes ?? {},
    },
  };
}

/**
 * @param {Issue[]} issues
 * @returns {void}
 */
export function printIssues(issues) {
  for (const issue of issues) {
    const tag = issue.level === "error" ? "error" : "warn ";
    console.log(`  ${tag} ${issue.rule}  ${issue.message}`);
  }
}

if (isMain(import.meta.url)) {
  const issues = findArchitectureIssues({ root: REPO_ROOT, baseline: readBaseline(REPO_ROOT) });
  const errors = issues.filter((issue) => issue.level === "error");
  if (issues.length > 0) {
    console.log(`架构检查：${issues.length} 条（error ${errors.length}）`);
    printIssues(issues);
  }
  if (errors.length > 0) {
    console.log(
      `\n规则依据：docs/architecture/README.md；跨包规范副本：docs/architecture/cross-cutting.md`,
    );
    process.exit(1);
  }
  console.log(`架构检查通过：${listCheckedFiles(REPO_ROOT).length} 个源文件`);
}
