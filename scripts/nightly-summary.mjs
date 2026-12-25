// @ts-check
// GitHub 只知道进程退出码。网页冒烟还需检查断言计数，摘要里不转贴原始日志。
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { gateVerdict, parseCounts } from "./lib/gate-verdict.mjs";
import { isMain } from "./lib/repo.mjs";

const labels = { success: "通过", skipped: "跳过", failure: "失败", blocked: "未执行" };

/** @param {NodeJS.ProcessEnv} env */
function nightlySummary(env) {
  const lines = ["## Nightly", "", "| 检查 | 结果 | 说明 |", "| --- | --- | --- |"];
  let failed = false;
  /** @param {string} name @param {keyof typeof labels} status @param {string} detail */
  const add = (name, status, detail) => {
    lines.push(`| ${name} | ${labels[status]} | ${detail} |`);
    if (status === "failure" || status === "blocked") failed = true;
  };
  /** @param {string} name @param {string | undefined} result @param {string} detail */
  const required = (name, result, detail) => {
    if (result === "success") add(name, "success", detail);
    else if (result === "skipped") add(name, "blocked", "前置步骤未完成");
    else add(name, "failure", "查看对应步骤日志");
  };
  required("仓库验证", env.VERIFY_RESULT, "`pnpm verify`");
  required("DSH 宿主探针", env.PROBE_RESULT, "npm 宿主接口");
  const prerequisitesFailed = failed;
  // 只允许缺工具时跳过。工具齐全但没有会话、没有计数或全跳过时不能判成功。
  const missing = env.MISSING_TOOLS?.split(" ").filter((tool) =>
    ["dsh", "ego-browser"].includes(tool),
  );
  for (const [plugin, result] of Object.entries({
    "session-delete": env.DELETE_RESULT,
    "session-rewind": env.REWIND_RESULT,
    "casefile-ui": env.CASEFILE_UI_RESULT,
    "projects-artifacts": env.PROJECTS_ARTIFACTS_RESULT,
  })) {
    if (result === "skipped") {
      if (prerequisitesFailed) add(plugin, "blocked", "前置步骤未完成");
      else if (missing?.length) add(plugin, "skipped", `缺少 ${missing.join("、")}`);
      else add(plugin, "failure", "未报告跳过原因");
      continue;
    }
    const log = env.RUNNER_TEMP && join(env.RUNNER_TEMP, `${plugin}.log`);
    const counts = log && existsSync(log) ? parseCounts(readFileSync(log, "utf8")) : undefined;
    if (result !== "success") {
      add(plugin, "failure", "冒烟进程异常，查看对应步骤日志");
    } else if (!counts) {
      add(plugin, "failure", "缺少断言计数");
    } else {
      const { pass, skip, fail } = counts;
      const totals = `${pass} PASS / ${skip} SKIP / ${fail} FAIL`;
      if (gateVerdict(counts) === "vacuous") add(plugin, "failure", `没有执行断言（${totals}）`);
      else add(plugin, fail === 0 ? "success" : "failure", totals);
    }
  }
  return { markdown: `${lines.join("\n")}\n`, failed };
}

if (isMain(import.meta.url)) {
  const { markdown, failed } = nightlySummary(process.env);
  console.log(markdown);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, markdown);
  if (failed) process.exitCode = 1;
}
