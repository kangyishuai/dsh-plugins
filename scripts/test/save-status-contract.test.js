// @ts-check
// 契约：`docs/testing/settings-save-status.md` 的断言清单必须**真的落在测试里**。
//
// 为什么：那份文档是跨包的「保存状态」约定（7 条清单 + 各包差异），但在此之前它只是文档——
// 谁删掉某个用例、或新包忘了写测试，都不会有任何东西报错。这里按 §3 的「保存方式」把每个包
// 归到一类，再要求对应的测试文件存在且覆盖该类**必需的关键词**。
//
// 保守起见只查「特征词是否出现」：它不是断言质量的证明，只防「整类用例悄悄消失」。
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..", "..");

/** 按文档 §3 的「保存方式」分类；每一类都列出**必需出现**的特征词。 */
const CONTRACT = {
  // 手动按钮：有可保存的东西才有按钮 → 必须覆盖 clean / dirty / saved / error 四态
  button: {
    plugins: ["advisor", "btw", "projects"],
    required: ["clean", "dirty", "saved", "error"],
  },
  // 自动保存：没有按钮，必须有「保存后回落」与「失败可重试」
  auto: {
    plugins: ["next-step", "session-delete", "session-rewind"],
    required: ["saved", "error", "重试"],
  },
  // 无可保存项：只能断言 readonly，并且**明确写出「不伪造已保存」**（负向断言本身要提到它）
  readonly: {
    plugins: ["casefile"],
    required: ["readonly", "不伪造"],
  },
};

test("每个有设置界面的包都有 save-status 测试，且覆盖本类必需特征", () => {
  /** @type {string[]} */
  const problems = [];
  for (const [kind, spec] of Object.entries(CONTRACT)) {
    for (const plugin of spec.plugins) {
      const rel = join(root, "packages", plugin, "test", "settings-save-status.test.js");
      if (!existsSync(rel)) {
        problems.push(`${plugin}: 缺 test/settings-save-status.test.js（${kind} 类）`);
        continue;
      }
      const source = readFileSync(rel, "utf8");
      for (const word of spec.required) {
        if (!source.includes(word)) problems.push(`${plugin}: 没覆盖「${word}」（${kind} 类必需）`);
      }
    }
  }
  assert.deepEqual(problems, [], problems.join("；"));
});

test("文档里的分类与实际一致（文档新增包时要同步这里）", () => {
  const doc = readFileSync(join(root, "docs", "testing", "settings-save-status.md"), "utf8");
  for (const spec of Object.values(CONTRACT)) {
    for (const plugin of spec.plugins) {
      assert.ok(
        doc.includes(`| ${plugin}`),
        `docs/testing/settings-save-status.md 里没有 ${plugin} 这一行`,
      );
    }
  }
});
