// @ts-check
// 契约（B-8）：字节数与 token 数的显示格式**只有一份规格**。
//
// 同一个语义曾有五份实现（projects / session-delete / artifacts / advisor / btw），单位名
// （KB vs KiB）、精度、非法值各不相同。现在 `scripts/lib/format-canonical.mjs` 是参考实现，
// 各包里的副本必须与它**逐样本一致**——本测试提取各副本源码求值后对比，不靠人评审。
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { listFunctions } from "../check-architecture.mjs";
import {
  CANONICAL_SAMPLES,
  formatBytesCanonical,
  formatTokensCanonical,
} from "../lib/format-canonical.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

/** 每份副本：文件 + 函数名 + 规格（字节 / token）。新增副本时这里必须补一行。 */
const COPIES = [
  { file: "packages/artifacts/lib/client.js", name: "formatBytes", spec: "bytes" },
  { file: "packages/projects/lib/client.js", name: "formatBytes", spec: "bytes" },
  { file: "packages/projects/lib/trash.js", name: "formatBytes", spec: "bytes" },
  { file: "packages/session-delete/lib/client.js", name: "formatBytes", spec: "bytes" },
  { file: "packages/session-delete/lib/plan.js", name: "formatBytes", spec: "bytes" },
  { file: "packages/advisor/lib/format.js", name: "formatTokens", spec: "tokens" },
  { file: "packages/btw/lib/client.js", name: "formatTokens", spec: "tokens" },
  { file: "packages/btw/lib/format.js", name: "formatTokens", spec: "tokens" },
];

/**
 * 从文件里取出某个函数声明的源码文本。
 * @param {string} file
 * @param {string} name
 * @returns {string}
 */
function functionSource(file, name) {
  const text = readFileSync(join(root, file), "utf8");
  const lines = text.split("\n");
  const found = listFunctions(text).find((fn) => fn.name === name && fn.lines > 0);
  assert.ok(found, `${file} 里找不到函数 ${name}`);
  return lines
    .slice(found.start - 1, found.start - 1 + found.lines)
    .join("\n")
    .replace(/^[ \t]*export\s+/mu, "");
}

test("字节/ token 格式的每份实现都与参考规格逐样本一致", () => {
  /** @type {string[]} */
  const problems = [];
  for (const { file, name, spec } of COPIES) {
    const source = functionSource(file, name);
    // eslint-disable-next-line no-new-func
    const impl = /** @type {any} */ (new Function(`return (${source});`)());
    const samples = spec === "bytes" ? CANONICAL_SAMPLES.bytes : CANONICAL_SAMPLES.tokens;
    const reference = spec === "bytes" ? formatBytesCanonical : formatTokensCanonical;
    for (const sample of samples) {
      const expected = reference(sample);
      const actual = impl(sample);
      if (actual !== expected) {
        problems.push(
          `${file} ${name}(${String(sample)}) = ${JSON.stringify(actual)}，应为 ${JSON.stringify(expected)}`,
        );
      }
    }
  }
  assert.deepEqual(
    problems,
    [],
    `这些副本与规格不一致（改规格请同步所有副本）：\n${problems.join("\n")}`,
  );
});

test("规格表的样本覆盖所有档位（防止「只测了小数字」）", () => {
  const byteTexts = CANONICAL_SAMPLES.bytes.map(formatBytesCanonical);
  for (const unit of ["B", "KB", "MB", "GB", "TB"]) {
    assert.ok(
      byteTexts.some((text) => text.endsWith(` ${unit}`)),
      `字节样本缺少 ${unit} 档`,
    );
  }
  const tokenTexts = CANONICAL_SAMPLES.tokens.map(formatTokensCanonical);
  for (const suffix of ["K", "M", "B"]) {
    assert.ok(
      tokenTexts.some((text) => text.endsWith(suffix)),
      `token 样本缺少 ${suffix} 档`,
    );
  }
});
