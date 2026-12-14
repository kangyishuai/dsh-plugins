// @ts-check
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { githubConfigBlocks, REPO_ROOT } from "../lib/repo.mjs";

/** @param {string} file */
function workflow(file) {
  return githubConfigBlocks(readFileSync(join(REPO_ROOT, ".github", "workflows", file), "utf8"));
}

test("PR 标签由普通 PR 事件和默认分支的 CI 请求触发", () => {
  const ci = workflow("ci.yml");
  const labeler = workflow("pr-labeler.yml");
  const triggers = labeler.find((block) => block.startsWith("on:\n")) ?? "";
  assert.doesNotMatch(triggers, /^ {2}pull_request_target:/mu);
  assert.match(triggers, /^ {2}pull_request:\n {4}types: \[opened, synchronize, reopened\]$/mu);
  assert.match(triggers, /^ {2}workflow_run:\n {4}workflows: \[CI\]\n {4}types: \[requested\]$/mu);
  assert.ok(ci.includes("name: CI"));
  assert.ok(ci.some((block) => block.startsWith("on:\n") && /^ {2}pull_request:/mu.test(block)));
});

test("PR 标签只使用 labeler，保留路径同步并为 workflow_run 指定 PR 编号", () => {
  const labeler = workflow("pr-labeler.yml");
  assert.ok(labeler.includes("permissions:\n  contents: read\n  pull-requests: write"));
  const jobs = labeler.find((block) => block.startsWith("jobs:\n")) ?? "";
  const actions = [...jobs.matchAll(/^ +(?:- )?uses: ([^@\s]+)@/gmu)].map((m) => m[1]);
  assert.deepEqual(actions, ["actions/labeler"]);
  assert.match(jobs, /^ +sync-labels: true$/mu);
  assert.match(jobs, /^ +pr-number: .*steps\.resolve\.outputs\.numbers/mu);
});
