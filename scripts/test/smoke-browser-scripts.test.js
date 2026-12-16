// @ts-check
// 守护 web 冒烟「生成的 browser.mjs」的语法（含模板字符串里的正则转义）。
//
// 背景见 scripts/check-smoke-browser-scripts.mjs：browserScript 返回字符串，外层
// `node --check` 看不到里面的语法错误。2026-11-28 回归里 smoke-projects 的
// `/workspaces/<id>/u.test(...)` 少了一层 `\/`，生成脚本直接 "Invalid regular expression flags"。

import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  checkBrowserScripts,
  checkGeneratedSource,
  ENTRIES,
  toRenderModule,
} from "../check-smoke-browser-scripts.mjs";
import {
  findCascadeParent,
  openReceipts,
  sessionMenuRow,
} from "../lib/smoke-session-delete-helpers.mjs";

const SCRIPTS_DIR = join(dirname(fileURLToPath(import.meta.url)), "..");

test("所有 web 冒烟的生成脚本都能通过 node --check", async () => {
  const { failed, results } = await checkBrowserScripts(() => {});
  assert.equal(
    failed,
    0,
    results
      .filter((item) => !item.ok)
      .map((item) => item.detail)
      .join("\n"),
  );
  assert.equal(results.length, ENTRIES.length);
});

test("checkGeneratedSource 抓得住「模板里正则少转义」这类语法错误", async () => {
  const work = await mkdtemp(join(tmpdir(), "dsh-smoke-syntax-check-"));
  try {
    // 错误写法：模板里 `/workspaces/<id>/u` 会被解析成 `/workspaces/` + 非法 flags `<id>/u`
    //（与 2026-11-28 回归里 smoke-projects 那行同形）。
    const brokenPath = join(work, "browser-broken.mjs");
    const brokenSource =
      'const noDirHint = "x";\n' +
      "const ok = /workspaces/<id>/u.test(noDirHint) && /bound/u.test(noDirHint);\n";
    await writeFile(brokenPath, brokenSource, "utf8");
    const broken = checkGeneratedSource(brokenSource, brokenPath);
    assert.equal(broken.ok, false);
    assert.match(broken.detail, /Invalid regular expression flags/u);

    // 正确写法：正则里的 `/` 用 `\/` 转义（也就是 .mjs 源码模板里写 `\\/`）。
    const goodPath = join(work, "browser-good.mjs");
    const goodSource =
      'const hint = "workspaces/<id>";\nconst ok = /workspaces\\/<id>/u.test(hint);\n';
    await writeFile(goodPath, goodSource, "utf8");
    const good = checkGeneratedSource(goodSource, goodPath);
    assert.equal(good.ok, true, good.detail);
  } finally {
    await rm(work, { recursive: true, force: true });
  }
});

test("ENTRIES 覆盖所有使用 ego taskSpace 的冒烟脚本", async () => {
  const files = (await readdir(SCRIPTS_DIR))
    .filter((name) => name.startsWith("smoke-") && name.endsWith(".mjs"))
    .filter((name) => !name.endsWith("-desktop.mjs") && name !== "smoke-agent-tool.mjs");
  const covered = new Set(ENTRIES.map((entry) => entry.file));
  /** @type {string[]} */
  const missing = [];
  for (const file of files) {
    const source = await readFile(join(SCRIPTS_DIR, file), "utf8");
    if (!source.includes("taskSpace(")) continue;
    // 截图工具（readme-shots）用内联模板生成脚本，不走 browserScript()，不在本检查范围。
    if (file === "readme-shots-session-rewind.mjs") continue;
    if (!covered.has(file)) missing.push(file);
  }
  assert.deepEqual(missing, [], `这些脚本用了 taskSpace 但没登记进检查清单：${missing.join("、")}`);
});

test("toRenderModule 认不出入口形态时直接失败（不静默跳过）", () => {
  assert.throws(() => toRenderModule("const x = 1;\n", "browserScript"), /await main/u);
});

test("冒烟脚本不自己准备临时 profile（统一走 scripts/lib/smoke-profile.mjs）", () => {
  // 这段（mkdir → cp 真实 profile → 删 node_modules/lockfile → 改名 + 只留 @deepseek-ai/* bundle）
  // 有 5 个脚本各抄过一遍，里面两个**静默失败点**（pnpm store 不匹配、第三方 bundle 被继承）
  // 抄写时最容易漏。第 131 轮抽成共享模块后，这里守住「不许再抄回去」。
  /** @type {string[]} */
  const problems = [];
  for (const name of readdirSync(SCRIPTS_DIR).filter((item) =>
    /^smoke-.*\.mjs$/u.test(String(item)),
  )) {
    const source = readFileSync(join(SCRIPTS_DIR, name), "utf8");
    const preparesProfile =
      /cp\((?:join\(realHome[^)]*\)|realProfile)[^\n]*profiles/u.test(source) ||
      /await rm\(join\(profile, "pnpm-lock\.yaml"/u.test(source);
    if (!preparesProfile) continue;
    if (!source.includes("prepareSmokeProfile")) {
      problems.push(`${name}: 自己准备临时 profile（改用 scripts/lib/smoke-profile.mjs）`);
    }
  }
  assert.deepEqual(problems, [], problems.join("\n"));
});

// 桌面冒烟的 CDP 连接/就绪/按键桩曾经在 8 个脚本里各抄一份（connect 约 50 行/份）。
// 共享实现：scripts/lib/desktop-cdp.mjs（connectDesktopCdp / ensureReady / pressKey / pressEnter / pressEscape）。
// 这条守卫禁止再在桌面冒烟脚本里内联这些桩；新脚本一律 import。
/** @type {{ name: string, pattern: RegExp }[]} */
const FORBIDDEN_DESKTOP_HELPERS = [
  { name: "connect", pattern: /(?:async )?function connect\(/u },
  { name: "ensureReady", pattern: /(?:async )?function ensureReady\(/u },
  { name: "pressKey", pattern: /(?:async )?function pressKey\(/u },
  { name: "pressEnter", pattern: /(?:const|function) pressEnter/u },
  { name: "pressEscape", pattern: /(?:const|async function|function) pressEscape/u },
];

test("桌面冒烟不许再内联 CDP 连接/就绪/按键桩（用 scripts/lib/desktop-cdp.mjs）", () => {
  /** @type {string[]} */
  const offenders = [];
  const desktopSmokes = readdirSync(SCRIPTS_DIR).filter((name) =>
    /^smoke-.*-desktop\.mjs$/u.test(name),
  );
  for (const name of desktopSmokes) {
    const source = readFileSync(join(SCRIPTS_DIR, name), "utf8");
    for (const helper of FORBIDDEN_DESKTOP_HELPERS) {
      if (helper.pattern.test(source)) offenders.push(`${name}: ${helper.name}`);
    }
  }
  assert.deepEqual(
    offenders,
    [],
    `这些桌面冒烟脚本还内联了 CDP 桩：\n${offenders.join("\n")}（用 scripts/lib/desktop-cdp.mjs）`,
  );
});

// web 冒烟 / 清理脚本的宿主启动公共件（hasCommand / readIfExists / waitForBoot）已统一到
// scripts/lib/smoke-harness.mjs；禁止再在脚本里内联定义（包含 ego-cleanup 的命令探测）。
/** @type {{ name: string, pattern: RegExp }[]} */
const FORBIDDEN_SMOKE_HELPERS = [
  { name: "hasCommand", pattern: /(?:async )?function hasCommand\(/u },
  { name: "readIfExists", pattern: /(?:async )?function readIfExists\(/u },
  { name: "waitForBoot", pattern: /(?:async )?function waitForBoot\(/u },
];

test("宿主启动公共件只允许共享实现（scripts/lib/smoke-harness.mjs）", () => {
  /** @type {string[]} */
  const offenders = [];
  const files = [
    ...readdirSync(SCRIPTS_DIR).filter((name) => /^smoke-.*\.mjs$/u.test(name)),
    "ego-cleanup.mjs",
  ];
  for (const name of files) {
    const source = readFileSync(join(SCRIPTS_DIR, name), "utf8");
    for (const helper of FORBIDDEN_SMOKE_HELPERS) {
      if (helper.pattern.test(source)) offenders.push(`${name}: ${helper.name}`);
    }
  }
  assert.deepEqual(
    offenders,
    [],
    `这些脚本还内联了宿主启动公共件：\n${offenders.join("\n")}（用 scripts/lib/smoke-harness.mjs）`,
  );
});

// ego-browser 的启动/超时/TaskSpace 回收已统一到 scripts/lib/smoke-harness.mjs 的 runEgoBrowser；
// 禁止脚本再自己 spawn（否则超时、回收、调试输出又会各写一份）。
test("ego-browser 只能经 runEgoBrowser 启动", () => {
  /** @type {string[]} */
  const offenders = [];
  for (const name of readdirSync(SCRIPTS_DIR).filter((file) => /^smoke-.*\.mjs$/u.test(file))) {
    const source = readFileSync(join(SCRIPTS_DIR, name), "utf8");
    if (source.includes('spawn("ego-browser"')) offenders.push(name);
  }
  assert.deepEqual(offenders, [], `这些脚本还在自己 spawn ego-browser：${offenders.join(", ")}`);
});

// 临时宿主的 spawn/日志/等启动已统一到 scripts/lib/smoke-harness.mjs 的 startDshHost；
// 禁止脚本再自己 spawn("dsh")（否则 WriteStream / chunks+flush / stdout 累积三种写法会回流）。
test("dsh 宿主只能经 startDshHost 启动", () => {
  const offenders = [];
  for (const name of readdirSync(SCRIPTS_DIR).filter((file) => /^smoke-.*\.mjs$/u.test(file))) {
    const source = readFileSync(join(SCRIPTS_DIR, name), "utf8");
    if (source.includes('spawn("dsh"')) offenders.push(name);
  }
  assert.deepEqual(offenders, [], `这些脚本还在自己 spawn dsh：${offenders.join(", ")}`);
});

// 会话日志的 zstd 切帧曾 4 份（2 个函数副本 + 2 段内联循环），已统一到 scripts/lib/session-log.mjs；
// 禁止冒烟脚本再内联切帧逻辑（魔数 + 帧循环）。
test("会话日志的 zstd 切帧只允许共享实现（session-log.js）", () => {
  const offenders = [];
  for (const name of readdirSync(SCRIPTS_DIR).filter((file) => /^smoke-.*\.mjs$/u.test(file))) {
    const source = readFileSync(join(SCRIPTS_DIR, name), "utf8");
    if (
      source.includes("0x28, 0xb5, 0x2f, 0xfd") ||
      source.includes("function decodeZstdFrames(")
    ) {
      offenders.push(name);
    }
  }
  assert.deepEqual(offenders, [], `这些脚本还在内联 zstd 切帧：${offenders.join(", ")}`);
});

test("级联确认先按预览找到父会话，再按同一行打开菜单", async () => {
  const keys = ["session:first", "session:parent", "session:last"];
  const queried = [];
  const target = await findCascadeParent(keys, async (sessionId) => {
    queried.push(sessionId);
    return { sessionId, children: sessionId === "parent" ? ["one", "two"] : [] };
  });
  assert.deepEqual(queried, ["first", "parent"]);
  assert.deepEqual(target, { key: "session:parent", count: 2 });

  const rows = keys.map((key) => ({ textContent: "相同标题", getAttribute: () => key }));
  assert.equal(sessionMenuRow(rows, target?.key), rows[1]);
  assert.equal(sessionMenuRow([rows[1], rows[0]], target?.key), rows[1]);
  assert.equal(sessionMenuRow([rows[0]], target?.key), undefined, "目标消失时不能打开首行");
  assert.equal(sessionMenuRow([{ ...rows[0], textContent: "新会话" }, rows[1]]), rows[1]);
});

test("级联确认仅在没有子会话时跳过，异常预览不能算无数据", async () => {
  const keys = ["session:one"];
  assert.equal(
    await findCascadeParent(keys, async (sessionId) => ({ sessionId, children: [] })),
    null,
  );
  for (const result of [{ sessionId: "other", children: [] }, { sessionId: "one" }, null]) {
    await assert.rejects(
      findCascadeParent(keys, async () => result),
      /删除预览/u,
    );
  }
  await assert.rejects(
    findCascadeParent(keys, async () => {
      throw new Error("offline");
    }),
    /offline/u,
  );
  await assert.rejects(
    findCascadeParent(["workspace:w"], async () => assert.fail()),
    /会话行/u,
  );
});

test("桌面操作回执等到 React 展开并渲染完记录，再读取明细", async () => {
  let clicks = 0;
  let frame = 0;
  const page = {
    querySelector() {
      const current = ++frame;
      return {
        querySelector: () => ({
          getAttribute: () => String(current > 1),
          lastElementChild: { textContent: current > 1 ? "1" : "操作回执" },
          click: () => {
            clicks++;
          },
        }),
        querySelectorAll: (selector) => ({
          length: current < 3 ? 0 : selector.includes("-item") ? 4 : 1,
        }),
      };
    },
  };
  assert.deepEqual(await openReceipts(page, 3), { status: "ok", rows: 1, detailItems: 4 });
  assert.equal(clicks, 1);
});

test("回执区只有明确显示零条才算空，未加载、缺行和缺控件不能跳过", async () => {
  const page = (badge) => ({
    querySelector: () => ({
      querySelector: () => ({
        getAttribute: () => "true",
        lastElementChild: { textContent: badge },
      }),
      querySelectorAll: () => [],
    }),
  });
  assert.deepEqual(await openReceipts(page("0"), 1), { status: "ok", rows: 0, detailItems: 0 });
  for (const badge of ["操作回执", "2"]) {
    assert.equal((await openReceipts(page(badge), 1)).status, "timeout");
  }
  assert.equal((await openReceipts({ querySelector: () => null }, 1)).status, "missing");
});
