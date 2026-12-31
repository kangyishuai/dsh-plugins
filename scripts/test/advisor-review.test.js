// @ts-check
// `pnpm advisor:review` 的人类可读输出（2026-11-28 补，AUD-ADV-07 的收尾）。
//
// 背景：顾问双 README 声称复盘会「同时给出 outcome 覆盖率」，但人类可读输出只有
// 采纳率——分母只算「已回填结果」的徵询，样本少时「采纳率 0%」会被误读成
// 「建议从没被采纳」。`summarize()` 已经返回 `resolvedOutcomes` / `pendingOutcomes` /
// `outcomeCoverage`，这里把那一行补上并锁住格式（含「旧数据没有字段时显示 -」）。
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmod, lstat, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { formatOutcomeCoverage, pctOf, readRecords } from "../advisor-review.mjs";

const SKIP_POSIX = process.platform === "win32" ? "POSIX symlinks only" : false;
const SCRIPT = fileURLToPath(new URL("../advisor-review.mjs", import.meta.url));

/** @param {string} path */
async function modeOf(path) {
  return (await lstat(path)).mode & 0o777;
}

test("formatOutcomeCoverage：有回填数据时给出可追踪/不可追踪与覆盖率", () => {
  assert.equal(
    formatOutcomeCoverage({
      consulted: 10,
      resolvedOutcomes: 7,
      pendingOutcomes: 3,
      outcomeCoverage: 0.7,
    }),
    "结果回填：可追踪 7 · 不可追踪 3 · outcome 覆盖率：70.0%",
  );
});

test("formatOutcomeCoverage：没徵询过时整行显示 -（不编造 0%）", () => {
  const line = formatOutcomeCoverage({
    consulted: 0,
    resolvedOutcomes: 0,
    pendingOutcomes: 0,
    outcomeCoverage: null,
  });
  assert.equal(line, "结果回填：可追踪 - · 不可追踪 - · outcome 覆盖率：-");
});

test("formatOutcomeCoverage：旧实现/旧数据缺字段时显示 -，不假装覆盖完整", () => {
  // 合并顺序保护：advisor 侧字段来自另一个分支；在字段还没到位的分支上，
  // 这一行必须优雅降级而不是抛错或显示 0。
  assert.equal(
    formatOutcomeCoverage({ consulted: 5, accepted: 2 }),
    "结果回填：可追踪 - · 不可追踪 - · outcome 覆盖率：-",
  );
  assert.equal(formatOutcomeCoverage(undefined), formatOutcomeCoverage({}));
});

test("pctOf：null 显示 -，其余保留一位小数", () => {
  assert.equal(pctOf(null), "-");
  assert.equal(pctOf(0), "0.0%");
  assert.equal(pctOf(0.1234), "12.3%");
});

test("readRecords：正常解析、坏行跳过、缺失返回空（可选显式私有根）", async () => {
  const home = await mkdtemp(join(tmpdir(), "advisor-review-records-"));
  try {
    const advisor = join(home, "advisor");
    await mkdir(advisor);
    const file = join(advisor, "decisions.jsonl");
    await writeFile(
      file,
      `${JSON.stringify({ sessionId: "s1", turn: 1 })}\n\nnot-json\n[1,2]\n${JSON.stringify({ sessionId: "s2", turn: 2 })}\n`,
      "utf8",
    );
    const records = await readRecords(file);
    assert.equal(records.length, 3, "坏行被跳过，JSON 对象/数组保留");
    assert.equal(records[0].sessionId, "s1");
    assert.deepEqual(records[1], [1, 2]);
    assert.equal(records[2].sessionId, "s2");
    assert.deepEqual(await readRecords(file, advisor), records);
    assert.deepEqual(await readRecords(join(advisor, "missing.jsonl")), []);
    assert.deepEqual(await readRecords(join(home, "no-advisor", "decisions.jsonl")), []);
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

test("readRecords：决策文件或私有目录是符号链接时 fail-closed，不跟随也不改目标", {
  skip: SKIP_POSIX,
}, async () => {
  const home = await mkdtemp(join(tmpdir(), "advisor-review-symlink-"));
  try {
    const outside = join(home, "outside");
    await mkdir(outside);
    const target = join(outside, "decisions.jsonl");
    const content = `${JSON.stringify({ sessionId: "outside", turn: 99 })}\n`;
    await writeFile(target, content, "utf8");
    await chmod(target, 0o644);

    const advisor = join(home, "advisor");
    await mkdir(advisor);
    const fileLink = join(advisor, "decisions.jsonl");
    await symlink(target, fileLink, "file");
    await assert.rejects(
      readRecords(fileLink),
      (error) => /** @type {any} */ (error)?.code === "advisor-storage-symlink",
    );
    assert.equal((await lstat(fileLink)).isSymbolicLink(), true);
    assert.equal(await readFile(target, "utf8"), content);
    assert.equal(await modeOf(target), 0o644);

    const dirLink = join(home, "advisor-link");
    await symlink(outside, dirLink, "dir");
    await assert.rejects(
      readRecords(join(dirLink, "decisions.jsonl")),
      (error) => /** @type {any} */ (error)?.code === "advisor-storage-symlink",
    );
    assert.equal((await lstat(dirLink)).isSymbolicLink(), true);
    assert.equal(await readFile(target, "utf8"), content);
    assert.equal(await modeOf(target), 0o644);
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

test("CLI：正常 --json 输出与缺失日志语义保持不变", async () => {
  const home = await mkdtemp(join(tmpdir(), "advisor-review-cli-"));
  const missingHome = await mkdtemp(join(tmpdir(), "advisor-review-cli-missing-"));
  try {
    const advisor = join(home, "advisor");
    await mkdir(advisor);
    await writeFile(
      join(advisor, "decisions.jsonl"),
      `${JSON.stringify({
        at: new Date().toISOString(),
        sessionId: "s1",
        turn: 1,
        consulted: false,
        skipCode: "skipped-disabled",
      })}\n`,
      "utf8",
    );
    const normal = spawnSync(process.execPath, [SCRIPT, "--home", home, "--json"], {
      encoding: "utf8",
    });
    assert.equal(normal.status, 0, normal.stderr);
    const payload = JSON.parse(normal.stdout);
    assert.equal(payload.home, home);
    assert.equal(payload.path, join(home, "advisor", "decisions.jsonl"));
    assert.equal(payload.turns, 1);
    assert.equal(payload.consulted, 0);

    const missing = spawnSync(process.execPath, [SCRIPT, "--home", missingHome], {
      encoding: "utf8",
    });
    assert.equal(missing.status, 0, missing.stderr);
    assert.match(missing.stdout, /没有决策日志/u);
    assert.match(missing.stderr, /^$/u);
  } finally {
    await rm(home, { recursive: true, force: true });
    await rm(missingHome, { recursive: true, force: true });
  }
});

test("CLI：决策日志是符号链接时报错退出（不跟随、不输出目标内容）", {
  skip: SKIP_POSIX,
}, async () => {
  const home = await mkdtemp(join(tmpdir(), "advisor-review-cli-link-"));
  try {
    const advisor = join(home, "advisor");
    await mkdir(advisor);
    const target = join(home, "outside-decisions.jsonl");
    const content = `${JSON.stringify({ sessionId: "outside", turn: 99 })}\n`;
    await writeFile(target, content, "utf8");
    await chmod(target, 0o644);
    await symlink(target, join(advisor, "decisions.jsonl"), "file");
    const result = spawnSync(process.execPath, [SCRIPT, "--home", home, "--json"], {
      encoding: "utf8",
    });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /不安全的私有路径/u);
    assert.equal(result.stdout.includes("outside"), false, "不得输出链接目标内容");
    assert.equal(await readFile(target, "utf8"), content);
    assert.equal(await modeOf(target), 0o644);
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});
