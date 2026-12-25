#!/usr/bin/env node
// @ts-check
// casefile 面板的浏览器级确定性冒烟：空态与项目详情/危险操作两种数据状态。
//
// 桌面只读回归跑在已有 profile 上，只能覆盖其中一种状态；这里用临时 home 从空态开始，
// 通过 casefile Remote 建一个项目，再验证项目行、危险操作 dry-run 与取消。
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { AUTH_BOOTSTRAP_SOURCE } from "./lib/browser-helpers.mjs";
import { reportBrowserFailureHint, reportFailureScene } from "./lib/smoke-failure.mjs";
import { hasCommand, runEgoBrowser, startDshHost } from "./lib/smoke-harness.mjs";
import { prepareSmokeProfile } from "./lib/smoke-profile.mjs";
import { fail } from "./lib/smoke-report.mjs";
import { seedTestWorkspace } from "./lib/workspace-register.mjs";

const exec = promisify(execFile);
const REPO = resolve(import.meta.dirname, "..");
const PKG_DIR = join(REPO, "packages", "casefile");
const PROFILE = "web";
const PROJECT_TITLE = "UI Smoke Case";

/**
 * @param {string} cmd
 * @param {string[]} args
 * @param {any} [opts]
 * @returns {Promise<{ stdout: string, stderr: string }>}
 */
async function run(cmd, args, opts = {}) {
  try {
    const result = await exec(cmd, args, { maxBuffer: 32 * 1024 * 1024, ...opts });
    return { stdout: String(result.stdout ?? ""), stderr: String(result.stderr ?? "") };
  } catch (error) {
    const failed = /** @type {any} */ (error);
    return { stdout: String(failed?.stdout ?? ""), stderr: String(failed?.stderr ?? "") };
  }
}

/**
 * @param {string} url
 * @param {string} spaceName
 * @returns {string}
 */
export function browserScript(url, spaceName) {
  return `(async () => {
const checks = [];
const check = (name, ok, detail) => checks.push({ name, ok: Boolean(ok), detail: detail === undefined ? "" : String(detail) });
let task = null;
let taskFinished = false;
const finishTask = async () => {
  if (taskFinished) return;
  taskFinished = true;
  await task?.finish({ keep: [] }).catch(() => {});
};
const waitFor = async (fn, timeout = 15000) => {
  const start = Date.now();
  for (;;) {
    let value = null;
    try { value = await fn(); } catch { value = null; }
    if (value) return value;
    if (Date.now() - start > timeout) return null;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
};
try {
  task = await taskSpace(${JSON.stringify(spaceName)});
  const page = (await task.pages())[0] ?? (await task.newPage());
  ${AUTH_BOOTSTRAP_SOURCE}
  await gotoWithAuthCookie(${JSON.stringify(url)});
  const openCasefile = async () => {
    const deadline = Date.now() + 20000;
    let lastClick = 0;
    while (Date.now() < deadline) {
      if (await page.evaluate(() => Boolean(document.querySelector("[data-casefile-page]")))) return true;
      if (Date.now() - lastClick >= 1200) {
        await page.evaluate(() => {
          const dialog = document.querySelector("[role=dialog], dialog");
          if (dialog) {
            const primary = dialog.querySelector("[data-modal-autofocus]") || [...dialog.querySelectorAll("button")].pop();
            primary?.click();
          }
          const buttons = [...document.querySelectorAll("button, [role=button]")];
          const hit = buttons.find((button) => /^(案卷|Casefile)$/iu.test((button.getAttribute("aria-label") || "").trim()) || /^(案卷|Casefile)$/iu.test((button.textContent || "").trim()));
          hit?.click();
        });
        lastClick = Date.now();
      }
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
    return false;
  };
  const openedEmpty = await openCasefile();
  check("案卷面板打开（空项目）", openedEmpty === true);
  const empty = await waitFor(() => page.evaluate(() => {
    const node = document.querySelector('[data-casefile-empty="projects"]');
    if (!node) return null;
    return {
      text: node.innerText || node.textContent || "",
      advanced: Boolean(node.querySelector("details[data-casefile-advanced]")),
      rows: document.querySelectorAll("[data-casefile-project-row]").length,
      danger: Boolean(document.querySelector("[data-casefile-danger]")),
    };
  }));
  check(
    "空态直接教第一步，工具名收进高级折叠，不渲染项目行或危险操作",
    Boolean(empty) &&
      /第一步|first step/iu.test(empty.text) &&
      empty.advanced === true &&
      empty.rows === 0 &&
      empty.danger === false,
    JSON.stringify(empty),
  );
  const created = await page.fetch("/api/casefile/createProject", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      type: "client-request",
      rpcId: "casefile-ui-create",
      method: "casefile/createProject",
      payload: {
        args: {
          input: {
            title: ${JSON.stringify(PROJECT_TITLE)},
            target: { kind: "web", ref: "http://127.0.0.1:9/ui-smoke" },
            authTier: "research",
            scope: "selected",
          },
        },
      },
    }),
  });
  let createOk = false;
  try {
    createOk = JSON.parse(created.body)?.result?.ok === true;
  } catch {
    createOk = false;
  }
  check("通过 casefile Remote 播种项目成功", createOk, String(created.body || "").slice(0, 300));
  await page.reload();
  await page.waitForTimeout(2500);
  const openedProject = await openCasefile();
  check("案卷面板打开（有项目）", openedProject === true);
  const rowState = await waitFor(() => page.evaluate(() => {
    const rows = [...document.querySelectorAll("[data-casefile-project-row]")];
    const row = rows.find((node) => (node.textContent || "").includes(${JSON.stringify(PROJECT_TITLE)}));
    if (!row) return null;
    row.click();
    return {
      rows: rows.length,
      text: (row.textContent || "").slice(0, 120),
      empty: Boolean(document.querySelector('[data-casefile-empty="projects"]')),
    };
  }));
  check(
    "有项目时渲染项目行并隐藏空态",
    Boolean(rowState) && rowState.rows >= 1 && rowState.empty === false,
    JSON.stringify(rowState),
  );
  const danger = await waitFor(() => page.evaluate(() => {
    const node = document.querySelector("[data-casefile-danger]");
    return node ? { open: node.open === true } : null;
  }), 10000);
  check("详情页有默认收起的危险操作区", Boolean(danger) && danger.open === false, JSON.stringify(danger));
  await page.evaluate(() => {
    const node = document.querySelector("[data-casefile-danger]");
    if (!node) return;
    if (node.open !== true) {
      node.open = true;
      node.dispatchEvent(new Event("toggle", { bubbles: true }));
    }
  });
  const clickedDrop = await page.evaluate(() => {
    const scope = document.querySelector("[data-casefile-danger]");
    if (!scope) return false;
    const hit = [...scope.querySelectorAll("button, [role=button], a")].find((node) =>
      /移入回收站|Move to trash/iu.test((node.textContent || "").trim()),
    );
    hit?.click();
    return Boolean(hit);
  });
  const preview = await waitFor(() => page.evaluate(() => {
    const node = document.querySelector("[data-casefile-drop-preview]");
    return node ? (node.innerText || node.textContent || "") : null;
  }), 6000);
  check(
    "危险操作先展示可恢复的影响面（dry-run）",
    clickedDrop === true && Boolean(preview) && /恢复|restore|recover/iu.test(preview),
    String(preview || "").slice(0, 200),
  );
  const cancelled = await page.evaluate(() => {
    const scope = document.querySelector("[data-casefile-drop-preview]");
    if (!scope) return false;
    const hit = [...scope.querySelectorAll("button, [role=button], a")].find((node) =>
      /^(取消|Cancel)$/iu.test((node.textContent || "").trim()),
    );
    hit?.click();
    return Boolean(hit);
  });
  const closed = await waitFor(
    () => page.evaluate(() => !document.querySelector("[data-casefile-drop-preview]")),
    5000,
  );
  check("取消影响面后不执行 drop", cancelled === true && closed === true);
} catch (error) {
  checks.push({ name: "浏览器脚本异常（未预期）", ok: false, detail: String(error && error.stack || error).slice(0, 1200) });
} finally {
  await finishTask();
}
console.log("SMOKE_RESULT " + JSON.stringify({ checks }));
})();`;
}

const main = async () => {
  const missing = [];
  for (const cmd of ["dsh", "ego-browser", "pnpm"]) if (!(await hasCommand(cmd))) missing.push(cmd);
  if (missing.length > 0) {
    console.log(`SKIP 缺少依赖：${missing.join("、")}`);
    console.log("0 PASS / 1 SKIP / 0 FAIL");
    return;
  }
  const work = await mkdtemp(join(tmpdir(), "dsh-smoke-casefile-ui-"));
  const home = join(work, "home");
  const profile = join(home, "profiles", PROFILE);
  const logPath = join(work, "host.log");
  let host;
  let ok = false;
  try {
    await mkdir(home, { recursive: true });
    const realHome = process.env.HOME ?? "";
    await prepareSmokeProfile({
      profileDir: profile,
      realProfileDir: join(realHome, ".dsh", "profiles", "desktop"),
      profileName: PROFILE,
    });
    const workspaceDir = join(work, "workspace");
    await mkdir(workspaceDir, { recursive: true });
    await writeFile(join(workspaceDir, "seed.txt"), "seed\n", "utf8");
    await seedTestWorkspace({
      home,
      workspaceId: "11111111-2222-4333-8444-777777777777",
      workspacePath: workspaceDir,
      workspaceTitle: "casefile-ui-smoke",
      realHome,
    });
    const packed = await run("pnpm", ["pack", "--pack-destination", work], { cwd: PKG_DIR });
    const tgz = (await readdir(work)).find((name) => name.includes("dsh-casefile-"));
    if (!tgz) {
      if (packed.stderr) console.error(packed.stderr.slice(0, 400));
      throw new Error("pnpm pack 没有产出 casefile 的 tgz");
    }
    await run("dsh", ["plugin", "--profile", PROFILE, "add", join(work, tgz)], {
      env: { ...process.env, DSH_HOME: home },
    });
    const started = await startDshHost({ home, profile: PROFILE, logPath, timeoutMs: 120_000 });
    host = started.host;
    const url = `http://127.0.0.1:${started.boot.port}/?token=${started.boot.token}`;
    const space = `smoke casefile ui ${Date.now()}`;
    const script = browserScript(url, space);
    const scriptPath = join(work, "browser.mjs");
    await writeFile(scriptPath, script);
    const { resultJson } = await runEgoBrowser({
      script,
      scriptPath,
      timeoutMs: 240_000,
      spaceHint: space,
    });
    if (resultJson === null) {
      reportBrowserFailureHint();
      throw new Error("浏览器脚本没有返回结果");
    }
    const parsed = JSON.parse(resultJson);
    const checks = parsed.checks ?? [];
    let failed = 0;
    for (const item of checks) {
      if (item.ok === true) console.log(`PASS ${item.name}`);
      else {
        failed += 1;
        console.log(`FAIL ${item.name} :: ${item.detail}`);
      }
    }
    console.log(`${checks.length - failed} PASS / 0 SKIP / ${failed} FAIL`);
    ok = checks.length > 0 && failed === 0;
    if (!ok) process.exitCode = 1;
  } catch (error) {
    fail(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  } finally {
    try {
      host?.kill("SIGTERM");
    } catch {
      /* ignore */
    }
    if (!ok) await reportFailureScene(logPath);
    if (process.env.SMOKE_KEEP === "1" || !ok) console.log(`# 临时目录：${work}`);
    else await rm(work, { recursive: true, force: true });
  }
};

await main();
