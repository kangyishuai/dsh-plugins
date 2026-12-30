// @ts-check
// check:docs 第 7 条（相对链接与锚点）的单测。
//
// 为什么值得单独锁：锚点是**静默失效**的——改标题不会让任何构建报错，只会让
// `#...` 链接点进去找不到章节。而 GitHub 的 slug 规则有几处反直觉：
//   · 连续空格/被删字符会留下**双连字符**（`Cost & privacy` → `cost--privacy`）；
//   · 中文、点号、全角括号都被整段删除，容易拼错；
//   · 重名标题要加 `-1` / `-2` 后缀。
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  anchorSetOf,
  headingSlug,
  inlinePathErrors,
  linkErrors,
  runtimeReferenceErrors,
  runtimeVersionCoverageErrors,
} from "../check-docs.mjs";
import { runtimeVersionOfFile } from "../lib/dsh-version.mjs";

test("headingSlug：GitHub 的删除与「不折叠连字符」规则", () => {
  assert.equal(headingSlug("Compatibility"), "compatibility");
  // `&` 被删，两侧空格各换一个连字符 → 双连字符（不是折叠成一个）
  assert.equal(headingSlug("Cost & privacy"), "cost--privacy");
  assert.equal(headingSlug("Side effects, limitations & risks"), "side-effects-limitations--risks");
  // 破折号/箭头同样被删
  assert.equal(headingSlug("工作流：Issue → 分支 → PR"), "工作流issue--分支--pr");
  // 点号与全角括号被删，行内代码的反引号不进锚点
  assert.equal(
    headingSlug("2. web 端到端冒烟（`pnpm smoke:advisor`）"),
    "2-web-端到端冒烟pnpm-smokeadvisor",
  );
  assert.equal(headingSlug("compatibility--degradation"), "compatibility--degradation");
});

test("anchorSetOf：围栏代码块里的 # 不算标题，重名加后缀", () => {
  const text = [
    "# Title",
    "```bash",
    "# 这是注释，不是标题",
    "```",
    "## Cost & privacy",
    "## Cost & privacy",
    "## 重复",
  ].join("\n");
  const anchors = anchorSetOf(text);
  assert.ok(anchors.has("title"));
  assert.ok(anchors.has("cost--privacy"));
  assert.ok(anchors.has("cost--privacy-1"), "第二个同名标题应有 -1 后缀");
  assert.ok(anchors.has("重复"));
  assert.ok(!anchors.has("这是注释，不是标题"), "代码块里的 # 不应被当成标题");
});

test("linkErrors：坏锚点、坏文件、坏跨文件锚点都能抓到", () => {
  const docs = new Map([
    [
      "README.md",
      "## Good\n[a](#good)\n[b](#missing)\n[c](docs/x.md)\n[d](nope.md)\n[e](docs/x.md#right)\n[f](docs/x.md#wrong)\n[外链](https://example.com/#whatever)",
    ],
    ["docs/x.md", "## Good\n## Right"],
  ]);
  const existing = new Set(["README.md", "docs/x.md"]);
  const { linkCount, errors } = linkErrors(docs, (rel) => existing.has(rel));
  // 外链不计入本地链接数
  assert.equal(linkCount, 6);
  assert.deepEqual(errors, [
    "README.md：锚点 #missing 在本文件里不存在",
    "README.md：链接指向的文件不存在 → nope.md",
    "README.md：链接锚点不存在 → docs/x.md#wrong",
  ]);
});

test("linkErrors：行内代码与围栏代码块里的 `[]()` 不当链接", () => {
  const docs = new Map([
    ["README.md", "写法是 `[x](#nowhere)`；\n```md\n[y](missing.md)\n```\n[真的](#real)"],
    ["README.md#real", ""],
  ]);
  const { linkCount, errors } = linkErrors(
    docs,
    (rel) => rel === "README.md" || rel === "README.md#real",
  );
  assert.equal(linkCount, 1, "只应把真正的那条算作链接");
  // #real 在 README.md 里不存在 → 应报错
  assert.deepEqual(errors, ["README.md：锚点 #real 在本文件里不存在"]);
});

test("runtimeVersionCoverageErrors：兼容表里没勘察过的版本要报错（AUD-XCT-11 第 6 条）", () => {
  const docs = new Map([
    ["packages/foo/README.md", "| 0.2.2-rc.5 | verified |\n| 0.2.2-rc.9 | 没勘察过 |"],
    ["packages/bar/README.zh-CN.md", "已验证：0.2.1-rc.5 与 0.2.2-rc.5；另见 0.2.2-rc.5。"],
  ]);
  const runtimeVersions = new Set(["0.2.1-rc.5", "0.2.2-rc.5"]);
  const { versionCount, errors } = runtimeVersionCoverageErrors(docs, runtimeVersions);
  assert.equal(versionCount, 5, "版本号按出现次数计数（同一版本多写几次也算多引用）");
  assert.deepEqual(errors, [
    "packages/foo/README.md：写到 DSH 0.2.2-rc.9，但 docs/runtime/ 没有该版本的勘察记录",
  ]);
});

test("runtimeVersionCoverageErrors：稳定版与预发布版引用都核对，插件版本不误报", () => {
  const docs = new Map([
    [
      "packages/foo/README.md",
      [
        "| DSH version | Plugin | Notes |",
        "|---|---|---|",
        "| 0.4.0 | 0.6.0 | documented |",
        "| 0.4.1 | 0.6.0 | missing stable |",
        "| 0.4.0-alpha.1 | 0.6.0 | documented |",
        "| 0.4.0-beta.2 | 0.6.0 | missing beta |",
      ].join("\n"),
    ],
    [
      "packages/bar/README.zh-CN.md",
      "已验证 DSH 0.4.0 与 DSH 0.5.0-rc.1；插件 0.6.0 不算 DSH 版本。",
    ],
  ]);
  const runtimeVersions = new Set(["0.4.0", "0.4.0-alpha.1"]);
  const { versionCount, errors } = runtimeVersionCoverageErrors(docs, runtimeVersions);
  assert.equal(versionCount, 6, "表格 DSH 列与 DSH 前缀/预发布引用都要计数，插件列不算");
  assert.deepEqual(errors, [
    "packages/foo/README.md：写到 DSH 0.4.1，但 docs/runtime/ 没有该版本的勘察记录",
    "packages/foo/README.md：写到 DSH 0.4.0-beta.2，但 docs/runtime/ 没有该版本的勘察记录",
    "packages/bar/README.zh-CN.md：写到 DSH 0.5.0-rc.1，但 docs/runtime/ 没有该版本的勘察记录",
  ]);
});

test("runtimeVersionCoverageErrors：非法版本完整报错，不截成合法前缀", () => {
  const docs = new Map([
    [
      "packages/foo/README.md",
      [
        "DSH 0.4.0+build.1",
        "DSH 0.4.0-rc.02",
        "DSH 0.4.0.0",
        "runtime/0.4.0-rc.02.md",
        "runtime/0.4.0+build.1.md",
      ].join("\n"),
    ],
  ]);
  const runtimeVersions = new Set(["0.4.0", "0.4.0-rc"]);
  const { versionCount, errors } = runtimeVersionCoverageErrors(docs, runtimeVersions);
  assert.equal(versionCount, 5);
  assert.deepEqual(errors, [
    "packages/foo/README.md：写到 DSH 0.4.0+build.1，但 docs/runtime/ 没有该版本的勘察记录（版本号不是合法的 SemVer）",
    "packages/foo/README.md：写到 DSH 0.4.0-rc.02，但 docs/runtime/ 没有该版本的勘察记录（版本号不是合法的 SemVer）",
    "packages/foo/README.md：写到 DSH 0.4.0.0，但 docs/runtime/ 没有该版本的勘察记录（版本号不是合法的 SemVer）",
    "packages/foo/README.md：写到 DSH 0.4.0-rc.02，但 docs/runtime/ 没有该版本的勘察记录（版本号不是合法的 SemVer）",
    "packages/foo/README.md：写到 DSH 0.4.0+build.1，但 docs/runtime/ 没有该版本的勘察记录（版本号不是合法的 SemVer）",
  ]);
});

test("runtimeVersionCoverageErrors：插件预发布版本不误报，DSH 预发布版本仍报错", () => {
  const docs = new Map([
    [
      "packages/foo/README.md",
      [
        "| Plugin | Verified on DSH |",
        "|---|---|",
        "| 0.6.8-beta.1 | 0.4.0 |",
        "",
        "插件 0.6.9-beta.2 已发布；DSH 0.4.0-beta.1 待勘察。",
      ].join("\n"),
    ],
  ]);
  const runtimeVersions = new Set(["0.4.0"]);
  const { versionCount, errors } = runtimeVersionCoverageErrors(docs, runtimeVersions);
  assert.equal(versionCount, 2, "表内 DSH 列的 0.4.0 与显式 DSH 的 0.4.0-beta.1 计数");
  assert.deepEqual(errors, [
    "packages/foo/README.md：写到 DSH 0.4.0-beta.1，但 docs/runtime/ 没有该版本的勘察记录",
  ]);
});

test("runtimeReferenceErrors：稳定版/预发布版目标与徽章不一致要报错", () => {
  const docs = new Map([
    ["AGENTS.md", "目标运行时：**DSH 桌面版 0.5.0**（Electron）\n"],
    [
      "docs/plugin-conventions.md",
      "当前目标运行时：[DSH 0.5.0-alpha.1](runtime/0.5.0-alpha.1.md)\n",
    ],
    [
      "README.md",
      '<a href="docs/runtime/0.5.0.md"><img src="https://img.shields.io/badge/verified%20on%20DSH-0.5.0--beta.2-4b6bfb" alt="x"></a>',
    ],
    [
      "README.zh-CN.md",
      '<a href="docs/runtime/0.5.0.md"><img src="https://img.shields.io/badge/verified%20on%20DSH-0.5.0-4b6bfb" alt="x"></a>',
    ],
  ]);
  const { errors, warnings } = runtimeReferenceErrors(docs, "0.5.0");
  assert.deepEqual(warnings, []);
  assert.deepEqual(errors, [
    "plugin-conventions「当前目标运行时」 写的是 0.5.0-alpha.1，但 docs/runtime 最新是 0.5.0",
    "README 徽章 写的是 0.5.0-beta.2，但 docs/runtime 最新是 0.5.0",
  ]);

  const matchingPrerelease = new Map(docs);
  matchingPrerelease.set("AGENTS.md", "目标运行时：**DSH 桌面版 0.5.0-rc.2**（Electron）\n");
  matchingPrerelease.set(
    "docs/plugin-conventions.md",
    "当前目标运行时：[DSH 0.5.0-rc.2](runtime/0.5.0-rc.2.md)\n",
  );
  matchingPrerelease.set(
    "README.md",
    '<a href="docs/runtime/0.5.0-rc.2.md"><img src="https://img.shields.io/badge/verified%20on%20DSH-0.5.0--rc.2-4b6bfb" alt="x"></a>',
  );
  matchingPrerelease.set(
    "README.zh-CN.md",
    '<a href="docs/runtime/0.5.0-rc.2.md"><img src="https://img.shields.io/badge/verified%20on%20DSH-0.5.0--rc.2-4b6bfb" alt="x"></a>',
  );
  assert.deepEqual(runtimeReferenceErrors(matchingPrerelease, "0.5.0-rc.2").errors, []);
});

test("runtimeVersionCoverageErrors：仓库真实插件 README 零错误（回归哨兵）", async () => {
  const { readdir, readFile } = await import("node:fs/promises");
  const { join, resolve } = await import("node:path");
  const REPO = resolve(import.meta.dirname, "..", "..");
  const runtimeVersions = new Set(
    (await readdir(join(REPO, "docs/runtime")))
      .map(runtimeVersionOfFile)
      .filter((version) => version !== null),
  );
  /** @type {Map<string, string>} */
  const docs = new Map();
  for (const plugin of (await readdir(join(REPO, "packages"), { withFileTypes: true }))
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)) {
    for (const file of ["README.md", "README.zh-CN.md"]) {
      const rel = `packages/${plugin}/${file}`;
      try {
        docs.set(rel, await readFile(join(REPO, rel), "utf8"));
      } catch {
        /* 没有这份 README 就跳过 */
      }
    }
  }
  const { errors } = runtimeVersionCoverageErrors(docs, runtimeVersions);
  assert.deepEqual(errors, [], "README 里写到的版本都应能在 docs/runtime/ 找到记录");
});

test("linkErrors：仓库真实文档零错误（回归哨兵）", async () => {
  const { readdir, readFile } = await import("node:fs/promises");
  const { existsSync } = await import("node:fs");
  const { join, resolve } = await import("node:path");
  const REPO = resolve(import.meta.dirname, "..", "..");
  /** @type {string[]} */
  const files = [];
  /** @param {string} dir */
  const walk = async (dir) => {
    for (const entry of await readdir(join(REPO, dir), { withFileTypes: true })) {
      const rel = dir === "." ? entry.name : `${dir}/${entry.name}`;
      if (entry.isDirectory()) {
        if (["node_modules", ".git", "notes"].includes(entry.name)) continue;
        await walk(rel);
      } else if (entry.name.endsWith(".md")) {
        files.push(rel);
      }
    }
  };
  await walk(".");
  /** @type {Map<string, string>} */
  const docs = new Map();
  for (const rel of files) docs.set(rel, await readFile(join(REPO, rel), "utf8"));
  const { errors } = linkErrors(docs, (rel) => existsSync(join(REPO, rel)));
  assert.deepEqual(errors, [], "仓库里的相对链接/锚点应全部可达");
});

test("inlinePathErrors：行内代码里的 scripts/ 路径必须存在（progress.md 除外）", () => {
  const docs = new Map([
    ["docs/a.md", "见 `scripts/exists.mjs` 与 `scripts/missing.mjs`。"],
    ["docs/architecture/progress.md", "旧路径 `scripts/old.mjs`"],
  ]);
  const exists = (rel) => rel === "scripts/exists.mjs";
  const { errors, pathCount } = inlinePathErrors(docs, exists);
  assert.equal(pathCount, 2);
  assert.deepEqual(errors, ["docs/a.md: 引用的 scripts/missing.mjs 不存在"]);
});
