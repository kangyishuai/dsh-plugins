// @ts-check
// 契约：审计记录的 `action` 是**必填**——client 半按它给时间线分类（缺了只能按 `mode` 猜，
// 「被取消的回溯」会显示成一次普通回溯）。两道防线：
//   1. **写入点**：每个 appendAudit 调用都必须显式给 `action`（源码级守卫，防新代码漏写）；
//   2. **兜底**：万一漏了，`appendAudit` 归一化成 `"unknown"` 而不是抛错（审计失败不该让业务失败）。
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

const root = join(import.meta.dirname, "..");

test("每个 appendAudit 调用点都显式给了 action", () => {
  const offenders = [];
  for (const rel of ["lib/service.js", "lib/rewind-flow.js", "lib/apply.js", "lib/files.js"]) {
    const source = readFileSync(join(root, rel), "utf8");
    const lines = source.split("\n");
    for (let i = 0; i < lines.length; i += 1) {
      if (!/appendAudit\(\{/u.test(lines[i])) continue;
      // 取到该调用的右括号为止（缩进相同、`});` 收尾）
      let j = i,
        depth = 0,
        body = [];
      while (j < lines.length) {
        body.push(lines[j]);
        depth += (lines[j].match(/\{/gu) ?? []).length - (lines[j].match(/\}/gu) ?? []).length;
        if (depth === 0 && j > i) break;
        j += 1;
      }
      if (!/^\s*action:/mu.test(body.join("\n"))) offenders.push(`${rel}:${i + 1}`);
    }
  }
  assert.deepEqual(offenders, [], `这些 appendAudit 调用缺少 action：${offenders.join(", ")}`);
});

test("appendAudit 兜底：缺 action 时写成 unknown（而不是抛错）", async () => {
  const source = readFileSync(join(root, "lib/audit.js"), "utf8");
  // 实际写法可能是单行或多行（Biome 按行宽决定），所以只断言语义片段。
  assert.match(source, /typeof record\.action === "string"/u, "缺少 action 归一化逻辑");
  assert.match(source, /: "unknown"/u, "兜底值应为 unknown");
});
