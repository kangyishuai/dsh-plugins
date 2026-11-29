// @ts-check
// 契约：**守卫清单与 `scripts/test/` 目录双向一致**。
//
// 为什么：`docs/architecture/README.md §3.1` 是「仓库有哪些机检守约」的唯一入口。新写一个守卫却没有
// 登记，等于它只对写它的人有效——下一个 agent 不知道这条约束存在，会按旧习惯写代码再被它拦下；
// 反过来，删了守卫却留着条目，读的人会以为某件事仍被机器守着（第 128 轮以前就发生过这种错位）。
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..", "..");

/** README §3.1 表格里登记的守卫文件名。 */
function documented() {
  const doc = readFileSync(join(root, "docs", "architecture", "README.md"), "utf8");
  const section = /### 3\.1[\s\S]*?(?=\n## )/u.exec(doc)?.[0] ?? "";
  return new Set(
    [...section.matchAll(/^\|\s*`([\w.-]+\.test\.js)`\s*\|/gmu)].map((match) => String(match[1])),
  );
}

test("§3.1 守卫清单与 scripts/test 目录双向一致", () => {
  const onDisk = new Set(
    readdirSync(join(root, "scripts", "test"))
      .filter((name) => name.endsWith(".test.js"))
      .map((name) => String(name)),
  );
  const inDoc = documented();
  assert.ok(onDisk.size >= 20, `只找到 ${onDisk.size} 个守卫文件，解析可能失效`);
  const undocumented = [...onDisk].filter((name) => !inDoc.has(name));
  const stale = [...inDoc].filter((name) => !onDisk.has(name));
  assert.deepEqual(
    { undocumented, stale },
    { undocumented: [], stale: [] },
    `未登记：${undocumented.join(", ") || "(无)"}；登记了但文件已删：${stale.join(", ") || "(无)"}`,
  );
});
