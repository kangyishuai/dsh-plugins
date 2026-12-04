// @ts-check
// 测试书写约定的机器检查（目前两条，都来自踩过的坑）：
//
// 1. **计时器断言不能靠固定 sleep**：`saved` 状态会自行回落到 `clean`，写「睡 360ms 刚好够」
//    在 CI 满载时会偶发红（2026-11-29 第 31 轮统一改成轮询）。这里禁止 settings 测试里出现
//    ≥100ms 的固定 sleep。
// 2. **7 个包的 settings 测试必须都在**：它们是同一条界面约定的 7 份实现，
//    对照表见 docs/testing/settings-save-status.md；少一份就没人守那条约定。
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..", "..");

/** settings 测试所在的包（对照表见 docs/testing/settings-save-status.md）。 */
const PACKAGES_WITH_SETTINGS_TEST = [
  "advisor",
  "btw",
  "casefile",
  "next-step",
  "projects",
  "session-delete",
  "session-rewind",
];

test("每个包的 settings-save-status 测试都在（同一条约定的 7 份实现）", () => {
  for (const pkg of PACKAGES_WITH_SETTINGS_TEST) {
    const rel = join("packages", pkg, "test", "settings-save-status.test.js");
    assert.equal(existsSync(join(root, rel)), true, `缺 ${rel}`);
  }
});

test("settings 测试里不许出现 ≥100ms 的固定 sleep（计时器要轮询）", () => {
  for (const pkg of PACKAGES_WITH_SETTINGS_TEST) {
    const source = readFileSync(
      join(root, "packages", pkg, "test", "settings-save-status.test.js"),
      "utf8",
    );
    for (const match of source.matchAll(/sleep\((\d+)\)/gu)) {
      assert.ok(
        Number(match[1]) < 100,
        `${pkg} 的 settings 测试用了固定 sleep(${match[1]})：改用 waitUntil 轮询`,
      );
    }
  }
});

test("冒烟脚本的失败报告只保留一份实现（scripts/lib/smoke-report.mjs）", () => {
  const dir = join(root, "scripts");
  const offenders = readdirSync(dir)
    .filter((name) => name.startsWith("smoke-") && name.endsWith(".mjs"))
    .filter((name) => /^function fail\(/mu.test(readFileSync(join(dir, name), "utf8")));
  assert.deepEqual(offenders, [], "冒烟脚本不该再定义本地 fail：从 ./lib/smoke-report.mjs 引入");
});

/** 任务池允许的状态词（后面可以带括号补充说明，例如「待开始（部分阻塞：见 §0）」）。 */
const TASK_POOL_STATUSES = ["已完成", "进行中", "待开始", "阻塞", "已否决", "部分完成"];

test("任务池的每一行状态都在允许集合里（否则「唯一待办来源」会退化成散文）", () => {
  const source = readFileSync(join(root, "docs", "architecture", "tasks.md"), "utf8");
  const offenders = [];
  for (const line of source.split("\n")) {
    // 只检查「任务 id | … | 状态」这种行（P3 / W1 / C-2 / T16 …）
    const idMatch = /^\|\s*((?:P|N|T|R|W|A|D|C)-?\d+\w*)\s*\|/u.exec(line);
    if (!idMatch) continue;
    const cells = line.trim().replace(/^\|/u, "").replace(/\|$/u, "").split("|");
    const status = cells[cells.length - 1].trim();
    const base = status.replace(/（[^）]*）/gu, "").trim();
    if (!TASK_POOL_STATUSES.some((word) => base.startsWith(word))) {
      offenders.push(`${idMatch[1]}: ${status}`);
    }
  }
  assert.deepEqual(
    offenders,
    [],
    "状态只能是：已完成 / 进行中 / 待开始 / 阻塞 / 已否决 / 部分完成",
  );
});

/** 仓库根下的文本文件（用于「脚本是否被引用」的扫描）。 */
const SCRIPT_REFERENCE_GLOBS = [".mjs", ".js", ".json", ".md", ".yml", ".yaml"];

test("每个 scripts/*.mjs 都必须被引用（package.json / workflow / import 图 / 文档）", () => {
  // 用 **git 跟踪的文件**作为权威清单：并发测试会在 scripts/ 下创建临时探针（如
  // `.check-browser-*.mjs`），按目录扫描会把它们当成真脚本，导致全量跑时偶发红。
  const scripts = execFileSync("git", ["ls-files", "scripts/*.mjs"], {
    cwd: root,
    encoding: "utf8",
  })
    .split("\n")
    .filter(Boolean)
    .filter((rel) => rel.split("/").length === 2) // 只看 scripts/ 顶层的脚本
    .map((rel) => rel.replace("scripts/", ""));
  /** 引用来源：package.json、workflow、任何其它脚本/测试/文档 */
  const haystacks = ["package.json"];
  const workflowsDir = join(root, ".github", "workflows");
  if (existsSync(workflowsDir)) {
    for (const name of readdirSync(workflowsDir)) {
      if (name.endsWith(".yml") || name.endsWith(".yaml")) {
        haystacks.push(join(".github", "workflows", name));
      }
    }
  }
  const corpus = [];
  const walk = (rel) => {
    const abs = join(root, rel);
    if (existsSync(abs) && readdirSync(dirname(abs)).length >= 0) {
      for (const entry of readdirSync(abs, { withFileTypes: true })) {
        const childRel = join(rel, entry.name);
        if (entry.isDirectory()) {
          if (["node_modules", ".git", "notes", "build"].includes(entry.name)) continue;
          walk(childRel);
        } else if (
          SCRIPT_REFERENCE_GLOBS.some((ext) => entry.name.endsWith(ext)) &&
          // 跳过 `.` 开头的临时探针：并发测试会创建/删除它们（见下面 sources 的 ENOENT 兜底）。
          !entry.name.startsWith(".")
        ) {
          corpus.push(childRel);
        }
      }
    }
  };
  for (const rel of haystacks) {
    if (existsSync(join(root, rel))) corpus.push(rel);
  }
  for (const rel of ["scripts", "docs", "packages", "templates", ".github"]) walk(rel);
  /** 读不到就跳过：并发测试可能在我们列举之后删掉临时文件（ENOENT 不该让检查失败）。 */
  const sources = [];
  for (const rel of corpus) {
    try {
      sources.push([rel, readFileSync(join(root, rel), "utf8")]);
    } catch {
      /* 文件在扫描期间消失：忽略 */
    }
  }
  const unresolved = [];
  for (const script of scripts) {
    const referenced = sources.some(
      ([rel, text]) => !rel.endsWith(`${join("scripts")}/${script}`) && text.includes(script),
    );
    if (!referenced) unresolved.push(script);
  }
  assert.deepEqual(
    unresolved,
    [],
    "这些脚本没有任何入口（package.json / workflow / import / 文档）：要么接上，要么删掉",
  );
});

test("顶层 scripts/*.mjs 不许互相 import（共享逻辑放 scripts/lib/）", () => {
  const dir = join(root, "scripts");
  const offenders = [];
  for (const name of execFileSync("git", ["ls-files", "scripts/*.mjs"], {
    cwd: root,
    encoding: "utf8",
  })
    .split("\n")
    .filter(Boolean)
    .filter((rel) => rel.split("/").length === 2)
    .map((rel) => rel.replace("scripts/", ""))) {
    const source = readFileSync(join(dir, name), "utf8");
    for (const match of source.matchAll(/from "\.\/([\w.-]+\.mjs)"/gu)) {
      if (match[1] !== name) offenders.push(`${name} → ./${match[1]}`);
    }
  }
  assert.deepEqual(offenders, [], "顶层脚本之间的依赖必须走 scripts/lib/，否则 lib 就成了摆设");
});

test("冒烟脚本不许再定义本地 sleep（统一走 scripts/lib/async-utils.mjs）", () => {
  const dir = join(root, "scripts");
  const offenders = [];
  for (const name of readdirSync(dir)) {
    if (!name.endsWith(".mjs") || name.startsWith(".")) continue;
    const source = readFileSync(join(dir, name), "utf8");
    // 只查「Promise + setTimeout」那种通用 sleep；模板字符串里的 `page.waitForTimeout` 形态
    // 是浏览器上下文的等待，必须保留（它和 Node 侧的 sleep 不是一回事）。
    if (/^const sleep = \(.*\) => new Promise\(/mu.test(source)) offenders.push(name);
  }
  assert.deepEqual(offenders, [], "顶层 sleep 定义要从 ./lib/async-utils.mjs 引入");
});

test("冒烟脚本不许再手写 workspace.json（统一走 seedTestWorkspace）", () => {
  const dir = join(root, "scripts");
  const offenders = readdirSync(dir)
    .filter((name) => name.startsWith("smoke-") && name.endsWith(".mjs") && !name.startsWith("."))
    .filter((name) => /storages", "workspace\.json"/u.test(readFileSync(join(dir, name), "utf8")));
  assert.deepEqual(
    offenders,
    [],
    "种工作区请用 scripts/lib/workspace-register.mjs 的 seedTestWorkspace",
  );
});

test("架构检查里每条规则都有单测（新规则要带用例）", () => {
  const checker = readFileSync(join(root, "scripts", "check-architecture.mjs"), "utf8");
  const tests = readFileSync(join(root, "scripts", "test", "check-architecture.test.js"), "utf8");
  /** 检查器里实际会报的规则（只数 report(..., "ARCHxxx") 这种触发点）。 */
  const implemented = new Set(
    [...checker.matchAll(/"?(ARCH0\d{2})"?/gu)].map((match) => String(match[1])),
  );
  const tested = new Set([...tests.matchAll(/ARCH0\d{2}/gu)].map((match) => match[0]));
  const untested = [...implemented].filter((rule) => !tested.has(rule)).sort();
  assert.deepEqual(
    untested,
    [],
    `这些规则没有单测：${untested.join(", ")}（新规则要同时加正反用例，否则等于没锁）`,
  );
});

// C-6（cross-cutting）：插件数据目录名的唯一权威是各自 `paths.js` 的 `PLUGIN_DIR`。
// 目录名是数据布局的一部分：改一次要在所有手拼处同步，漏一处就会「设置写进 A、历史读 B」。
/** 有插件私有数据目录的包（projects / session-delete 直接操作宿主数据根，没有这一层）。 */
const PLUGIN_DIR_PACKAGES = [
  "advisor",
  "artifacts",
  "btw",
  "casefile",
  "next-step",
  "session-rewind",
];

test("插件数据目录名只住在 paths.js（PLUGIN_DIR）", () => {
  const problems = [];
  for (const pkg of PLUGIN_DIR_PACKAGES) {
    const libDir = join(root, "packages", pkg, "lib");
    const paths = readFileSync(join(libDir, "paths.js"), "utf8");
    if (!new RegExp(`export const PLUGIN_DIR = "${pkg}"`).test(paths)) {
      problems.push(`${pkg}: paths.js 必须导出 PLUGIN_DIR = ${pkg}`);
    }
    for (const name of readdirSync(libDir)) {
      if (!name.endsWith(".js") || name === "paths.js") continue;
      const source = readFileSync(join(libDir, name), "utf8");
      if (new RegExp(`(?:const|let|var)\\s+\\w*DIR\\w*\\s*=\\s*"${pkg}"`).test(source)) {
        problems.push(`${pkg}/${name}: 目录名常量应住 paths.js`);
      }
      if (new RegExp(`(?:join|resolve)\\([^)\\n]*"${pkg}"`).test(source)) {
        problems.push(`${pkg}/${name}: 不要在 path 调用里手写插件目录名`);
      }
    }
  }
  assert.deepEqual(problems, [], problems.join("\n"));
});
