// @ts-check
// **审计动作词表**：插件写进 app 审计的每条 action 都必须在这里登记。
//
// 为什么需要：审计记录事后要被读（排查「谁在什么时候改了什么」），动作名是它的唯一索引。
// 现在 100+ 个动作名散在 60 个模块里当字面量——拼错一个（`pr/merged` vs `pr/merge`）不会报错，
// 只会让那条记录在按动作筛选时永远消失。快照让「新增/改名一个动作」必须显式改本文件，
// 前缀词表则保证命名还在一套体系里。
//
// 扫描口径：**按行**找 `action:` 后同一行里的 `"领域/动作"` 字面量 —— 这样
// `action: ok ? "approval/executed" : "approval/execution-failed"` 这种三元写法也能覆盖
// （只扫 `action: "x/y"` 会漏掉它）。非审计用途的 `action: "none"` 不匹配 `x/y`，天然排除。
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const libDir = join(here, "..", "lib");

/** 审计动作（增删都要改这里；动作名是审计记录的索引，改名等于让历史记录失联）。 */
const AUDIT_ACTIONS = [
  "approval/auto-approved",
  "approval/claim-expired",
  "approval/claim-recovered",
  "approval/executed",
  "approval/execution-deferred",
  "approval/execution-failed",
  "approval/execution-refused",
  "approval/queue-pruned",
  "approval/requested",
  "approval/resolved",
  "autofix/round",
  "autofix/stopped",
  "branch/deleted",
  "branch/kept",
  "budget/paused",
  "budget/rejected",
  "budget/updated",
  "coordinator/created",
  "coordinator/defaults",
  "coordinator/message",
  "coordinator/message-refused",
  "coordinator/model-default",
  "coordinator/model-default-failed",
  "coordinator/persona-skip",
  "coordinator/restart",
  "coordinator/restarted",
  "coordinator/tools",
  "coordinator/workspace",
  "folder/authorized",
  "folder/once-consumed",
  "folder/once-rolled-back",
  "github/checked",
  "library/artifact-recorded",
  "memory/appended",
  "memory/forget-refused",
  "memory/forgotten",
  "memory/fragment-added",
  "memory/fragment-rejected",
  "memory/rejected",
  "model/defaults-checked",
  "notify/prefs",
  "pr/decided",
  "pr/failed",
  "pr/merge-blocked",
  "pr/merge-failed",
  "pr/merge-pending",
  "pr/merge-quiet-folder",
  "pr/merge-refused",
  "pr/merged",
  "pr/opened",
  "pr/poll-failed",
  "pr/polled",
  "pr/push-fallback",
  "preset/applied",
  "preset/apply-failed",
  "preset/pending",
  "preset/selected",
  "project/archived",
  "project/auto-resolve",
  "project/deleted",
  "project/instructions-cleared",
  "project/instructions-rejected",
  "project/instructions-saved",
  "project/pinned",
  "project/policy-changed",
  "project/restore-cleanup-failed",
  "project/restore-content-failed",
  "project/restore-refused",
  "project/restored",
  "project/schedules-reconciled",
  "project/schedules-unavailable",
  "project/template",
  "project/template-applied",
  "project/template-failed",
  "project/unarchived",
  "project/unpinned",
  "project/visible-views",
  "reminder/cancelled",
  "reminder/completed",
  "reminder/create-refused",
  "reminder/created",
  "reminder/default",
  "reminder/fired",
  "routine/create-failed",
  "routine/created",
  "routine/deleted",
  "routine/run-failed",
  "routine/run-now",
  "routine/toggle",
  "routine/update-failed",
  "routine/updated",
  "thread/auto-resolved",
  "thread/auto-retry",
  "thread/created",
  "thread/defaults",
  "thread/detached",
  "thread/marked-read",
  "thread/marked-unread",
  "thread/model",
  "thread/model-default-failed",
  "thread/prompt-failed",
  "thread/rejected",
  "thread/renamed",
  "thread/reopened",
  "thread/resolved",
  "thread/steer",
  "thread/worktree-rolled-back",
  "trash/emptied",
  "trash/entry-deleted",
  "trash/purge-refused",
  "trash/purged",
  "view/added",
  "view/deleted",
  "wake/deduped",
  "wake/sent",
  "wake/skipped",
  "worktree/missing",
  "worktree/reclaim",
  "worktree/reclaim-skipped",
  "worktree/removed",
];

/** 允许的动作前缀（领域）。新领域要显式加：一眼看出审计面扩到了哪里。 */
const AUDIT_DOMAINS = [
  "approval",
  "autofix",
  "branch",
  "budget",
  "coordinator",
  "folder",
  "github",
  "library",
  "memory",
  "model",
  "notify",
  "pr",
  "preset",
  "project",
  "reminder",
  "routine",
  "thread",
  "trash",
  "view",
  "wake",
  "worktree",
];

/**
 * 扫 lib 下所有审计动作字面量（按行扫，含三元写法）。
 * @returns {string[]}
 */
function emittedActions() {
  /** @type {Set<string>} */
  const found = new Set();
  for (const name of readdirSync(libDir)) {
    if (!name.endsWith(".js") || name === "client.js") continue;
    for (const line of readFileSync(join(libDir, name), "utf8").split("\n")) {
      if (!/action:/.test(line)) continue;
      for (const match of line.matchAll(/"([a-z-]+\/[a-z0-9-]+)"/gu)) found.add(match[1]);
    }
  }
  return [...found].sort();
}

test("审计动作与快照一致（新增/改名都要显式改本文件）", () => {
  assert.deepEqual(emittedActions(), AUDIT_ACTIONS);
});

test("动作名都在这套命名体系里（前缀 ∈ 词表、格式 领域/动作，且不重复）", () => {
  assert.equal(new Set(AUDIT_ACTIONS).size, AUDIT_ACTIONS.length, "快照里有重复项");
  const domains = new Set(AUDIT_DOMAINS);
  for (const action of AUDIT_ACTIONS) {
    const match = /^([a-z-]+)\/([a-z0-9-]+)$/u.exec(action);
    assert.ok(match, `${action} 不符合 <领域>/<动作> 格式`);
    assert.ok(domains.has(String(match[1])), `${action} 的领域前缀不在词表里`);
  }
});

test("每个领域都有动作（空领域说明词表过时了）", () => {
  const used = new Set(AUDIT_ACTIONS.map((action) => action.split("/")[0]));
  for (const domain of AUDIT_DOMAINS) {
    assert.ok(used.has(domain), `领域 ${domain} 没有任何动作：要么删掉它，要么补上动作`);
  }
});
