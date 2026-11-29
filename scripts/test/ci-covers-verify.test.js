// @ts-check
// 契约：**`pnpm verify` 的每一个步骤，CI 里都必须真的跑**。
//
// 为什么：CI 不是一个 `pnpm verify`，而是把它的步骤抄了一遍（为了并行与缓存）。
// 于是一旦有人在 `verify` 里加一步（比如新的守卫脚本），CI **不会自动跟着跑**——
// 本地全绿、远端也全绿，但远端其实没检查那件事。这类漂移只有对表才能发现。
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..", "..");

/**
 * `verify` 里的步骤 → CI 里对应的命令片段。
 * 新增 verify 步骤时**必须**同时在这里补映射，否则本测试会红（这是故意的）。
 */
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
    if (!ci.includes(equivalent))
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
