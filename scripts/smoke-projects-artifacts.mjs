#!/usr/bin/env node
// @ts-check
// projects + artifacts 联动冒烟：产物查看器（AUD-04）。
//
// 为什么单独一条：`smoke:projects` 的默认 profile 只装 projects，用来验证
// “没装 dsh-artifacts”的降级路径；查看器只有在 artifacts 已装且项目里真有产物时才存在。
// 两条路径互斥，所以分别用独立、确定的 profile 运行，不再依赖现场数据去 SKIP。
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { createArtifactStore } from "../packages/artifacts/lib/store.js";
import { ProjectStore } from "../packages/projects/lib/store.js";
import { AUTH_BOOTSTRAP_SOURCE } from "./lib/browser-helpers.mjs";
import { reportBrowserFailureHint, reportFailureScene } from "./lib/smoke-failure.mjs";
import { hasCommand, runEgoBrowser, startDshHost } from "./lib/smoke-harness.mjs";
import { prepareSmokeProfile } from "./lib/smoke-profile.mjs";
import { fail } from "./lib/smoke-report.mjs";
import { seedTestWorkspace } from "./lib/workspace-register.mjs";

const exec = promisify(execFile);
const REPO = resolve(import.meta.dirname, "..");
const PROFILE = "web";
const PROJECT_NAME = "projects-artifacts-smoke";
const ARTIFACT_MARKER = "projects-artifact-viewer-smoke";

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
 * @param {string} projectName
 * @param {string} marker
 * @param {string} spaceName
 * @returns {string}
 */
export function browserScript(url, projectName, marker, spaceName) {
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
  const nav = await gotoWithAuthCookie(${JSON.stringify(url)});
  check("带 token 入口可认证并跳转", Boolean(nav));
  await page.waitForSelector("button[aria-label='项目'], button[aria-label='Projects']", { timeout: 40000 });
  // 首启预览提醒：先按对话框默认主按钮关闭，避免后面的入口被 modal 遮住。
  await page.evaluate(() => {
    const dialog = document.querySelector("[role=dialog], dialog");
    if (!dialog) return;
    const primary = dialog.querySelector("[data-modal-autofocus]") || [...dialog.querySelectorAll("button")].pop();
    primary?.click();
  });
  await page.evaluate(() => {
    const label = document.querySelector("button[aria-label='项目']") || document.querySelector("button[aria-label='Projects']");
    const icon = document.querySelector("[data-projects-nav-icon]");
    (label || icon?.closest("button, [role=button], a") || icon)?.click();
  });
  const panel = await waitFor(() => page.evaluate(() => Boolean(document.querySelector("[data-projects-panel]"))));
  check("项目面板已打开", panel === true);
  await page.waitForTimeout(1200);
  await page.evaluate(() => document.querySelector("[data-projects-firstrun-cta]")?.click());
  await page.waitForTimeout(600);
  const rowInfo = await waitFor(() => page.evaluate((name) => {
    const rows = [...document.querySelectorAll("[data-projects-row]")];
    const hit = rows.find((row) => (row.textContent || "").includes(name));
    if (!hit) return null;
    hit.click();
    return { rows: rows.length, text: (hit.textContent || "").slice(0, 120) };
  }, ${JSON.stringify(projectName)}));
  check("播种的项目出现在列表且能点开", Boolean(rowInfo));
  const libraryButton = await waitFor(() => page.evaluate(() => {
    const button = document.querySelector("[data-projects-library-open]");
    if (!button) return false;
    button.click();
    return true;
  }));
  check("详情页有 Library 入口", libraryButton === true);
  const card = await waitFor(() => page.evaluate(() => {
    const node = [...document.querySelectorAll("[data-projects-artifact-card]")][0];
    if (!node) return null;
    return {
      count: document.querySelectorAll("[data-projects-artifact-card]").length,
      text: (node.textContent || "").slice(0, 160),
      available: document.querySelector("[data-projects-library]")?.getAttribute("data-projects-library-artifacts-available") || "",
    };
  }), 20000);
  check("Library 报告 artifacts 可用并渲染真实产物卡", Boolean(card) && card.available === "true" && card.count >= 1, JSON.stringify(card));
  await page.evaluate(() => document.querySelector("[data-projects-artifact-card] [data-projects-artifact-view]")?.click());
  const body = await waitFor(() => page.evaluate(() => {
    const node = document.querySelector("[data-projects-artifact-body]");
    return node && node.children.length > 0 ? { blocks: node.children.length, text: (node.innerText || node.textContent || "").slice(0, 300) } : null;
  }), 15000);
  await waitFor(() => page.evaluate(() => {
    const node = document.querySelector("[data-projects-artifact-dialog]");
    const close = document.querySelector("[data-projects-artifact-viewer-close]");
    return Boolean(node && close && document.activeElement === close);
  }), 5000);
  const dialog = await page.evaluate(() => {
    const node = document.querySelector("[data-projects-artifact-dialog]");
    const close = document.querySelector("[data-projects-artifact-viewer-close]");
    return {
      dialog: Boolean(node),
      role: node?.getAttribute("role") || "",
      modal: node?.getAttribute("aria-modal") || "",
      labelledby: node?.getAttribute("aria-labelledby") || "",
      title: document.getElementById("projects-artifact-title")?.textContent || "",
      close: Boolean(close),
      autofocus: close?.getAttribute("data-modal-autofocus") === "",
      focusInside: Boolean(node && close && document.activeElement === close),
    };
  });
  check("产物查看器有 dialog 语义且标题已本地化渲染", dialog.dialog && dialog.role === "dialog" && dialog.modal === "true" && dialog.labelledby === "projects-artifact-title" && dialog.title !== "", JSON.stringify(dialog));
  check("产物正文渲染真实 Markdown 内容块", Boolean(body) && body.blocks > 0 && body.text.includes(${JSON.stringify(marker)}), JSON.stringify(body));
  check("产物查看器打开后焦点在关闭按钮", dialog.close && dialog.autofocus && dialog.focusInside, JSON.stringify(dialog));
  await page.keyboard.press("Escape");
  const closed = await waitFor(() => page.evaluate(() => !document.querySelector("[data-projects-artifact-viewer]")), 8000);
  check("按 Esc 关闭产物查看器", closed === true);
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
  const work = await mkdtemp(join(tmpdir(), "dsh-smoke-projects-artifacts-"));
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
      workspaceId: "11111111-2222-4333-8444-666666666666",
      workspacePath: workspaceDir,
      workspaceTitle: "projects-artifacts-smoke",
      realHome,
    });
    const store = new ProjectStore({ root: join(home, "projects") }).load();
    const project = store.createProject(PROJECT_NAME);
    store.save();
    const artifacts = createArtifactStore({ root: home });
    await artifacts.create({
      title: "Smoke report",
      kind: "markdown",
      content: `# Smoke report\n\n${ARTIFACT_MARKER}\n`,
      projectId: project.id,
    });
    for (const [pkgDir, label] of [
      [join(REPO, "packages", "projects"), "projects"],
      [join(REPO, "packages", "artifacts"), "artifacts"],
    ]) {
      const packed = await run("pnpm", ["pack", "--pack-destination", work], { cwd: pkgDir });
      const tgz = (await readdir(work))
        .filter((name) => name.endsWith(".tgz"))
        .sort()
        .reverse()
        .find((name) =>
          label === "projects" ? name.includes("dsh-projects-") : name.includes("dsh-artifacts-"),
        );
      if (!tgz) {
        if (packed.stderr) console.error(packed.stderr.slice(0, 400));
        throw new Error(`pnpm pack 没有产出 ${label} 的 tgz`);
      }
      // 两个包的 tarball 名字前缀不同，分别安装。
      const add = await run("dsh", ["plugin", "--profile", PROFILE, "add", join(work, tgz)], {
        env: { ...process.env, DSH_HOME: home },
      });
      if (add.stderr && /error/iu.test(add.stderr))
        throw new Error(`安装 ${label} 失败：${add.stderr.slice(0, 400)}`);
    }
    const started = await startDshHost({ home, profile: PROFILE, logPath, timeoutMs: 120_000 });
    host = started.host;
    const url = `http://127.0.0.1:${started.boot.port}/?token=${started.boot.token}`;
    const space = `smoke projects artifacts ${Date.now()}`;
    const script = browserScript(url, PROJECT_NAME, ARTIFACT_MARKER, space);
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
