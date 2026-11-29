// @ts-check
// seedCuts 重试测试用的最小夹具（第一次 cuts 失败、第二次成功）。
// 从 client.test.js 抽出来：那个文件是 3k 行的既有超限文件，架构棘轮只许变小（ARCH006）。

/** seedCuts 重试测试用的最小夹具（第一次失败、第二次成功）。 */
export function fixturesForSeed() {
  return {
    cuts: [
      { __fail: "session-rewind/not-found", __message: "session not resumed yet" },
      { cuts: [{ targetSeq: 9, markerSeq: 21 }] },
    ],
    candidates: { sessionId: "s1", candidates: [], nextCursor: null },
    preview: undefined,
    rewind: undefined,
    ghost: { cuts: [], nextCursor: null },
    audit: { entries: [] },
    rescues: { rescues: [] },
    trash: { operations: [] },
    restoreRescue: { restored: [], failed: [] },
    restoreTrash: { restored: [], failed: [], safetyRescueId: null },
    clearTrash: { dryRun: true, files: 0, bytes: 0, paths: [] },
    health: { ok: true, version: 1, checks: [], usage: {} },
  };
}
