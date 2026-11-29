// @ts-check
// 契约：**会落盘的日志模块必须有大小上限与滚动**（审计/事件/账本一视同仁）。
//
// 为什么：这类文件是「只增不减」的——没有上限就是磁盘无界增长；有上限但不滚动，旧数据会被覆盖丢失；
// 滚动了但读侧不读历史，用户会看到「审计突然清空了」。第 99–100 轮逐个补齐时发现的差异
// （三个包缺上限、一个包还没串行）正是这条规则要防的。
//
// 判定：模块名匹配 `audit|events|ledger|decisions` 且源码里真的写了文件的（出现 appendFile /
// appendJsonLine / writeFile / writeJson），就必须同时具备：
//   ① 一个 `*MAX_BYTES*` 常量；② 滚动（`rename(` 或 `.1` 后缀）。
// 不写盘的同类模块（如 artifacts 的纯函数 `describeAudit`）不受约束——但它必须**确实**不写盘。
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..", "..");
const CANDIDATE = /^(audit|events|ledger|decisions)\.js$/u;
const WRITES = /appendFile|appendJsonLine|appendJsonl|writeFile|writeJson/u;
const HAS_CAP = /\b[A-Z_]*MAX_BYTES[A-Z_]*\b/u;
const HAS_ROTATION = /rename\(|\$\{[^}]*\}\.1|"\.1"/u;

test("每个会落盘的 audit/events/ledger 模块都有上限与滚动", () => {
  /** @type {string[]} */
  const problems = [];
  /** @type {Array<{ module: string, caps: boolean }>} */
  const summary = [];
  for (const pkg of readdirSync(join(root, "packages"))) {
    const libDir = join(root, "packages", pkg, "lib");
    /** @type {string[]} */
    let files;
    try {
      files = readdirSync(libDir, { recursive: true }).filter(
        (name) => typeof name === "string" && name.endsWith(".js"),
      );
    } catch {
      continue;
    }
    for (const name of files) {
      if (!CANDIDATE.test(name.split("/").pop() ?? "")) continue;
      const source = readFileSync(join(libDir, name), "utf8");
      const rel = `${pkg}/lib/${name}`;
      if (!WRITES.test(source)) {
        summary.push({ module: rel, caps: false });
        continue;
      }
      const capped = HAS_CAP.test(source);
      const rotates = HAS_ROTATION.test(source);
      summary.push({ module: rel, caps: capped });
      if (!capped) problems.push(`${rel}: 会落盘但没有 *MAX_BYTES* 上限`);
      if (!rotates) problems.push(`${rel}: 有上限但没有滚动（rename / .1）`);
    }
  }
  assert.ok(summary.length >= 5, `只找到 ${summary.length} 个候选模块，判定逻辑可能失效`);
  assert.deepEqual(problems, [], problems.join("；"));
});

test("不写盘的同类模块要真的没有写操作（防「以为它写盘」的误报）", () => {
  const artifactsAudit = readFileSync(
    join(root, "packages", "artifacts", "lib", "audit.js"),
    "utf8",
  );
  assert.equal(
    WRITES.test(artifactsAudit),
    false,
    "artifacts/lib/audit.js 是纯函数模块：一旦开始写盘，就必须补上限与滚动",
  );
});

test("builder 会话索引（只增不减的集合）有压缩上限", () => {
  // 它不叫 audit/events/ledger，所以上面的候选规则抓不到；但它同样是「只增不减」的文件。
  // 实现已搬进 core/builder-sessions.js（第 150 轮），这里同时守住「store 侧仍有对外入口」。
  const source = readFileSync(
    join(root, "packages", "casefile", "lib", "core", "builder-sessions.js"),
    "utf8",
  );
  const store = readFileSync(join(root, "packages", "casefile", "lib", "core", "store.js"), "utf8");
  assert.ok(/MAX_BYTES = 256 \* 1024/u.test(source), "builder-sessions.jsonl 必须有字节上限");
  assert.ok(
    /TARGET_BYTES = 192 \* 1024/u.test(source),
    "压缩必须压到阈值以下（否则每次追加都要整体重写）",
  );
  assert.ok(/compact\(\)/u.test(source), "超过上限后必须压缩（否则无界增长）");
  assert.ok(/readIds\(file\)\.has\(id\)/u.test(source), "同一 id 重复记账必须被跳过");
  assert.ok(/compactBuilderSessions/u.test(store), "store 侧仍要有对外入口（调用方不感知搬迁）");
});
