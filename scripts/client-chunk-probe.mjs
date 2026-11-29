#!/usr/bin/env node
// @ts-check
// 用法：
//   node scripts/client-chunk-probe.mjs --plugin projects          # 检查**已有** chunk 能否加载
//   node scripts/client-chunk-probe.mjs --plugin projects --inject # 临时注入一个探针 chunk 再验（不动仓库源码）
//   node scripts/client-chunk-probe.mjs --plugin btw --keep        # 保留临时目录便于排查
//
// 作用：验证「client 半拆成多个文件」这条路在当前宿主上真的通——即在**临时 DSH_HOME**里
// 装一份打包产物、启动真实宿主、用浏览器打开页面，读 `window.__dshChunkProbe`。
//
// 为什么需要这个工具：`packages/*/lib/client.js` 有 2k–19k 行，ARCH006 又只许变小。
// 拆分方案依赖宿主支持「包内动态 chunk」（`require.async("./client.<name>.js")`，
// 见 docs/runtime/0.2.2-rc.5.md §24）——但那是**读源码**得出的结论，发布链路、加载时序、
// 缓存语义都得真机验。2026-11-30 用它验过 btw 与 projects。
//
// 约定（宿主侧硬约束，见 runtime §24）：
//   - chunk 文件名必须匹配 /^client\.[A-Za-z0-9][A-Za-z0-9._-]*\.js$/；
//   - chunk 只能取自**同一个包**；
//   - chunk 自己必须 `window.__ModuleLoader__.load({ id: "<ownerId>/<fileName>", factory })` 注册。
import { execFile, spawn } from "node:child_process";
import {
  cp,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";

import { sleep } from "./lib/async-utils.mjs";
import { parseBootUrl } from "./lib/host-boot.mjs";
import { prepareSmokeProfile } from "./lib/smoke-profile.mjs";
import { seedTestWorkspace } from "./lib/workspace-register.mjs";

const exec = promisify(execFile);
const REPO = resolve(import.meta.dirname, "..");
const CHUNK_NAME = /^client\.[A-Za-z0-9][A-Za-z0-9._-]*\.js$/u;

/** @param {string[]} argv @returns {{ plugin: string, inject: boolean, keep: boolean }} */
function parseArgs(argv) {
  const at = argv.indexOf("--plugin");
  const plugin = at >= 0 ? String(argv[at + 1] ?? "") : "";
  if (plugin === "") {
    console.error("用法：node scripts/client-chunk-probe.mjs --plugin <包名> [--inject] [--keep]");
    process.exit(2);
  }
  return { plugin, inject: argv.includes("--inject"), keep: argv.includes("--keep") };
}

/** @param {string} cmd @param {string[]} args @param {any} [opts] */
async function run(cmd, args, opts = {}) {
  try {
    const out = await exec(cmd, args, { maxBuffer: 32 * 1024 * 1024, ...opts });
    return { code: 0, stdout: String(out.stdout ?? ""), stderr: String(out.stderr ?? "") };
  } catch (error) {
    const failed = /** @type {any} */ (error);
    return {
      code: Number(failed?.code ?? 1),
      stdout: String(failed?.stdout ?? ""),
      stderr: String(failed?.stderr ?? String(error)),
    };
  }
}

const { plugin, inject, keep } = parseArgs(process.argv.slice(2));
const pkgDir = join(REPO, "packages", plugin);
const pkg = JSON.parse(await readFile(join(pkgDir, "package.json"), "utf8"));
const ownerId = String(pkg.name);
const clientPath = join(pkgDir, "lib", "client.js");
const clientSource = await readFile(clientPath, "utf8");

// —— 1) 找已有 chunk；没有就按需注入一个探针 ——
const libEntries = await readdir(join(pkgDir, "lib"));
const existing = libEntries.filter((name) => CHUNK_NAME.test(name));
/** @type {string[]} */
let chunks = [...existing];
let injected = false;
if (chunks.length === 0) {
  if (!inject) {
    console.error(
      `SKIP ${plugin}: lib/ 下没有 client.<name>.js chunk（加 --inject 可以临时注入一个探针来验证链路）`,
    );
    process.exit(0);
  }
  chunks = ["client.probe.js"];
  injected = true;
}
// 每个 chunk 都必须被 client.js 的 require.async 显式请求（否则永远不会加载）。
// 注入的探针由本脚本自己加那条调用，所以只检查仓库里**已有**的 chunk。
const missingRefs = existing.filter((name) => !clientSource.includes(`"./${name}"`));
if (missingRefs.length > 0) {
  console.error(
    `FAIL ${plugin}: 这些 chunk 没有被 require.async 请求过：${missingRefs.join(", ")}` +
      "（chunk 不是自动加载的，必须在 client.js 里 require.async）",
  );
  process.exit(1);
}

// —— 2) 准备临时包目录（--inject 时注入探针）——
const work = await mkdtemp(join(tmpdir(), `chunk-probe-${plugin}-`));
const packDir = join(work, "pkg");
await cp(pkgDir, packDir, {
  recursive: true,
  filter: (src) => !src.includes("node_modules") && !src.endsWith(".tgz"),
});
let probeSource = "";
if (injected) {
  const probe = `
    // —— client-chunk-probe 注入的探针（只在临时目录里存在）——
    try {
      require.async("./client.probe.js").then(
        function (mod) {
          window.__dshChunkProbe = { plugin: ${JSON.stringify(plugin)}, loaded: true,
            value: typeof mod?.probe === "function" ? mod.probe() : "no-probe" };
        },
        function (error) {
          window.__dshChunkProbe = { plugin: ${JSON.stringify(plugin)}, loaded: false,
            error: String((error && error.message) || error).slice(0, 300) };
        },
      );
    } catch (error) {
      window.__dshChunkProbe = { plugin: ${JSON.stringify(plugin)}, loaded: false, error: String(error) };
    }
`;
  const anchor = "  factory(require) {\n";
  const at = clientSource.indexOf(anchor);
  if (at < 0) {
    console.error(`FAIL ${plugin}: client.js 里找不到 "factory(require) {"，无法注入探针`);
    process.exit(1);
  }
  const patched =
    clientSource.slice(0, at + anchor.length) + probe + clientSource.slice(at + anchor.length);
  await writeFile(join(packDir, "lib", "client.js"), patched.replace("@ts-check", "@ts-nocheck"));
  probeSource = `window.__ModuleLoader__.load({
  id: ${JSON.stringify(ownerId)} + "/client.probe.js",
  factory(require) {
    return { probe: function () { return "chunk-ok:" + typeof require; } };
  },
});
`;
  await writeFile(join(packDir, "lib", "client.probe.js"), probeSource);
}

// —— 3) 临时 DSH_HOME + 复制 desktop profile，装打包产物 ——
const home = join(work, "home");
const profileName = `${plugin.slice(0, 8)}chunk`;
const profile = join(home, "profiles", profileName);
await prepareSmokeProfile({
  profileDir: profile,
  realProfileDir: join(process.env.HOME ?? "", ".dsh", "profiles", "desktop"),
  profileName,
});
const workspaceRaw = join(work, "workspace");
await mkdir(workspaceRaw, { recursive: true });
// 必须用 realpath：macOS 上 /var 是 /private/var 的符号链接，存原始路径会让宿主认不出这个工作区（真机踩过）。
const workspace = await realpath(workspaceRaw);
await seedTestWorkspace({
  home,
  workspaceId: "99999999-8888-4777-8666-555555555555",
  workspacePath: workspace,
  workspaceTitle: "chunk-probe",
});
const env = { ...process.env, DSH_HOME: home };
const packed = await run("pnpm", ["pack", "--pack-destination", work], { cwd: packDir });
if (packed.code !== 0) {
  console.error(`FAIL ${plugin}: pnpm pack 失败：${packed.stderr.slice(-400)}`);
  process.exit(1);
}
const tgz = (await readdir(work)).find((name) => name.endsWith(".tgz"));
if (tgz === undefined) {
  console.error(`FAIL ${plugin}: pnpm pack 没有产出 tgz`);
  process.exit(1);
}
await run("dsh", ["plugin", "--profile", profileName, "install"], { env });
const added = await run("dsh", ["plugin", "--profile", profileName, "add", join(work, tgz)], {
  env,
});
if (added.code !== 0) {
  console.error(`FAIL ${plugin}: dsh plugin add 失败：${added.stderr.slice(-400)}`);
  process.exit(1);
}

// —— 4) 起真实宿主，用浏览器读探针 ——
let stdout = "";
const host = spawn("dsh", ["--profile", profileName, "--port", "0", "--no-open"], {
  env,
  cwd: workspace,
  stdio: ["ignore", "pipe", "pipe"],
});
host.stdout?.on("data", (chunk) => {
  stdout += String(chunk);
});
host.stderr?.on("data", (chunk) => {
  stdout += String(chunk);
});
/** @type {{ port: number, token: string } | undefined} */
let boot;
for (let i = 0; i < 120; i += 1) {
  await sleep(500);
  boot = parseBootUrl(stdout) ?? undefined;
  if (boot !== undefined) break;
}
if (boot === undefined) {
  host.kill("SIGTERM");
  console.error(`FAIL ${plugin}: 宿主没有打印带 token 的 URL：${stdout.slice(-400)}`);
  process.exit(1);
}

const url = `http://127.0.0.1:${boot.port}/?token=${boot.token}`;
const ego = spawn("ego-browser", ["nodejs"], { stdio: ["pipe", "pipe", "pipe"] });
let out = "";
let err = "";
ego.stdout.on("data", (chunk) => {
  out += String(chunk);
});
ego.stderr.on("data", (chunk) => {
  err += String(chunk);
});
ego.stdin.write(`
const url = ${JSON.stringify(url)};
let task = null;
let page = null;
try {
  task = await taskSpace("dsh client chunk probe");
  page = (await task.pages())[0] ?? (await task.newPage());
  await page.goto(url, { waitUntil: "domcontentloaded" });
  await page.waitForTimeout(5000);
  const probe = await page.evaluate(() => window.__dshChunkProbe ?? null);
  const chunks = await page.evaluate(() => window.__dshClientChunks ?? null);
  console.log("PROBE:" + JSON.stringify({ probe, chunks }));
} catch (error) {
  console.log("PROBE:" + JSON.stringify({ error: String((error && error.message) || error) }));
} finally {
  if (task) await task.close().catch(() => {});
}
`);
ego.stdin.end();
await new Promise((done) => ego.on("close", done));
host.kill("SIGTERM");
await sleep(500);

const text = out + err;
const at = text.indexOf("PROBE:");
if (at < 0) {
  console.error(`FAIL ${plugin}: 浏览器没有返回探针结果：${text.slice(-600)}`);
  process.exit(1);
}
const result = JSON.parse(text.slice(at + "PROBE:".length).split("\n")[0]);
// 两种证据：注入探针的返回值，或 client.js 自己在 `window.__dshClientChunks` 里记的就绪状态
// （ADR 0030 约定的诊断全局）。任一成立即通过；都没有就是真的没加载。
const probeOk = result?.probe?.loaded === true;
const diagnostics = result?.chunks;
const chunksOk =
  diagnostics !== null &&
  typeof diagnostics === "object" &&
  Object.values(diagnostics).every((value) => value === true);
if (!probeOk && !chunksOk) {
  console.error(`FAIL ${plugin}: chunk 没有加载成功 → ${JSON.stringify(result)}`);
  process.exit(1);
}
console.log(
  `PASS ${plugin}: ${probeOk ? `探针 ${result.probe.value}` : `chunks ${JSON.stringify(diagnostics)}`}`,
);
const leftovers = await (async () => {
  try {
    await stat(work);
    return true;
  } catch {
    return false;
  }
})();
if (leftovers && !keep) await rm(work, { recursive: true, force: true });
else if (keep) console.log(`临时目录保留：${work}`);
