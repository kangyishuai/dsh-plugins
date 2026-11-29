// @ts-check
// 契约：合并判定的**内核行为**只在这里。两条入口（UI 按钮 / 审批执行）共用它，
// 所以「默认阈值、字段清单、mergeable 重试语义」不允许在别处再写一份（源码级单源由
// service-wiring-guards 的守卫把守，这里锁行为）。
import assert from "node:assert/strict";
import { test } from "node:test";

import {
  isQuietFolder,
  MERGE_POLICY_DEFAULTS,
  MERGE_VIEW_FIELDS,
  mergePolicyOf,
  quietFoldersOf,
  readAllowedMergeMethods,
  readMergeView,
  setQuietFolder,
  settleMergeable,
} from "../lib/merge-flow.js";

test("mergePolicyOf：缺字段回落默认，非法值也回落", () => {
  assert.deepEqual(mergePolicyOf(undefined), {
    minApprovals: MERGE_POLICY_DEFAULTS.minApprovals,
    maxDiffFiles: MERGE_POLICY_DEFAULTS.maxDiffFiles,
    maxDiffLines: MERGE_POLICY_DEFAULTS.maxDiffLines,
  });
  assert.deepEqual(mergePolicyOf({ policy: { merge: { minApprovals: 2, maxDiffFiles: 5 } } }), {
    minApprovals: 2,
    maxDiffFiles: 5,
    maxDiffLines: MERGE_POLICY_DEFAULTS.maxDiffLines,
  });
  // 字符串数字按数字处理（配置来自 JSON，容易是字符串）
  assert.equal(mergePolicyOf({ policy: { merge: { maxDiffLines: "100" } } }).maxDiffLines, 100);
  // 非数字回落默认，而不是变成 NaN
  assert.equal(mergePolicyOf({ policy: { merge: { maxDiffLines: "abc" } } }).maxDiffLines, 600);
});

test("readMergeView：带上统一字段清单，失败给稳定 reason", async () => {
  /** @type {string[][]} */
  const calls = [];
  const runGh = async (/** @type {string[]} */ args) => {
    calls.push(args);
    return { code: 0, stdout: '{"state":"OPEN"}', stderr: "" };
  };
  const ok = await readMergeView({ runGh, prNumber: 7, cwd: "/repo" });
  assert.equal(ok.ok, true);
  if (ok.ok) assert.deepEqual(ok.pr, { state: "OPEN" });
  assert.deepEqual(calls[0], ["pr", "view", "7", "--json", MERGE_VIEW_FIELDS]);

  await readMergeView({ runGh, prNumber: 7, repo: "o/r" });
  assert.deepEqual(calls[1], ["pr", "view", "7", "--json", MERGE_VIEW_FIELDS, "--repo", "o/r"]);

  const failed = await readMergeView({ runGh: async () => ({ code: 1 }), prNumber: 7 });
  assert.deepEqual(failed, { ok: false, reason: "merge/pr-view-failed" });
  const broken = await readMergeView({
    runGh: async () => ({ code: 0, stdout: "not json" }),
    prNumber: 7,
  });
  assert.deepEqual(broken, { ok: false, reason: "merge/pr-view-failed" });
});

test("readAllowedMergeMethods：拿不到当未知（null），不猜", async () => {
  let asked = "";
  const runGh = async (/** @type {string[]} */ args) => {
    asked = args.join(" ");
    return { code: 1, stdout: "", stderr: "" };
  };
  assert.equal(await readAllowedMergeMethods({ runGh, repo: "o/r" }), null);
  assert.equal(await readAllowedMergeMethods({ runGh, repo: "" }), null);
  assert.equal(asked, "api repos/o/r");
});

test("settleMergeable：只对 mergeable-unknown 重试，其余立刻返回", async () => {
  let sleepCount = 0;
  const sleep = async () => {
    sleepCount += 1;
  };
  let attempt = 0;
  /** @type {() => Promise<{ ok: true, pr: any } | { ok: false, reason: string }>} */
  const readView = async () => {
    attempt += 1;
    return { ok: true, pr: { mergeable: attempt < 3 ? "UNKNOWN" : "MERGEABLE" } };
  };
  /** @type {any[]} */
  const verdicts = [];
  const assess = (/** @type {any} */ pr) => {
    const verdict =
      pr.mergeable === "MERGEABLE"
        ? { ok: true }
        : { ok: false, reason: "merge/pr-mergeable-unknown" };
    verdicts.push(verdict);
    return verdict;
  };
  const settled = await settleMergeable({ readView, assess, sleep });
  assert.equal(settled.ok, true);
  assert.equal(sleepCount, 2, "UNKNOWN 两次应重试两次后成功");

  // 非 unknown 的失败不重试
  let sleeps = 0;
  const hard = await settleMergeable({
    readView: async () => ({ ok: true, pr: {} }),
    assess: () => ({ ok: false, reason: "merge/ci-failed" }),
    sleep: async () => {
      sleeps += 1;
    },
  });
  assert.deepEqual(hard, { ok: false, reason: "merge/ci-failed" });
  assert.equal(sleeps, 0);

  // 读失败直接返回，不进入重试
  const readFail = await settleMergeable({
    readView: async () => ({ ok: false, reason: "merge/pr-view-failed" }),
    assess: () => ({ ok: true }),
    sleep,
  });
  assert.deepEqual(readFail, { ok: false, reason: "merge/pr-view-failed" });
});

test("quiet folder：写入/读取/清除「本文件夹内的合并不再询问」", () => {
  const base = { policy: { merge: { minApprovals: 2 } } };
  assert.equal(isQuietFolder(base, "/repo"), false);
  assert.equal(isQuietFolder(base, ""), false, "空目录不命中");

  const added = setQuietFolder(base.policy, "/repo", true, Date.UTC(2026, 10, 30));
  assert.equal(added.ok, true);
  if (added.ok) {
    // 保留既有字段
    assert.equal(added.policy.merge.minApprovals, 2);
    assert.equal(added.policy.merge.quietFolders["/repo"].at, "2026-11-30T00:00:00.000Z");
    assert.equal(isQuietFolder({ policy: added.policy }, "/repo"), true);
    // 清除
    const cleared = setQuietFolder(added.policy, "/repo", false);
    assert.equal(cleared.ok, true);
    if (cleared.ok) assert.equal(isQuietFolder({ policy: cleared.policy }, "/repo"), false);
  }
  // 不修改原对象
  assert.equal(/** @type {any} */ (base.policy.merge).quietFolders, undefined);
  assert.deepEqual(setQuietFolder({}, "", true), { ok: false, reason: "merge/empty-folder" });
  // 老 policy 里没有 merge 字段也不炸
  assert.equal(quietFoldersOf({ policy: {} }) instanceof Object, true);
});
