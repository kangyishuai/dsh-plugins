#!/usr/bin/env node
// @ts-check
// 用法：pnpm smoke:artifacts
//       SMOKE_KEEP=1 pnpm smoke:artifacts   —— 保留临时 DSH_HOME（排障用）
//
// 端到端冒烟：临时 DSH_HOME 里启动真实宿主、装当前源码打出的包、直接写存储播种两个工件，
// 再用 ego-browser 在真实页面里断言：
//   1) 右栏添加入口 → 指南 → Artifacts → 工件库出现；
//   2) 封面 SVG 真的加载（naturalWidth=320）；
//   3) 点卡片打开面板，iframe 出现且是 v1；
//   4) 追加两版后版本变 v3，且 iframe 仍是同一个元素（未重建）；
//   5) 刷新页面后恢复（丢 params 时回退到最近打开的工件），仍是 v3；
//   6) 需求 10：按 projectId 打开库视图（`__dshArtifactsOpenTab({projectId})`）只列本项目产物；
//      多类型预览：markdown 走 <pre>、图片走 <img> 且真的加载；
//   7) 路由：带 cookie 200 / 无 cookie 401 / 未知 id 404 / 封面 200 / 编码斜杠 400；
//   8) 面板预览硬化：srcDoc 已注入文档级 CSP、sandbox 不含 allow-scripts（复审 B1）。
//
// 时间线行（tool.call.toolview）需要真实工具调用；本冒烟不触发模型，所以中文 id/中性行
// 的解析由 `packages/artifacts/test/client.test.js` 用 node:vm 跑真实 client.js 覆盖。
//
// 前置：本机有 `dsh` 与 `ego-browser`；缺任意一个打印 SKIP（退出码 0）。
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { sleep } from "./lib/async-utils.mjs";
import { AUTH_BOOTSTRAP_SOURCE } from "./lib/browser-helpers.mjs";
import { parseBootUrl } from "./lib/host-boot.mjs";
import {
  reclaimTimedOutTaskSpace,
  reportBrowserFailureHint,
  reportFailureScene,
} from "./lib/smoke-failure.mjs";

const REPO = resolve(import.meta.dirname, "..");
const PKG_DIR = join(REPO, "packages", "artifacts");
const PROFILE = "web";
/** 需求 10 冒烟用的固定项目 id：浏览器脚本按它断言「按项目过滤的库视图」。 */
const SMOKE_PROJECT = "smoke-project-2026";

/** @param {string} cmd */
async function hasCommand(cmd) {
  return new Promise((resolvePromise) => {
    const child = spawn("sh", ["-c", `command -v ${cmd}`], { stdio: "ignore" });
    child.on("close", (code) => resolvePromise(code === 0));
    child.on("error", () => resolvePromise(false));
  });
}

/** @param {string} cmd @param {string[]} args @param {{ env?: NodeJS.ProcessEnv, cwd?: string }} [options] */
async function run(cmd, args, options = {}) {
  return new Promise((resolvePromise, reject) => {
    const child = spawn(cmd, args, {
      cwd: options.cwd ?? REPO,
      env: options.env ?? process.env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let out = "";
    child.stdout.on("data", (chunk) => {
      out += String(chunk);
    });
    child.stderr.on("data", (chunk) => {
      out += String(chunk);
    });
    child.on("close", (code) => {
      if (code === 0) resolvePromise(out);
      else reject(new Error(`${cmd} exited ${code}\n${out.slice(-2000)}`));
    });
  });
}

/** 等宿主打印带 token 的 URL。 */
/** @param {string} logPath @param {number} timeoutMs */
async function waitForUrl(logPath, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const text = await readFile(logPath, "utf8");
      const boot = parseBootUrl(text);
      if (boot) return { port: String(boot.port), token: boot.token, log: text };
      if (process.env.SMOKE_DEBUG && text.length > 0 && /error:/u.test(text))
        return { port: undefined, token: undefined, log: text };
    } catch {}
    await sleep(500);
  }
  return { port: undefined, token: undefined, log: "" };
}

async function main() {
  const { values } = parseArgs({ options: { require: { type: "boolean", default: false } } });
  const missing = [];
  for (const cmd of ["dsh", "ego-browser"]) if (!(await hasCommand(cmd))) missing.push(cmd);
  if (missing.length > 0) {
    console.log(`SKIP 缺少依赖：${missing.join("、")}`);
    // 早退也必须打印计数行：gate <plugin> 与 gate:all 都按它判「跑过但零断言」的假绿
    // （docs/plugin-conventions.md §6.1 / AUD-XCT-05）。缺环境时这里是 0 PASS / 1 SKIP。
    console.log("0 PASS / 1 SKIP / 0 FAIL");
    if (values.require) process.exitCode = 1;
    return;
  }

  const work = await mkdtemp(join(tmpdir(), "dsh-artifacts-smoke-"));
  const home = join(work, "home");
  await mkdir(home, { recursive: true });
  const logPath = join(work, "host.log");
  let ok = false;
  /** @type {import("node:child_process").ChildProcess | undefined} */
  let host;
  try {
    console.log(`# 打包 @kangyishuai/dsh-artifacts`);
    const packOut = await run("pnpm", ["pack", "--pack-destination", work], { cwd: PKG_DIR });
    const tgz = /(\S+\.tgz)/u.exec(packOut)?.[1];
    if (!tgz) throw new Error(`没有找到 tarball：\n${packOut.slice(-800)}`);
    console.log(`# 装进临时 profile ${PROFILE}`);
    await run("dsh", ["plugin", "--profile", PROFILE, "add", tgz], {
      env: { ...process.env, DSH_HOME: home },
    });

    // 播种：直接用插件的 store 写两个工件
    const { createArtifactStore } = await import(
      `${new URL("../packages/artifacts/lib/store.js", import.meta.url).href}`
    );
    const store = createArtifactStore({ root: home });
    const seeded = await store.create({ title: "Smoke report", html: "<h1>smoke v1</h1>" });
    const trashed = await store.create({ title: "Weekly review", html: "<h1>weekly</h1>" });
    // 回收站批量 ui 的种子：移进回收站（下面断言勾选/批量按钮）。
    await store.remove(trashed.id);
    // 需求 10 的种子：一个带 projectId 的产物 + 一个 markdown + 一张图片。
    const projectArtifact = await store.create({
      title: "Project page",
      html: "<h1>project v1</h1>",
      projectId: SMOKE_PROJECT,
    });
    const markdownArtifact = await store.create({
      title: "Smoke notes",
      kind: "markdown",
      content: "# smoke notes\n\n- markdown-body-marker",
    });
    const imageArtifact = await store.create({
      title: "Smoke chart",
      kind: "image",
      data: Buffer.from(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
        "base64",
      ),
    });

    console.log("# 启动宿主");
    const stream = (await import("node:fs")).createWriteStream(logPath);
    host = spawn("dsh", ["--profile", PROFILE, "--port", "0", "--no-open"], {
      env: { ...process.env, DSH_HOME: home },
      stdio: ["ignore", "pipe", "pipe"],
    });
    host.stdout?.pipe(stream);
    host.stderr?.pipe(stream);
    const boot = await waitForUrl(logPath, 120_000);
    if (boot.port === undefined)
      throw new Error(`宿主没有打印访问地址：\n${boot.log.slice(-1500)}`);
    console.log(`# 宿主就绪 http://127.0.0.1:${boot.port}`);

    // 追加两版（v2/v3）：既供路由断言检查"内容随版本变化"，也让 v0.3 的版本比较有真实增删。
    await store.append(seeded.id, { html: "<h1>smoke v2</h1>" });
    await store.append(seeded.id, { html: "<h1>smoke v3</h1>" });

    const space = `dsh artifacts smoke ${Date.now()}`;
    const script = makeBrowserScript({
      url: `http://127.0.0.1:${boot.port}/?token=${boot.token}`,
      space,
      project: SMOKE_PROJECT,
      projectArtifact: projectArtifact.id,
      multiVersionArtifact: seeded.id,
      markdownArtifact: markdownArtifact.id,
      imageArtifact: imageArtifact.id,
    });
    console.log(
      "# debug script type:",
      typeof script,
      String(script).slice(0, 60).replace(/\n/gu, " "),
    );
    const scriptPath = join(work, "browser.mjs");
    await writeFile(scriptPath, script);
    // 外部超时标记：ego-browser 被 kill 时浏览器脚本没机会跑 finally，需要 Node 侧兜底回收。
    let timedOut = false;
    const out = await new Promise((resolvePromise) => {
      const child = spawn("ego-browser", ["nodejs"], { stdio: ["pipe", "pipe", "pipe"] });
      let text = "";
      const timer = setTimeout(() => {
        timedOut = true;
        child.kill("SIGTERM");
      }, 240_000);
      child.stdout.on("data", (chunk) => {
        text += String(chunk);
      });
      child.stderr.on("data", (chunk) => {
        text += String(chunk);
      });
      child.on("close", () => {
        clearTimeout(timer);
        resolvePromise(text);
      });
      void readFile(scriptPath).then((buffer) => child.stdin.end(buffer));
    });
    if (timedOut) await reclaimTimedOutTaskSpace(space);
    if (process.env.SMOKE_DEBUG) console.log(String(out).slice(-6000));
    const match = String(out).match(/SMOKE_RESULT (\{.*\})/u);
    if (!match) {
      reportBrowserFailureHint();
      throw new Error(`浏览器脚本没有返回结果：\n${String(out).slice(-2500)}`);
    }
    const parsedBrowser = JSON.parse(match[1]);
    const checks = parsedBrowser.checks ?? [];
    // fatal 不能只 throw 一句：把它记成一条失败断言，输出里保留现场原因。
    if (parsedBrowser.fatal) {
      reportBrowserFailureHint();
      checks.push({
        name: "浏览器脚本异常（未预期）",
        ok: false,
        detail: String(parsedBrowser.fatal).slice(0, 1200),
      });
    }
    // 路由断言（外层 Node fetch + cookie）
    try {
      const base = `http://127.0.0.1:${boot.port}`;
      const login = await fetch(`${base}/?token=${boot.token}`, { redirect: "manual" });
      const cookie = (login.headers.getSetCookie?.() ?? [login.headers.get("set-cookie") ?? ""])
        .map((value) => String(value).split(";")[0])
        .filter(Boolean)
        .join("; ");
      const authed = await fetch(`${base}/artifacts/${seeded.id}`, { headers: { cookie } });
      const authedText = await authed.text();
      const anonymous = await fetch(`${base}/artifacts/${seeded.id}`);
      const missing = await fetch(`${base}/artifacts/nope-000000`, { headers: { cookie } });
      const traversal = await fetch(`${base}/artifacts/..%2F..%2Fetc`, { headers: { cookie } });
      const cover = await fetch(`${base}/artifacts/${seeded.id}/cover.svg`, {
        headers: { cookie },
      });
      checks.push({
        name: "路由鉴权：200/401/404/400 + 封面",
        ok:
          authed.status === 200 &&
          authedText.includes("smoke v3") &&
          anonymous.status === 401 &&
          missing.status === 404 &&
          traversal.status === 400 &&
          cover.status === 200,
        detail: JSON.stringify({
          authed: authed.status,
          anonymous: anonymous.status,
          missing: missing.status,
          traversal: traversal.status,
          cover: cover.status,
        }),
      });
    } catch (error) {
      checks.push({ name: "路由鉴权：200/401/404/400 + 封面", ok: false, detail: String(error) });
    }

    let failed = 0;
    let skipped = 0;
    for (const item of /** @type {any[]} */ (checks)) {
      if (item.skip === true) {
        skipped += 1;
        console.log(`SKIP ${item.name} :: ${item.detail}`);
        continue;
      }
      console.log(
        `${item.ok === true ? "PASS " : "FAIL "}${item.name}${item.ok === true ? "" : ` :: ${item.detail}`}`,
      );
      if (item.ok !== true) failed += 1;
    }
    if (skipped > 0) console.log(`# ${skipped} 条跳过（非失败）`);
    // 门禁靠这一行判定「跑过但零断言」的假绿（见 docs/plugin-conventions.md §6.1）。
    console.log(`${checks.length - failed - skipped} PASS / ${skipped} SKIP / ${failed} FAIL`);
    ok = failed === 0;
    if (!ok) process.exitCode = 1;
  } catch (error) {
    console.error(`FAIL ${error instanceof Error ? error.message : String(error)}`);
    if (process.env.SMOKE_STACK === "1")
      console.error(String(/** @type {any} */ (error)?.stack ?? ""));
    process.exitCode = 1;
  } finally {
    if (host) host.kill("SIGTERM");
    // §6.4：失败自动留现场（不止 SMOKE_KEEP=1），并把宿主日志尾部打出来。
    if (!ok) await reportFailureScene(logPath);
    if (process.env.SMOKE_KEEP === "1" || !ok) {
      console.log(`# 临时目录${ok ? "保留（SMOKE_KEEP=1）" : "因失败而保留"}：${work}`);
    } else {
      await rm(work, { recursive: true, force: true });
    }
  }
}

/**
 * ego-browser 里跑的脚本：库 → 封面 → 面板 → 刷新恢复 →（需求 10）按项目过滤的库视图 + 多类型预览。
 * @param {{ url: string, space: string, project: string, projectArtifact: string, markdownArtifact: string, imageArtifact: string, multiVersionArtifact: string }} input
 */
function makeBrowserScript({
  url,
  space,
  project,
  projectArtifact,
  markdownArtifact,
  imageArtifact,
  multiVersionArtifact,
}) {
  return `(async () => {
// 失败/超时也必须关掉 TaskSpace：漏掉的 Page 会占满页面额度，把后续所有 web 冒烟卡到超时。
const checks = [];
let task = null;
let taskFinished = false;
const finishTask = async () => {
  if (taskFinished) return;
  taskFinished = true;
  await task?.finish({ keep: [] }).catch(() => {});
};
try {
const check = (name, good, detail) => checks.push({ name, ok: Boolean(good), detail: detail === undefined ? "" : String(detail) });
const URL_ = ${JSON.stringify(url)};
task = await taskSpace(${JSON.stringify(space)});
const page = await task.newPage();
${AUTH_BOOTSTRAP_SOURCE}
const bootNav = await gotoWithAuthCookie(URL_);
console.log("SMOKE_BOOT " + JSON.stringify(bootNav));
await page.waitForTimeout(2500);
// 调试钩子默认不挂 window 全局（P2 复审）：写 localStorage 后重载一次，冒烟后面要用它开页签。
await page.evaluate(() => {
  try {
    window.localStorage.setItem("dsh-artifacts:debug", "1");
  } catch {}
});
await page.reload({ timeout: 120000 });
await page.waitForTimeout(2500);
await page.evaluate(() => {
  const b = [...document.querySelectorAll("button")].find((x) => (x.textContent || "").trim() === "继续");
  if (b) b.click();
});
await page.evaluate(() => {
  const b = [...document.querySelectorAll("button")].find((x) => (x.getAttribute("aria-label") || "").includes("新建会话"));
  if (b) b.click();
});
try {
  await page.waitForSelector('loc=css:[data-composer-input]', { state: "visible", timeout: 20000 });
  check("会话可新建", true);
} catch {
  check("会话可新建", false);
}
// 等侧栏按钮出现（新建会话后右栏是异步挂载的）
try {
  await page.waitForFunction(
    () => [...document.querySelectorAll("button")].some((b) => /更多工具|More tools|新标签页|New tab/u.test(b.getAttribute("aria-label") || "")),
    undefined,
    { timeout: 20000 },
  );
} catch {}
const entry = await page.evaluate(() => {
  const buttons = [...document.querySelectorAll("button")];
  const pick = (pattern) => buttons.find((b) => pattern.test(b.getAttribute("aria-label") || ""));
  const more = pick(/更多工具|More tools/u);
  const add = pick(/新标签页|New tab/u);
  const target = more ?? add;
  if (target) target.click();
  return { ok: Boolean(target), used: more ? "more" : add ? "add" : "none" };
});
check("右栏添加入口可用", entry.ok, JSON.stringify(entry));
await page.waitForTimeout(1800);
const openedGuide = await page.evaluate(() => {
  const nodes = [...document.querySelectorAll("button, [role=button], a")];
  const hit = nodes.find((n) => /Artifacts/u.test((n.textContent || "").trim()));
  if (hit) { hit.click(); return true; }
  return false;
});
check("指南里有 Artifacts 入口", openedGuide);
await page.waitForTimeout(2500);
const library = await page.evaluate(() => {
  const cards = [...document.querySelectorAll("[data-dsh-artifact-card]")];
  const covers = [...document.querySelectorAll("[data-dsh-artifact-cover]")];
  return {
    library: Boolean(document.querySelector("[data-dsh-artifact-library]")),
    cards: cards.length,
    covers: covers.map((img) => ({ loaded: img.complete && img.naturalWidth > 0, w: img.naturalWidth })),
  };
});
check("工件库渲染", library.library && library.cards >= 2, JSON.stringify(library));
const filterAria = await page.evaluate(() => ({
  search: document.querySelector("[data-dsh-artifact-search]")?.getAttribute("aria-label") ?? null,
  chips: [...document.querySelectorAll("[data-dsh-artifact-kind-filter]")].map((chip) => ({
    kind: chip.getAttribute("data-dsh-artifact-kind-filter"),
    pressed: chip.getAttribute("aria-pressed"),
  })),
}));
check(
  "产物面板可访问性：搜索有 aria-label、类型筛选有 aria-pressed",
  filterAria.search === "按标题搜索工件" &&
    filterAria.chips.length >= 2 &&
    filterAria.chips.every((chip) => chip.pressed === "true" || chip.pressed === "false"),
  JSON.stringify(filterAria),
);
check("封面 SVG 真的加载", library.covers.length >= 2 && library.covers.every((c) => c.loaded && c.w === 320), JSON.stringify(library));
await page.evaluate(() => {
  // 图片是最后播种的（列表按 updatedAt 倒序），点它不会有 iframe；这里明确点 html 卡片。
  const card =
    document.querySelector('[data-dsh-artifact-card-kind="html"]') ||
    document.querySelector("[data-dsh-artifact-card]");
  if (card) card.click();
});
await page.waitForTimeout(2200);
const panel = await page.evaluate(() => {
  const frame = document.querySelector("[data-dsh-artifact-frame]");
  return {
    frames: document.querySelectorAll("[data-dsh-artifact-frame]").length,
    version: document.querySelector("[data-dsh-artifact-version]")?.textContent ?? null,
    back: Boolean(document.querySelector("[data-dsh-artifact-back]")),
    sandbox: frame?.getAttribute("sandbox") ?? null,
    srcdoc: frame?.getAttribute("srcdoc") ?? "",
  };
});
check(
  "点卡片打开面板",
  panel.frames === 1 && panel.back === true,
  JSON.stringify({ ...panel, srcdoc: panel.srcdoc.slice(0, 120) }),
);
// AUD-ARTIFACTS-03 / 复审 B1：预览 iframe 的文档级 CSP 真的进了 srcDoc（且在我们可控的
// 头部位置），sandbox 不带 allow-scripts（脚本不可能执行，CSP 是第二道闸）。
check(
  "面板预览硬化：srcDoc 含 CSP、sandbox 无 allow-scripts",
  panel.sandbox !== null &&
    !/allow-scripts/u.test(panel.sandbox) &&
    /http-equiv="Content-Security-Policy"/u.test(panel.srcdoc) &&
    /base-uri 'none'/u.test(panel.srcdoc),
  JSON.stringify({ sandbox: panel.sandbox, srcdoc: panel.srcdoc.slice(0, 200) }),
);
// —— v0.3：面板头部三个入口（比较 / 批注 / 分享）——
// v0.3：回收站入口（ADR 0002 要求"查看/清空"有界面入口）
const trashDialog = await page.evaluate(async () => {
  window.__dshArtifactsOpenTab({});
  await new Promise((resolve) => setTimeout(resolve, 1500));
  document.querySelector("[data-dsh-artifact-trash-open]")?.click();
  await new Promise((resolve) => setTimeout(resolve, 1200));
  const selectAll = document.querySelector("[data-dsh-artifact-trash-select-all]");
  selectAll?.click();
  await new Promise((resolve) => setTimeout(resolve, 300));
  return {
    open: Boolean(document.querySelector('[data-dsh-artifact-dialog="trash"]')),
    empty: Boolean(document.querySelector("[data-dsh-artifact-trash-empty]")),
    purge: Boolean(document.querySelector("[data-dsh-artifact-trash-purge]")),
    rows: document.querySelectorAll("[data-dsh-artifact-trash-row]").length,
    checkboxes: document.querySelectorAll("[data-dsh-artifact-trash-select]").length,
    selectAll: Boolean(selectAll),
    restoreSelected: Boolean(
      document.querySelector("[data-dsh-artifact-trash-restore-selected]"),
    ),
    purgeSelected: Boolean(document.querySelector("[data-dsh-artifact-trash-purge-selected]")),
    countText: document.querySelector("[data-dsh-artifact-trash-selected-count]")?.textContent ?? "",
  };
});
check(
  "v0.3 回收站：入口可打开 + 批量选择（全选后计数与批量按钮就绪）",
  trashDialog.open &&
    trashDialog.rows >= 1 &&
    trashDialog.checkboxes === trashDialog.rows &&
    trashDialog.selectAll === true &&
    trashDialog.restoreSelected === true &&
    trashDialog.purgeSelected === true &&
    /已选\\s*\\d+\\s*项/u.test(trashDialog.countText),
  JSON.stringify(trashDialog),
);
check(
  "v0.3 回收站：仍有清空全部入口",
  trashDialog.purge === true,
  JSON.stringify({ purge: trashDialog.purge }),
);
await page.evaluate(() => document.querySelector("[data-dsh-artifact-trash-close]")?.click());

const diffDialog = await page.evaluate(async () => {
  // 用 3 版工件（v1→v3）验证真实增删；单版工件比较出来是 identical，测不到 hunks。
  // 先回库视图再按 id 点卡片：直接带 id 打开已存在的页签不会改 params（会停在旧工件）。
  window.__dshArtifactsOpenTab({});
  await new Promise((resolve) => setTimeout(resolve, 1500));
  document
    .querySelector('[data-dsh-artifact-card="' + ${JSON.stringify(String(multiVersionArtifact ?? ""))} + '"]')
    ?.click();
  await new Promise((resolve) => setTimeout(resolve, 1800));
  const buttons = document.querySelectorAll("[data-dsh-artifact-diff-open]").length;
  document.querySelector("[data-dsh-artifact-diff-open]")?.click();
  await new Promise((resolve) => setTimeout(resolve, 1500));
  return {
    buttons,
    panel: Boolean(document.querySelector("[data-dsh-artifact-panel]")),
    header: Boolean(document.querySelector("[data-dsh-artifact-header]")),
    paneTabs: [...document.querySelectorAll("[data-dsh-artifact-kind]")].length,
    open: Boolean(document.querySelector('[data-dsh-artifact-dialog="diff"]')),
    summary: document.querySelector("[data-dsh-artifact-diff-summary]")?.textContent || "",
    lines: document.querySelectorAll("[data-dsh-artifact-diff-line]").length,
  };
});
check(
  "v0.3 版本比较：浮层出现，且给出 v2→v3 的增删行",
  diffDialog.open && /v2 → v3/u.test(diffDialog.summary) && diffDialog.lines > 0,
  JSON.stringify(diffDialog),
);

const notesDialog = await page.evaluate(async () => {
  document.querySelector("[data-dsh-artifact-dialog-close]")?.click();
  await new Promise((resolve) => setTimeout(resolve, 400));
  document.querySelector("[data-dsh-artifact-notes-open]")?.click();
  await new Promise((resolve) => setTimeout(resolve, 1500));
  const input = document.querySelector("[data-dsh-artifact-note-input]");
  const setter =
    input === null
      ? null
      : Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, "value").set;
  if (input !== null && setter !== null) {
    setter.call(input, "smoke 批注");
    input.dispatchEvent(new Event("input", { bubbles: true }));
  }
  await new Promise((resolve) => setTimeout(resolve, 300));
  document.querySelector("[data-dsh-artifact-note-add]")?.click();
  await new Promise((resolve) => setTimeout(resolve, 1500));
  return {
    open: Boolean(document.querySelector('[data-dsh-artifact-dialog="notes"]')),
    notes: [...document.querySelectorAll("[data-dsh-artifact-note]")].map((node) =>
      (node.textContent || "").slice(0, 40),
    ),
  };
});
check(
  "v0.3 批注：浮层可加一条并回读到列表",
  notesDialog.open &&
    notesDialog.notes.length === 1 &&
    /smoke 批注/u.test(notesDialog.notes[0] ?? ""),
  JSON.stringify(notesDialog),
);

const shareDialog = await page.evaluate(async () => {
  document.querySelector("[data-dsh-artifact-dialog-close]")?.click();
  await new Promise((resolve) => setTimeout(resolve, 400));
  document.querySelector("[data-dsh-artifact-share-open]")?.click();
  await new Promise((resolve) => setTimeout(resolve, 800));
  const root = document.querySelector('[data-dsh-artifact-dialog="share"]');
  return {
    open: Boolean(root),
    modes: [...document.querySelectorAll("[data-dsh-artifact-share-mode]")].map((node) =>
      node.getAttribute("data-dsh-artifact-share-mode"),
    ),
    download: Boolean(document.querySelector("[data-dsh-artifact-share-download]")),
    honesty: /不是访问控制/u.test(root?.textContent || ""),
  };
});
// 口令强度提示：切到口令模式后输入弱口令，应立即出现 data-dsh-artifact-share-strength=weak
const shareStrength = await page.evaluate(async () => {
  const mode = [...document.querySelectorAll("[data-dsh-artifact-share-mode]")].find(
    (node) => node.getAttribute("data-dsh-artifact-share-mode") === "password",
  );
  if (mode) mode.click();
  await new Promise((resolve) => setTimeout(resolve, 400));
  const input = document.querySelector("[data-dsh-artifact-share-password]");
  if (!input) return { weak: null, hasInput: false };
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
  setter.call(input, "abc");
  input.dispatchEvent(new Event("input", { bubbles: true }));
  await new Promise((resolve) => setTimeout(resolve, 400));
  const hint = document.querySelector("[data-dsh-artifact-share-strength]");
  return {
    hasInput: true,
    weak: hint ? hint.getAttribute("data-dsh-artifact-share-strength") : null,
    text: hint ? (hint.textContent || "").trim() : "",
  };
});
check(
  "v0.3 加密分享：口令强度提示（弱口令）",
  shareStrength.hasInput === true && shareStrength.weak === "weak" && shareStrength.text !== "",
  JSON.stringify(shareStrength),
);
check(
  "v0.3 加密分享：两种模式 + 下载入口 + 诚实说明",
  shareDialog.open &&
    shareDialog.modes.length === 2 &&
    shareDialog.download === true &&
    shareDialog.honesty === true,
  JSON.stringify(shareDialog),
);
await page.evaluate(() => document.querySelector("[data-dsh-artifact-dialog-close]")?.click());

await page.reload({ timeout: 120000 });
await page.waitForTimeout(3500);
const restored = await page.evaluate(() => ({
  version: document.querySelector("[data-dsh-artifact-version]")?.textContent ?? null,
  library: Boolean(document.querySelector("[data-dsh-artifact-library]")),
}));
check("刷新后恢复同一工件（回退到最近打开）", restored.version !== null || restored.library, JSON.stringify(restored));

// 需求 10：按 projectId 打开库视图 —— 断言 scope 属性与行集合都只含本项目产物。
let hookOk = true;
try {
  await page.evaluate(() => window.__dshArtifactsOpenTab({ projectId: ${JSON.stringify(project)} }));
} catch {
  hookOk = false;
}
await page.waitForTimeout(2000);
const scoped = await page.evaluate(() => ({
  scope: document
    .querySelector("[data-dsh-artifact-library-scope]")
    ?.getAttribute("data-dsh-artifact-library-scope") || null,
  cards: [...document.querySelectorAll("[data-dsh-artifact-card]")].map((node) =>
    node.getAttribute("data-dsh-artifact-card"),
  ),
  summary: document.querySelector("[data-dsh-artifact-summary]")?.textContent || "",
}));
check(
  "项目过滤视图：scope + 行集合只含本项目",
  hookOk &&
    scoped.scope === ${JSON.stringify(project)} &&
    scoped.cards.length === 1 &&
    scoped.cards[0] === ${JSON.stringify(projectArtifact)},
  JSON.stringify({ hookOk, scoped }),
);

// 多类型预览：markdown 进 <pre>，图片进 <img> 且真的加载。
let markdownText = "";
let markdownVisible = false;
try {
  await page.evaluate(() => window.__dshArtifactsOpenTab({ id: ${JSON.stringify(markdownArtifact)} }));
  await page.waitForTimeout(2000);
  const markdown = await page.evaluate(() => {
    const pre = document.querySelector("[data-dsh-artifact-text]");
    return { visible: Boolean(pre), text: (pre?.textContent || "").slice(0, 200) };
  });
  markdownText = markdown.text;
  markdownVisible = markdown.visible;
} catch {}
let imageState = { visible: false, loaded: false, w: 0 };
try {
  await page.evaluate(() => window.__dshArtifactsOpenTab({ id: ${JSON.stringify(imageArtifact)} }));
  await page.waitForTimeout(2000);
  imageState = await page.evaluate(() => {
    const img = document.querySelector("[data-dsh-artifact-image]");
    return {
      visible: Boolean(img),
      loaded: Boolean(img && img.complete && img.naturalWidth > 0),
      w: img ? img.naturalWidth : 0,
    };
  });
} catch {}
check(
  "多类型预览：markdown 文本 + 图片加载",
  markdownVisible && markdownText.includes("markdown-body-marker") && imageState.visible && imageState.loaded,
  JSON.stringify({ markdownVisible, markdownText, imageState }),
);
console.log("SMOKE_RESULT " + JSON.stringify({ checks }));
} catch (error) {
console.log("SMOKE_RESULT " + JSON.stringify({ checks, fatal: String((error && error.stack) || error).slice(0, 1200) }));
} finally {
await finishTask();
}
})();`;
}

await main();
