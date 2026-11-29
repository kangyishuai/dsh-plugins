// @ts-check
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { canMergePr } from "../lib/autopr.js";

describe("PR 合并判定（默认拒绝）", () => {
  it("点击即授权：有 PR 号 + authorized 就放行（不再要求项目级 danger 开关）", () => {
    assert.deepEqual(canMergePr({ prNumber: 12, authorized: true }), { ok: true });
  });

  it("本文件夹已标为不再询问 → 放行", () => {
    assert.deepEqual(canMergePr({ prNumber: 12, quietFolder: true }), { ok: true });
  });

  it("旧口径（confirm + danger 开关）仍然有效，供既有调用方", () => {
    assert.deepEqual(canMergePr({ prNumber: 12, confirmed: true, dangerAutoMerge: true }), {
      ok: true,
    });
    assert.deepEqual(canMergePr({ prNumber: 12, confirmed: true, dangerAutoMerge: false }), {
      ok: false,
      reason: "need-authorization",
    });
  });

  it("缺 PR 号 / 没有任何授权来源 → 各自给出原因", () => {
    assert.deepEqual(canMergePr({ prNumber: 0, authorized: true }), {
      ok: false,
      reason: "no-pr",
    });
    assert.deepEqual(canMergePr({ prNumber: 12 }), {
      ok: false,
      reason: "need-authorization",
    });
    // 只有 confirm 而没有 danger 开关、也不是点击/免问 → 仍然拒绝
    assert.deepEqual(canMergePr({ prNumber: 12, confirmed: true }), {
      ok: false,
      reason: "need-authorization",
    });
  });
});

describe("pickRepoRoot（PR 命令的工作目录）", () => {
  it("优先 worktree，其次线程 dir，其次项目目录，都没有返回空串", async () => {
    const { pickRepoRoot } = await import("../lib/autopr.js");
    assert.equal(pickRepoRoot({ worktree: "/w/t-1", dirs: ["/a", "/b"] }), "/w/t-1");
    // worktree 被回收后，线程创建时的 dir 才是它真正所属的仓库（复审 P1：之前回落 dirs[0]）
    assert.equal(pickRepoRoot({ worktree: null, dir: "/b", dirs: ["/a", "/b"] }), "/b");
    assert.equal(pickRepoRoot({ worktree: null, dirs: ["/a", "/b"] }), "/a");
    assert.equal(pickRepoRoot({ worktree: "", dir: "/b", dirs: ["/a"] }), "/b");
    assert.equal(pickRepoRoot({ worktree: "", dirs: [] }), "");
    assert.equal(pickRepoRoot({}), "");
  });
});
