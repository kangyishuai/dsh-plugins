// @ts-check
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";

import {
  canonicalFromDoc,
  canonicalFromFile,
  countLines,
  DEFAULT_BASELINE,
  findArchitectureIssues,
  listSpecifiers,
  normalizeBlock,
  readBaseline,
  stripComments,
} from "../check-architecture.mjs";
import { REPO_ROOT } from "../lib/repo.mjs";

/**
 * 造一个最小 fixture 仓库。
 * @param {Record<string, string>} files 仓库相对路径 → 内容
 * @returns {{ root: string, cleanup: () => void }}
 */
function fixture(files) {
  const root = mkdtempSync(join(tmpdir(), "dsh-arch-"));
  for (const [rel, content] of Object.entries(files)) {
    const full = join(root, rel);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, content);
  }
  return { root, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

/** 最小的规范化 paths.js（marker + 一个导出），只用于规则判定。 */
const CANONICAL_DOC = `# rules

<!-- canonical:start data-root -->

\`\`\`js
export function resolveDataRoot(config, env = process.env, home = homedir()) {
  return resolve(home, ".dsh");
}
\`\`\`

<!-- canonical:end data-root -->

<!-- canonical:start atomic-write -->

\`\`\`js
export async function writeFileAtomic(file) {
  return file;
}
\`\`\`

<!-- canonical:end atomic-write -->
`;

function pathsFile() {
  return `// @ts-check
import { homedir } from "node:os";
import { resolve } from "node:path";

// >>> canonical:start data-root
export function resolveDataRoot(config, env = process.env, home = homedir()) {
  return resolve(home, ".dsh");
}
// <<< canonical:end data-root
`;
}

/** 最小 fs-atomic.js（marker + 一个导出），用于规则判定。 */
const FS_ATOMIC_BLOCK = `export async function writeFileAtomic(file) {
  return file;
}`;

/** @param {string} [body] */
function fsAtomicFile(body = FS_ATOMIC_BLOCK) {
  return `// @ts-check

// >>> canonical:start atomic-write
${body}
// <<< canonical:end atomic-write
`;
}

/**
 * @param {{ root: string }} fx
 * @param {string} rule
 */
function rules(fx, rule) {
  return findArchitectureIssues({ root: fx.root }).filter((issue) => issue.rule === rule);
}

test("countLines 与 wc -l 同口径", () => {
  assert.equal(countLines(""), 0);
  assert.equal(countLines("a"), 1);
  assert.equal(countLines("a\n"), 1);
  assert.equal(countLines("a\nb\n"), 2);
});

test("listSpecifiers 抽静态 / 动态 / require，忽略字符串里的 from", () => {
  const source = [
    'import { a } from "./a.js";',
    'import "node:fs";',
    'const b = await import("./b.js");',
    'const c = require("react");',
    'const text = "x from \\"nope\\"";',
  ].join("\n");
  const found = listSpecifiers(source);
  assert.deepEqual(found.sort(), ["./a.js", "./b.js", "node:fs", "react"].sort());
});

test("stripComments 去掉行注释与块注释里的字面量", () => {
  assert.equal(
    stripComments('const x = 1; // DSH_HOME\nconst y = "http://a";').includes("DSH_HOME"),
    false,
  );
});

test("canonical 块：文档围栏与文件标记都能抽出，规范化忽略行尾空白", () => {
  assert.ok(canonicalFromDoc(CANONICAL_DOC, "data-root")?.includes("resolveDataRoot"));
  assert.ok(canonicalFromFile(pathsFile("x"), "data-root")?.includes("resolveDataRoot"));
  assert.equal(normalizeBlock("  a  \n\n b\n"), "  a\n\n b");
});

test("ARCH001 跨包相对引用报错，包内引用放行", () => {
  const fx = fixture({
    "packages/one/lib/paths.js": pathsFile(),
    "packages/one/lib/fs-atomic.js": fsAtomicFile(),
    "packages/one/lib/a.js":
      'import { x } from "./b.js";\nimport { y } from "../../two/lib/c.js";\n',
    "packages/one/lib/b.js": "export const x = 1;\n",
    "packages/two/lib/paths.js": pathsFile(),
    "packages/two/lib/fs-atomic.js": fsAtomicFile(),
    "packages/two/lib/c.js": "export const y = 1;\n",
  });
  try {
    const issues = rules(fx, "ARCH001");
    assert.equal(issues.length, 1);
    assert.match(issues[0].message, /one → two/u);
  } finally {
    fx.cleanup();
  }
});

test("ARCH002 只允许 node: / 宿主 seam / react", () => {
  const fx = fixture({
    "packages/one/lib/paths.js": pathsFile(),
    "packages/one/lib/fs-atomic.js": fsAtomicFile(),
    "packages/one/lib/a.js":
      'import lodash from "lodash";\nimport { x } from "@deepseek-ai/dsh-tools";\n',
  });
  try {
    const issues = rules(fx, "ARCH002");
    assert.equal(issues.length, 1);
    assert.match(issues[0].message, /lodash/u);
  } finally {
    fx.cleanup();
  }
});

test("ARCH003 host 半不许引用 client 专属宿主包", () => {
  const fx = fixture({
    "packages/one/lib/paths.js": pathsFile(),
    "packages/one/lib/fs-atomic.js": fsAtomicFile(),
    "packages/one/lib/service.js": 'import { m } from "@deepseek-ai/dsh-client-ui-primitives";\n',
    "packages/one/lib/client.js": 'require("@deepseek-ai/dsh-client-ui-primitives");\n',
  });
  try {
    const issues = rules(fx, "ARCH003");
    assert.equal(issues.length, 1);
    assert.match(issues[0].message, /service\.js/u);
  } finally {
    fx.cleanup();
  }
});

test("ARCH004 入口是叶子：内部模块不许 import index.js / client.js", () => {
  const fx = fixture({
    "packages/one/lib/paths.js": pathsFile(),
    "packages/one/lib/fs-atomic.js": fsAtomicFile(),
    "packages/one/lib/index.js": 'import "./service.js";\n',
    "packages/one/lib/service.js": 'import "./index.js";\nimport "./client.js";\n',
  });
  try {
    const issues = rules(fx, "ARCH004");
    assert.equal(issues.length, 2);
  } finally {
    fx.cleanup();
  }
});

test("ARCH005 只有 index.js 能 import service.js", () => {
  const fx = fixture({
    "packages/one/lib/paths.js": pathsFile(),
    "packages/one/lib/fs-atomic.js": fsAtomicFile(),
    "packages/one/lib/index.js": 'import "./service.js";\n',
    "packages/one/lib/service.js": "export const s = 1;\n",
    "packages/one/lib/domain.js": 'import { s } from "./service.js";\n',
  });
  try {
    const issues = rules(fx, "ARCH005");
    assert.equal(issues.length, 1);
    assert.match(issues[0].message, /domain\.js/u);
  } finally {
    fx.cleanup();
  }
});

test("ARCH006 新文件超限报错；基线里的文件涨了也报错", () => {
  const big = `${"// x\n".repeat(2001)}`;
  const fx = fixture({
    "packages/one/lib/paths.js": pathsFile(),
    "packages/one/lib/fs-atomic.js": fsAtomicFile(),
    "packages/one/lib/huge.js": big,
    "packages/one/lib/baselined.js": "// x\n".repeat(2001),
    "scripts/architecture-baseline.json": JSON.stringify({
      fileLineCeiling: 2000,
      oversize: { "packages/one/lib/baselined.js": 2000 },
      legacy: { dataRootSites: {} },
    }),
  });
  try {
    const issues = findArchitectureIssues({
      root: fx.root,
      baseline: readBaseline(fx.root),
    }).filter((issue) => issue.rule === "ARCH006");
    assert.equal(issues.length, 2);
  } finally {
    fx.cleanup();
  }
});

test("ARCH007 两个标准模块缺失或没导出规范符号都报错", () => {
  const fx = fixture({
    "packages/one/lib/index.js": "export const a = 1;\n",
    "packages/two/lib/paths.js": "export const nope = 1;\n",
    "packages/two/lib/fs-atomic.js": "export const nope = 1;\n",
  });
  try {
    const issues = rules(fx, "ARCH007");
    // one：两个模块都缺；two：两个模块都在但都没导出规范符号
    assert.equal(issues.length, 4);
    assert.ok(issues.some((issue) => issue.message.includes("paths.js")));
    assert.ok(issues.some((issue) => issue.message.includes("fs-atomic.js")));
  } finally {
    fx.cleanup();
  }
});

test("ARCH011 client 半不许用 node: 内置模块或 process.*", () => {
  const ok = fixture({
    "packages/demo/lib/index.js": "export const x = 1;\n",
    "packages/demo/lib/client.js": "window.__ModuleLoader__.load({});\n",
  });
  try {
    assert.deepEqual(rules(ok, "ARCH011"), []);
  } finally {
    ok.cleanup();
  }
  const bad = fixture({
    "packages/demo/lib/index.js": "export const x = 1;\n",
    "packages/demo/lib/client.js": 'const fs = require("node:fs");\n',
  });
  try {
    const issues = rules(bad, "ARCH011");
    assert.equal(issues.length, 1, JSON.stringify(issues));
    assert.match(issues[0].message, /classic script/u);
  } finally {
    bad.cleanup();
  }
});

test("ARCH008 副本与文档不一致时报错，一致时通过", () => {
  const fx = fixture({
    "docs/architecture/cross-cutting.md": CANONICAL_DOC,
    "packages/one/lib/paths.js": pathsFile(),
    "packages/one/lib/fs-atomic.js": fsAtomicFile(),
  });
  try {
    assert.equal(rules(fx, "ARCH008").length, 0);
    writeFileSync(
      join(fx.root, "packages/one/lib/paths.js"),
      pathsFile().replace("resolve(home", "resolve( home"),
    );
    assert.equal(rules(fx, "ARCH008").length, 1);
  } finally {
    fx.cleanup();
  }
});

test("ARCH009 paths.js 之外出现 DSH_HOME 报错（注释与测试不算）", () => {
  const fx = fixture({
    "packages/one/lib/paths.js": pathsFile(),
    "packages/one/lib/fs-atomic.js": fsAtomicFile(),
    "packages/one/lib/a.js": "// 注释里的 DSH_HOME 不算\nconst x = 1;\n",
    "packages/one/test/a.test.js": 'process.env.DSH_HOME = "/tmp";\n',
    "packages/one/lib/b.js": 'const root = process.env.DSH_HOME || "/x";\n',
  });
  try {
    const issues = rules(fx, "ARCH009");
    assert.equal(issues.length, 1);
    assert.match(issues[0].message, /b\.js/u);
  } finally {
    fx.cleanup();
  }
});

test("ARCH010 临时文件名只许出现在 fs-atomic.js（注释不算）", () => {
  const fx = fixture({
    "packages/one/lib/paths.js": pathsFile(),
    "packages/one/lib/fs-atomic.js": fsAtomicFile(),
    "packages/one/lib/a.js": 'const tmp = "a.tmp";\nconst doc = "// 注释里的 .tmp 不算";\n',
    "packages/one/lib/b.js": "// 注释里提到 .tmp 是允许的\nexport const b = 1;\n",
  });
  try {
    const issues = rules(fx, "ARCH010");
    assert.equal(issues.length, 1);
    assert.match(issues[0].message, /a\.js/u);
  } finally {
    fx.cleanup();
  }
});

test("ARCH017 声明了 Remote 却没有方法体要报错（运行期会整批 404）", () => {
  const bad = fixture({
    "packages/demo/lib/index.js": "export const x = 1;\n",
    "packages/demo/lib/service.js": [
      "export class DemoService {",
      "  async present() {",
      "    return 1;",
      "  }",
      "}",
      'declareRemote(DemoService, "present");',
      'declareRemote(DemoService, "missing");',
      "",
    ].join("\n"),
  });
  try {
    const issues = rules(bad, "ARCH017");
    assert.equal(issues.length, 1, JSON.stringify(issues));
    assert.match(issues[0].message, /missing/u);
  } finally {
    bad.cleanup();
  }
});

test("ARCH016 架构地图必须提到每个领域模块", () => {
  const fx = fixture({
    "packages/demo/lib/index.js": "export const x = 1;\n",
    "packages/demo/lib/service.js": "export const y = 2;\n",
    "packages/demo/lib/unsaid.js": "export const z = 3;\n",
    "docs/architecture/README.md": "# rules\n\n模块：`service.js`\n",
  });
  try {
    const issues = rules(fx, "ARCH016");
    assert.equal(issues.length, 1, JSON.stringify(issues));
    assert.match(issues[0].message, /unsaid\.js/u);
  } finally {
    fx.cleanup();
  }
});

test("ARCH015 堆叠 JSDoc 报错（相邻 @typedef 声明例外）", () => {
  const fx = fixture({
    "scripts/lib/docs.mjs": [
      "/**",
      " * 叙事：这段注释描述的东西已经不在它下面。",
      " */",
      "/** @param {string} value */",
      "export function take(value) {",
      "  return value;",
      "}",
      "",
      "/**",
      " * @typedef {object} A",
      " * @property {string} a",
      " */",
      "/**",
      " * @typedef {object} B",
      " * @property {string} b",
      " */",
      "export const docs = 1;",
      "",
    ].join("\n"),
  });
  try {
    const issues = rules(fx, "ARCH015");
    assert.equal(issues.length, 1, JSON.stringify(issues));
    assert.match(issues[0].message, /堆叠 JSDoc/u);
  } finally {
    fx.cleanup();
  }
});

test("ARCH014 脚本只经由 lib/ 共享（CLI→CLI 与 lib→CLI 都报错）", () => {
  const fx = fixture({
    "scripts/lib/shared.mjs": "export const x = 1;\n",
    "scripts/lib/uses-lib.mjs": 'import { x } from "./shared.mjs";\n',
    "scripts/a.mjs": 'import { x } from "./lib/shared.mjs";\n',
    "scripts/b.mjs": 'import "./a.mjs";\n',
    "scripts/lib/backwards.mjs": 'import "../a.mjs";\n',
  });
  try {
    const issues = rules(fx, "ARCH014");
    assert.equal(issues.length, 2, JSON.stringify(issues));
    assert.ok(issues.some((issue) => issue.message.includes("scripts/b.mjs")));
    assert.ok(issues.some((issue) => issue.message.includes("lib/backwards.mjs")));
  } finally {
    fx.cleanup();
  }
});

test("ARCH012 声明了但没人调的 Remote 端点报错（基线内的放行）", () => {
  const fx = fixture({
    "packages/one/lib/paths.js": pathsFile(),
    "packages/one/lib/fs-atomic.js": fsAtomicFile(),
    "packages/one/lib/index.js": 'import "./service.js";\n',
    "packages/one/lib/service.js": [
      'declareRemote(OneService, "usedByClient");',
      'declareRemote(OneService, "deadEndpoint");',
      'declareRemote(OneService, "baselinedDead");',
      "",
    ].join("\n"),
    "packages/one/lib/client.js": 'callRemote("usedByClient");\n',
  });
  try {
    const withBaseline = findArchitectureIssues({
      root: fx.root,
      baseline: {
        ...DEFAULT_BASELINE,
        legacy: { dataRootSites: {}, unusedRemotes: { one: ["baselinedDead"] } },
      },
    }).filter((issue) => issue.rule === "ARCH012");
    // deadEndpoint 没被基线放行 → error；baselinedDead 在基线里 → 不报
    assert.equal(withBaseline.length, 1);
    assert.match(withBaseline[0].message, /deadEndpoint/u);
    assert.equal(withBaseline[0].level, "error");
    // 基线放行的端点已经有人调用了 → warn 提醒清理基线
    const fx2 = fixture({
      "packages/one/lib/paths.js": pathsFile(),
      "packages/one/lib/fs-atomic.js": fsAtomicFile(),
      "packages/one/lib/index.js": 'import "./service.js";\n',
      "packages/one/lib/service.js": 'declareRemote(OneService, "nowUsed");\n',
      "packages/one/lib/client.js": 'callRemote("nowUsed");\n',
    });
    try {
      const stale = findArchitectureIssues({
        root: fx2.root,
        baseline: {
          ...DEFAULT_BASELINE,
          legacy: { dataRootSites: {}, unusedRemotes: { one: ["nowUsed"] } },
        },
      }).filter((issue) => issue.rule === "ARCH012");
      assert.equal(stale.length, 1);
      assert.equal(stale[0].level, "warn");
    } finally {
      fx2.cleanup();
    }
  } finally {
    fx.cleanup();
  }
});

test("真实仓库：架构检查必须零 error（防止规则被悄悄放宽）", () => {
  const issues = findArchitectureIssues({ root: REPO_ROOT, baseline: readBaseline(REPO_ROOT) });
  const errors = issues.filter((issue) => issue.level === "error");
  assert.deepEqual(errors, [], `架构检查有 ${errors.length} 条 error`);
});

test("ARCH018 覆盖块体箭头函数（const X = (…) => {）", () => {
  const bigArrow = `const BigArrow = (props) => {\n${"  const a = 1;\n".repeat(260)}};\n`;
  const fx = fixture({
    "packages/one/lib/paths.js": pathsFile(),
    "packages/one/lib/fs-atomic.js": fsAtomicFile(),
    "packages/one/lib/arrow.js": bigArrow,
  });
  try {
    const issues = findArchitectureIssues({
      root: fx.root,
      baseline: readBaseline(fx.root),
    }).filter((issue) => issue.rule === "ARCH018");
    assert.equal(issues.length, 1, JSON.stringify(issues));
    assert.match(issues[0].message, /BigArrow/u);
    assert.match(issues[0].message, /超过函数上限/u);
  } finally {
    fx.cleanup();
  }
});

test("ARCH018 函数超限报错；基线里的函数涨了也报错、降到上限内只警告", () => {
  /** 生成一个 bodyLines 行的函数声明。 */
  const bigFunction = (name, bodyLines) =>
    `function ${name}() {\n${"  const a = 1;\n".repeat(bodyLines)}}\n`;
  const fx = fixture({
    "packages/one/lib/paths.js": pathsFile(),
    "packages/one/lib/fs-atomic.js": fsAtomicFile(),
    "packages/one/lib/over.js": bigFunction("overCap", 260),
    "packages/one/lib/baselined.js": bigFunction("grew", 262),
    "packages/one/lib/shrunk.js": bigFunction("shrank", 100),
    "scripts/architecture-baseline.json": JSON.stringify({
      fileLineCeiling: 2000,
      functionLineCeiling: 250,
      functionSizes: {
        "packages/one/lib/baselined.js::grew": 260,
        "packages/one/lib/shrunk.js::shrank": 260,
      },
      legacy: { dataRootSites: {} },
    }),
  });
  try {
    const issues = findArchitectureIssues({
      root: fx.root,
      baseline: readBaseline(fx.root),
    }).filter((issue) => issue.rule === "ARCH018");
    const errors = issues.filter((issue) => issue.level === "error");
    const warns = issues.filter((issue) => issue.level === "warn");
    assert.equal(errors.length, 2, JSON.stringify(errors));
    assert.ok(
      errors.some(
        (issue) => issue.message.includes("overCap") && /超过函数上限/u.test(issue.message),
      ),
    );
    assert.ok(
      errors.some((issue) => issue.message.includes("grew") && /涨到/u.test(issue.message)),
    );
    assert.equal(warns.length, 1, JSON.stringify(warns));
    assert.match(warns[0].message, /shrank/u);
  } finally {
    fx.cleanup();
  }
});
