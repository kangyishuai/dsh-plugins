// @ts-check
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { REPO_ROOT } from "../lib/repo.mjs";

/**
 * @param {NodeJS.ProcessEnv} overrides
 * @param {string} [deletion]
 * @param {string} [rewind]
 * @param {string} [casefileUi]
 * @param {string} [projectsArtifacts]
 */
function run(overrides, deletion, rewind, casefileUi, projectsArtifacts) {
  const dir = mkdtempSync(join(tmpdir(), "nightly-summary-"));
  try {
    const summary = join(dir, "summary.md");
    if (deletion !== undefined) writeFileSync(join(dir, "session-delete.log"), deletion);
    if (rewind !== undefined) writeFileSync(join(dir, "session-rewind.log"), rewind);
    writeFileSync(join(dir, "casefile-ui.log"), casefileUi ?? "8 PASS / 0 SKIP / 0 FAIL");
    writeFileSync(
      join(dir, "projects-artifacts.log"),
      projectsArtifacts ?? "9 PASS / 0 SKIP / 0 FAIL",
    );
    const child = spawnSync(process.execPath, ["scripts/nightly-summary.mjs"], {
      cwd: REPO_ROOT,
      encoding: "utf8",
      env: {
        RUNNER_TEMP: dir,
        GITHUB_STEP_SUMMARY: summary,
        VERIFY_RESULT: "success",
        PROBE_RESULT: "success",
        DELETE_RESULT: "success",
        REWIND_RESULT: "success",
        CASEFILE_UI_RESULT: "success",
        PROJECTS_ARTIFACTS_RESULT: "success",
        ...overrides,
      },
    });
    assert.ifError(child.error);
    const markdown = readFileSync(summary, "utf8");
    assert.equal(child.stdout.trim(), markdown.trim());
    return { status: child.status, markdown };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("Nightly 缺工具时明确跳过四项 GUI，保留宿主检查的真实结果", () => {
  const skipped = {
    DELETE_RESULT: "skipped",
    REWIND_RESULT: "skipped",
    CASEFILE_UI_RESULT: "skipped",
    PROJECTS_ARTIFACTS_RESULT: "skipped",
  };
  const { status, markdown } = run({ ...skipped, MISSING_TOOLS: "dsh ego-browser" });
  assert.equal(status, 0);
  assert.match(markdown, /DSH 宿主探针 \| 通过/u);
  assert.equal(markdown.match(/跳过 \| 缺少 dsh、ego-browser/gu)?.length, 4);
  assert.equal(run(skipped).status, 1, "无原因跳过不能算成功");
  assert.equal(run({ ...skipped, MISSING_TOOLS: "ego-browser" }).status, 0);
  const broken = run({ ...skipped, VERIFY_RESULT: "failure", PROBE_RESULT: "skipped" });
  assert.equal(broken.status, 1);
  assert.match(broken.markdown, /仓库验证 \| 失败/u);
  assert.match(broken.markdown, /session-delete \| 未执行/u);
  for (const result of ["failure", "skipped"]) {
    const probe = run({ ...skipped, PROBE_RESULT: result, MISSING_TOOLS: "dsh" });
    assert.equal(probe.status, 1);
    assert.doesNotMatch(probe.markdown, /DSH 宿主探针 \| 通过/u);
  }
});

test("Nightly 分别报告通过数和跳过数，摘要不复制原始日志", () => {
  const { status, markdown } = run(
    {},
    "SKIP 不应出现在摘要的测试数据\n32 PASS / 1 SKIP / 0 FAIL",
    "65 PASS / 0 SKIP / 0 FAIL",
  );
  assert.equal(status, 0);
  assert.match(markdown, /session-delete \| 通过 \| 32 PASS \/ 1 SKIP \/ 0 FAIL/u);
  assert.match(markdown, /session-rewind \| 通过 \| 65 PASS \/ 0 SKIP \/ 0 FAIL/u);
  assert.match(markdown, /casefile-ui \| 通过 \| 8 PASS \/ 0 SKIP \/ 0 FAIL/u);
  assert.match(markdown, /projects-artifacts \| 通过 \| 9 PASS \/ 0 SKIP \/ 0 FAIL/u);
  assert.doesNotMatch(markdown, /测试数据/u);
});

test("Nightly 拒绝缺失计数、全跳过、失败计数和失败进程", () => {
  const ok = "1 PASS / 0 SKIP / 0 FAIL";
  for (const log of [
    undefined,
    "",
    "0 PASS / 0 SKIP / 0 FAIL",
    "0 PASS / 1 SKIP / 0 FAIL",
    "1 PASS / 0 SKIP / 1 FAIL",
  ]) {
    const { status, markdown } = run({}, ok, log, ok, ok);
    assert.equal(status, 1, markdown);
    assert.match(markdown, /session-rewind \| 失败/u);
  }
  const failed = run({ DELETE_RESULT: "failure" }, ok, ok);
  assert.equal(failed.status, 1);
  assert.match(failed.markdown, /session-delete \| 失败/u);
  assert.match(failed.markdown, /session-rewind \| 通过/u);
  const failedExtra = run(
    { CASEFILE_UI_RESULT: "failure", PROJECTS_ARTIFACTS_RESULT: "success" },
    ok,
    ok,
    ok,
    "0 PASS / 0 SKIP / 0 FAIL",
  );
  assert.equal(failedExtra.status, 1);
  assert.match(failedExtra.markdown, /casefile-ui \| 失败/u);
  assert.match(failedExtra.markdown, /projects-artifacts \| 失败 \| 没有执行断言/u);
});
