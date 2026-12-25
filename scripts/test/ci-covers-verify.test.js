// @ts-check
// 契约：**`pnpm verify` 的每一个步骤，CI 里都必须真的跑**。
//
// 为什么：CI 不是一个 `pnpm verify`，而是把它的步骤抄了一遍（为了并行与缓存）。
// 于是一旦有人在 `verify` 里加一步（比如新的守卫脚本），CI **不会自动跟着跑**——
// 本地全绿、远端也全绿，但远端其实没检查那件事。这类漂移只有对表才能发现。
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { githubConfigBlocks } from "../lib/repo.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..", "..");

test("Dependabot 的 npm 开发依赖更新标题和提交能通过仓库 commitlint", () => {
  const updates = githubConfigBlocks(
    readFileSync(join(root, ".github", "dependabot.yml"), "utf8"),
  ).find((block) => block.startsWith("updates:\n"));
  const npm = updates
    ?.split(/^ {2}- package-ecosystem: /mu)
    .find((entry) => entry.startsWith("npm\n"));
  assert.ok(npm);
  const message = /^ {4}commit-message:\n((?: {6}.+\n?)+)/mu.exec(npm)?.[1];
  assert.ok(message);
  const prefix = /^ {6}prefix: ["']?([^"'\s]+)["']?$/mu.exec(message)?.[1];
  assert.ok(prefix);
  // #456 的实际标题。include: scope 会为开发依赖自动附加 (deps-dev)。
  const scope = /^ {6}include: ["']?scope["']?$/mu.test(message) ? "(deps-dev)" : "";
  const title = `${prefix}${scope}: bump the dev-tooling group with 5 updates`;
  const cli = join(root, "node_modules", "@commitlint", "cli");
  const { bin } = JSON.parse(readFileSync(join(cli, "package.json"), "utf8"));
  const result = spawnSync(process.execPath, [join(cli, bin.commitlint)], {
    cwd: root,
    input: title,
    encoding: "utf8",
  });
  assert.equal(result.status, 0, `${title}\n${result.stdout}${result.stderr}`);
});

/**
 * `verify` 里的步骤 → CI 里对应的命令片段。
 * 新增 verify 步骤时**必须**同时在这里补映射，否则本测试会红（这是故意的）。
 */

/**
 * 取 workflow 里**真正会执行**的命令行（`- run: xxx` 与 `run: |` 块），不含注释。
 *
 * 为什么不能直接 `ci.includes(...)`：把 `- run: pnpm test` 注释成 `# - run: pnpm test` 之后，
 * 子串依然在文件里，守卫会误判为「CI 覆盖了」。这是第 172 轮负向验证抓到的**假绿**。
 * @param {string} text
 * @returns {string}
 */
function executedCommands(text) {
  /** @type {string[]} */
  const out = [];
  let inBlock = false;
  for (const rawLine of text.split("\n")) {
    const line = rawLine.replace(/\s+$/u, "");
    if (inBlock) {
      if (/^\s*\S/u.test(line) && !/^\s*#/u.test(line)) {
        out.push(line.trim());
        continue;
      }
      inBlock = false;
    }
    const single = /^\s*-?\s*run:\s*(\S.*)$/u.exec(line);
    if (single !== null && !/^\s*#/u.test(line)) {
      out.push(single[1].trim());
      continue;
    }
    if (/^\s*-?\s*run:\s*[|>]\s*$/u.test(line) && !/^\s*#/u.test(line)) inBlock = true;
  }
  return out.join("\n");
}

const CI_EQUIVALENT = {
  // lint 在 CI 里用 `biome ci --error-on-warnings`：比本地 `biome check` 更严格（会拦 warning）。
  lint: "biome ci --error-on-warnings",
  typecheck: "pnpm typecheck",
  check: "pnpm check",
  "check:docs": "pnpm check:docs",
  "check:public": "pnpm check:public",
  test: "pnpm test",
};

test("package.json 的 verify 步骤都被 CI 覆盖", () => {
  const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
  const verify = String(pkg.scripts.verify);
  const steps = [...verify.matchAll(/pnpm ([a-z:]+)/gu)].map((match) => String(match[1]));
  assert.ok(steps.length >= 5, `verify 只有 ${steps.length} 步，解析可能失效`);
  const ci = readFileSync(join(root, ".github", "workflows", "ci.yml"), "utf8");
  const executed = executedCommands(ci);
  /** @type {string[]} */
  const problems = [];
  for (const step of steps) {
    const equivalent = CI_EQUIVALENT[step];
    if (equivalent === undefined) {
      problems.push(
        `verify 有 ${step}，但本测试的 CI_EQUIVALENT 里没有它的 CI 对应命令（请补映射并确认 CI 真的跑了）`,
      );
      continue;
    }
    if (!executed.includes(equivalent))
      problems.push(`verify 的 ${step} 在 CI 里找不到对应命令「${equivalent}」`);
  }
  assert.deepEqual(problems, [], problems.join("\n"));
});

test("CI_EQUIVALENT 的键不能比 verify 多（防止映射表腐烂）", () => {
  const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
  const verify = String(pkg.scripts.verify);
  const steps = new Set([...verify.matchAll(/pnpm ([a-z:]+)/gu)].map((match) => String(match[1])));
  const stale = Object.keys(CI_EQUIVALENT).filter((key) => !steps.has(key));
  assert.deepEqual(stale, [], `这些映射已无用（verify 里没有对应步骤）：${stale.join(", ")}`);
});

test("workflow 里调用的脚本与 pnpm 任务都真实存在", () => {
  // 反向漏检：`每个脚本都被引用` 已由 test-conventions 守住，但「workflow 引用了不存在的脚本」
  // 没人查。它平时不会红——直到 nightly / index / release 那个作业真的跑起来（那些不是每个 PR 都跑）。
  const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
  const scripts = new Set(Object.keys(pkg.scripts ?? {}));
  const builtinTasks = new Set([
    "install",
    "exec",
    "run",
    "dlx",
    "why",
    "list",
    "outdated",
    "pack",
    "publish",
  ]);
  const workflowsDir = join(root, ".github", "workflows");
  /** @type {string[]} */
  const problems = [];
  for (const name of readdirSync(workflowsDir)) {
    if (!name.endsWith(".yml") && !name.endsWith(".yaml")) continue;
    const text = readFileSync(join(workflowsDir, name), "utf8");
    for (const match of text.matchAll(/node (scripts\/[\w./-]+\.mjs)/gu)) {
      const rel = String(match[1]);
      if (!existsSync(join(root, rel))) problems.push(`${name}: 引用了不存在的脚本 ${rel}`);
    }
    for (const match of text.matchAll(/pnpm ([\w:-]+)/gu)) {
      const task = String(match[1]);
      if (builtinTasks.has(task) || scripts.has(task)) continue;
      problems.push(`${name}: pnpm ${task} 不是 package.json 里的任务`);
    }
  }
  assert.deepEqual(problems, [], problems.join("\n"));
});

test("门禁结构检查走 gate:all --dry-run（插件清单 SSOT，不再逐个手抄）", () => {
  const ci = readFileSync(join(root, ".github", "workflows", "ci.yml"), "utf8");
  const executed = executedCommands(ci);
  assert.ok(
    executed.includes("pnpm gate:all --dry-run"),
    "CI 必须调用 `pnpm gate:all --dry-run`（插件清单的唯一来源是 scripts/gate-all.mjs 的 RELEASE_PLUGINS）",
  );
  const manual = [...executed.matchAll(/pnpm gate ([a-z][a-z-]*) --dry-run/gu)].map((match) =>
    String(match[1]),
  );
  assert.deepEqual(
    manual,
    [],
    `CI 里不要再逐个插件手抄 dry-run（历史清单只有 5/8，会漏 artifacts/projects）：${manual.join(", ")}`,
  );
});

test("gate:all 的插件清单是唯一来源，且每个插件都有 gate 脚本", () => {
  const source = readFileSync(join(root, "scripts", "gate-all.mjs"), "utf8");
  const block = /export const RELEASE_PLUGINS = \[([\s\S]*?)\];/u.exec(source);
  assert.ok(block, "找不到 RELEASE_PLUGINS 数组");
  const plugins = [...String(block[1]).matchAll(/"([a-z][a-z-]*)"/gu)].map((match) =>
    String(match[1]),
  );
  assert.equal(
    plugins.length,
    8,
    `发布插件应为 8 个，实际 ${plugins.length}：${plugins.join(", ")}`,
  );
  const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
  const missing = plugins.filter((plugin) => pkg.scripts[`gate:${plugin}`] === undefined);
  assert.deepEqual(missing, [], `这些插件缺 gate:<name> 脚本：${missing.join(", ")}`);
});

test("nightly 的 runtime 体检必须带 --surface（无宿主面时探针会 SKIP 假绿）", () => {
  const nightly = readFileSync(join(root, ".github", "workflows", "nightly.yml"), "utf8");
  const executed = executedCommands(nightly);
  assert.ok(
    /probe-runtime\.mjs --surface/u.test(executed),
    "nightly 的 probe-runtime 必须带 --surface（AUD-XCT-02/T8）",
  );
});

test("Nightly 把四项网页冒烟的输出和实际步骤状态交给摘要检查", () => {
  const yaml = githubConfigBlocks(
    readFileSync(join(root, ".github", "workflows", "nightly.yml"), "utf8"),
  ).join("\n");
  const commands = executedCommands(yaml);
  for (const action of ["delete", "rewind"]) {
    const plugin = `session-${action}`;
    assert.ok(
      commands.includes(`node scripts/smoke-${plugin}.mjs | tee "$RUNNER_TEMP/${plugin}.log"`),
      plugin,
    );
  }
  for (const [step, script] of [
    ["casefile_ui", "casefile-ui"],
    ["projects_artifacts", "projects-artifacts"],
  ]) {
    assert.ok(
      commands.includes(`node scripts/smoke-${script}.mjs | tee "$RUNNER_TEMP/${script}.log"`),
      script,
    );
    assert.ok(yaml.includes(`${step.toUpperCase()}_RESULT: \${{ steps.${step}.outcome }}`), step);
  }
  for (const step of ["verify", "probe", "delete", "rewind"]) {
    assert.ok(yaml.includes(`${step.toUpperCase()}_RESULT: \${{ steps.${step}.outcome }}`), step);
  }
  assert.match(yaml, /MISSING_TOOLS: \$\{\{ steps\.gui\.outputs\.missing \}\}/u);
  assert.ok(commands.includes("node scripts/nightly-summary.mjs"));
});
