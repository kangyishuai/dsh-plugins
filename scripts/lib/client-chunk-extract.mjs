// @ts-check
// **client 半 chunk 提取器**（ADR 0030 的工具化）。
//
// 为什么需要它：手工搬 chunk 在本仓库做过 20 多次，每次的失败模式都一样 ——
//   ① 函数跨度算错（多行参数、注释里的 `{ ... }`、字符串里的括号）→ 生成的 chunk 语法错误；
//   ② 把 `apply()` 期的**副作用**（`ctx.effect` / `ctx.slots` / `ctx.on` / `decorate`）一起搬走
//      → 真机上功能静默失效（advisor Stage 6d 的事故）；
//   ③ 搬完不知道哪些名字要进 chunk deps、哪些要留在 client（tsc 报 `Cannot find name` 但分不清方向）。
//
// 本工具把这三件事做成**可重复、可自检**的步骤：
//   - `stripNonCode`：把注释/字符串/模板串抹掉后再数括号（①的根因）；
//   - `findFunctionSpan` / `listTopLevelFunctions`：按缩进识别函数，返回精确行区间；
//   - `classifySideEffects`：命中副作用关键词的函数打标，`plan` 里默认排除；
//   - `planExtraction`：给定名字清单/区间，产出可读计划（搬哪些、跳哪些、各多少行）；
//   - `buildChunkSource` / `renderClientFacade`：生成 chunk 与 client 侧「运行时解析的函数表」；
//   - `splitTscDiagnostics`：把 tsc 的报错按**文件**分开，区分「chunk 缺 deps」与「client 缺 facade」。
import { readFileSync } from "node:fs";

/** 副作用关键词：命中这些的函数**不能**搬进 chunk（ADR 0030 第 9 条铁律）。 */
export const SIDE_EFFECT_MARKERS = [
  "ctx.effect",
  "ctx.slots",
  "ctx.inject",
  "ctx.on(",
  "ctx.provide",
  "ctx.plugin",
  "decorate(",
  "addEventListener",
  "localStorage",
  "document.",
  "React.useEffect",
];

/**
 * 抹掉注释、字符串、模板串与正则字面量，只留代码骨架（用于括号计数）。
 * @param {string} source
 * @returns {string}
 */
export function stripNonCode(source) {
  const out = [];
  let i = 0;
  /** @type {"'" | '"' | "`" | null} */
  let quote = null;
  let inBlockComment = false;
  let inLineComment = false;
  let inRegex = false;
  let inCharClass = false;
  /** 上一个有意义的字符（判断 `/` 是除法还是正则起点）。 */
  let prevSignificant = "";
  while (i < source.length) {
    const ch = source[i];
    const next = source[i + 1];
    if (ch === "\n") {
      // 保留换行：行号映射必须与原文一致（否则 findFunctionSpan 的行区间全错）。
      out.push("\n");
      inLineComment = false;
      i += 1;
      continue;
    }
    if (inLineComment) {
      i += 1;
      continue;
    }
    if (inBlockComment) {
      if (ch === "*" && next === "/") {
        inBlockComment = false;
        i += 2;
        continue;
      }
      i += 1;
      continue;
    }
    if (inRegex) {
      if (ch === "\\") {
        i += 2;
        continue;
      }
      if (inCharClass) {
        if (ch === "]") inCharClass = false;
        i += 1;
        continue;
      }
      if (ch === "[") {
        inCharClass = true;
        i += 1;
        continue;
      }
      if (ch === "/") {
        inRegex = false;
        prevSignificant = "/";
        i += 1;
        continue;
      }
      if (ch === "\n") {
        inRegex = false;
        continue;
      }
      i += 1;
      continue;
    }
    if (quote !== null) {
      if (ch === "\\") {
        i += 2;
        continue;
      }
      if (ch === quote) quote = null;
      i += 1;
      continue;
    }
    if (ch === "/" && next === "/") {
      inLineComment = true;
      i += 2;
      continue;
    }
    if (ch === "/" && next === "*") {
      inBlockComment = true;
      i += 2;
      continue;
    }
    if (ch === "'" || ch === '"' || ch === "`") {
      quote = ch;
      i += 1;
      continue;
    }
    if (ch === "/" && /[(,=:[{!&|?+\-*%<>~^;]/u.test(prevSignificant)) {
      // 正则字面量起点（启发式：紧跟分隔符/运算符之后）。
      inRegex = true;
      inCharClass = false;
      i += 1;
      continue;
    }
    if (!/\s/u.test(ch)) prevSignificant = ch;
    out.push(ch);
    i += 1;
  }
  return out.join("");
}

/**
 * 列出某个缩进层级上的顶层函数（`function name(...)` 或 `async function name(...)`）。
 * @param {string} source
 * @param {number} indent 只认「恰好这么多个空格」开头的 function 行
 * @returns {{ name: string, startLine: number, endLine: number, sideEffects: string[] }[]} 行号从 1 开始、含首含尾
 */
export function listTopLevelFunctions(source, indent) {
  const lines = source.split("\n");
  const stripped = stripNonCode(source).split("\n");
  /** @type {{ name: string, startLine: number, endLine: number, sideEffects: string[] }[]} */
  const out = [];
  const prefix = " ".repeat(indent);
  const deeperPrefix = `${prefix} `;
  let i = 0;
  while (i < lines.length) {
    const raw = lines[i];
    if (!raw.startsWith(prefix) || raw.startsWith(deeperPrefix)) {
      i += 1;
      continue;
    }
    const match = /^\s+(?:async\s+)?function\s+([A-Za-z_$][\w$]*)\s*\(/u.exec(stripped[i]);
    if (!match) {
      i += 1;
      continue;
    }
    // 从这一行开始数括号，直到归零（注释/字符串已抹掉，不会被 `{ seq }` 之类骗到）。
    let depth = 0;
    let started = false;
    let j = i;
    while (j < stripped.length) {
      for (const ch of stripped[j]) {
        if (ch === "{") {
          depth += 1;
          started = true;
        } else if (ch === "}") {
          depth -= 1;
        }
      }
      if (started && depth <= 0) break;
      j += 1;
    }
    const body = lines.slice(i, j + 1).join("\n");
    const sideEffects = SIDE_EFFECT_MARKERS.filter((marker) => body.includes(marker));
    out.push({ name: match[1], startLine: i + 1, endLine: j + 1, sideEffects });
    i = j + 1;
  }
  return out;
}

/**
 * 计算将块搬走后 client 侧要替换成的「运行时解析函数表」。
 * 不用「模块加载时 destructure」的原因见 ADR 0030 第 9 条连带教训（stub 会被固化）。
 * @param {string[]} names
 * @param {string} ensureFn 例如 `ensureRewindFlow`
 * @param {number} indent 产出代码的缩进层级（空格数）
 * @returns {string}
 */
export function renderClientFacade(names, ensureFn, indent = 6) {
  const pad = " ".repeat(indent);
  const names_ = names.map((name) => `${pad}  ${name},`).join("\n");
  const list = names.map((name) => `${pad}    "${name}",`).join("\n");
  return [
    `${pad}const {`,
    names_,
    `${pad}} = deferredChunkTable(`,
    `${pad}  [`,
    list,
    `${pad}  ],`,
    `${pad}  ${ensureFn},`,
    `${pad});`,
  ].join("\n");
}

/**
 * 把 tsc 的 `Cannot find name` / `declared but never read` 按文件分类。
 *
 * 为什么要分：同样的报错，出现在 chunk 里是「缺 deps」，出现在 client 里是「缺 facade 项」，
 * 两边要往相反方向修。手工做过 6 次，每次都可能修反。
 * @param {string} output `tsc -p .` 的 stdout
 * @param {{ clientFile: string, chunkFile: string }} files
 * @returns {{ chunkMissing: string[], chunkUnused: string[], clientMissing: string[], clientUnused: string[] }}
 */
export function splitTscDiagnostics(output, files) {
  /** @type {{ chunkMissing: string[], chunkUnused: string[], clientMissing: string[], clientUnused: string[] }} */
  const result = { chunkMissing: [], chunkUnused: [], clientMissing: [], clientUnused: [] };
  for (const line of output.split("\n")) {
    if (!line.includes("error TS")) continue;
    const isChunk = line.includes(files.chunkFile);
    const isClient = line.includes(files.clientFile);
    const missing = /Cannot find name '([A-Za-z_$][\w$]*)'/u.exec(line);
    const unused = /'([A-Za-z_$][\w$]*)' is declared but its value is never read/u.exec(line);
    if (missing && (isChunk || isClient)) {
      (isChunk ? result.chunkMissing : result.clientMissing).push(missing[1]);
    } else if (unused && (isChunk || isClient)) {
      (isChunk ? result.chunkUnused : result.clientUnused).push(unused[1]);
    }
  }
  for (const key of Object.keys(result)) {
    // @ts-expect-error 上面四个键都是 string[]
    result[key] = [...new Set(result[key])].sort();
  }
  return result;
}

/**
 * 读取源码并给出一次提取计划（只读，不改任何文件）。
 * @param {{ source: string, indent: number, from?: string, to?: string, names?: string[] }} options
 * @returns {{ move: { name: string, lines: number }[], skip: { name: string, sideEffects: string[] }[], totalLines: number, error: string | null }}
 */
export function planExtraction({ source, indent, from, to, names }) {
  const all = listTopLevelFunctions(source, indent);
  const byName = new Map(all.map((entry) => [entry.name, entry]));
  /** @type {{ name: string, lines: number }[]} */
  const move = [];
  /** @type {{ name: string, sideEffects: string[] }[]} */
  const skip = [];
  let selected;
  if (Array.isArray(names) && names.length > 0) {
    selected = names.map((name) => {
      const entry = byName.get(name);
      if (!entry) throw new Error(`找不到函数：${name}`);
      return entry;
    });
  } else {
    if (!from || !to) return { move, skip, totalLines: 0, error: "要么给 names，要么给 from/to" };
    const startIdx = all.findIndex((entry) => entry.name === from);
    const endIdx = all.findIndex((entry) => entry.name === to);
    if (startIdx < 0 || endIdx < 0 || endIdx < startIdx) {
      return { move, skip, totalLines: 0, error: `区间无效：${from} → ${to}` };
    }
    selected = all.slice(startIdx, endIdx + 1);
  }
  for (const entry of selected) {
    const lines = entry.endLine - entry.startLine + 1;
    if (entry.sideEffects.length > 0)
      skip.push({ name: entry.name, sideEffects: entry.sideEffects });
    else move.push({ name: entry.name, lines });
  }
  const totalLines = move.reduce((sum, item) => sum + item.lines, 0);
  return { move, skip, totalLines, error: null };
}

/**
 * 生成 chunk 文件内容（自注册 classic script）。
 * @param {{ names: string[], bodies: string[], ownerId: string, fileName: string, factoryName: string, depsDecls?: string[], comment?: string }} options
 * @returns {string}
 */
export function buildChunkSource({
  names,
  bodies,
  ownerId,
  fileName,
  factoryName,
  depsDecls = [],
  comment = "",
}) {
  const returnList = names.map((name) => `          ${name},`).join("\n");
  const deps =
    depsDecls.length > 0 ? `${depsDecls.map((line) => `      ${line}`).join("\n")}\n` : "";
  return `// @ts-check
${comment ? `// ${comment.split("\n").join("\n// ")}\n` : ""}window.__ModuleLoader__.load({
  id: "${ownerId}/${fileName}",
  factory() {
    /**
     * @returns {(deps: Record<string, any>) => Record<string, Function>}
     */
    return function ${factoryName}() {
      /**
       * @param {Record<string, any>} deps 模块级常量/工具（由 client 注入）
       * @returns {Record<string, Function>}
       */
      function build(deps) {
${deps}${bodies.join("\n\n")}

        return {
${returnList}
        };
      }

      return build;
    };
  },
});
`;
}

/**
 * 按名字从源码里切出函数体（含前置 JSDoc 注释）。
 * @param {string} source
 * @param {number} indent
 * @param {string[]} names
 * @returns {string[]}
 */
export function takeFunctionBodies(source, indent, names) {
  const lines = source.split("\n");
  const entries = listTopLevelFunctions(source, indent);
  const byName = new Map(entries.map((entry) => [entry.name, entry]));
  return names.map((name) => {
    const entry = byName.get(name);
    if (!entry) throw new Error(`找不到函数：${name}`);
    let start = entry.startLine - 1;
    while (start - 1 >= 0 && /^\s*(\/\*\*|\*|\*\/|\/\/)/u.test(lines[start - 1])) {
      start -= 1;
    }
    return lines.slice(start, entry.endLine).join("\n");
  });
}

/**
 * 删掉指定函数（行号从 1 开始、含首含尾），返回新源码。
 * @param {string} source
 * @param {number} indent
 * @param {string[]} names
 * @returns {string}
 */
export function removeFunctions(source, indent, names) {
  const lines = source.split("\n");
  const entries = listTopLevelFunctions(source, indent);
  const byName = new Map(entries.map((entry) => [entry.name, entry]));
  const drops = names.map((name) => {
    const entry = byName.get(name);
    if (!entry) throw new Error(`找不到函数：${name}`);
    return [entry.startLine - 1, entry.endLine - 1];
  });
  for (const [start, end] of drops.sort((a, b) => b[0] - a[0])) {
    lines.splice(start, end - start + 1);
  }
  return lines.join("\n");
}

/** @param {string} path @returns {string} */
export function readSource(path) {
  return readFileSync(path, "utf8");
}
