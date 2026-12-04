// @ts-check
// 契约：**每个 ADR 文件都要在索引里有一行**，且索引里的每一行都指向真实文件。
//
// 为什么：`docs/adr/README.md` 的索引表是「决策清单」的唯一入口。新增 ADR 时漏登记不会报错
// （`check:docs` 只校验**已有链接**是否有效，不校验「有没有漏条目」），结果是有人翻索引找不到那条决策，
// 又会在新一轮里重新讨论同一件事（这套流程里已经发生过：B-5 的一半就是因为索引/任务池不同步）。
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..", "..");
const adrDir = join(root, "docs", "adr");

test("每个 ADR 文件都在索引里有一行，且索引没有死条目", () => {
  const index = readFileSync(join(adrDir, "README.md"), "utf8");
  /** @type {Set<string>} */
  const indexed = new Set(
    [...index.matchAll(/\[(\d{4})\]\((\d{4}-[^)]+\.md)\)/gu)].map((match) => String(match[2])),
  );
  const files = readdirSync(adrDir).filter(
    (name) => /^\d{4}-.*\.md$/u.test(name) && !name.startsWith("0000"),
  );
  const missing = files.filter((name) => !indexed.has(name));
  const dangling = [...indexed].filter((name) => !existsSync(join(adrDir, name)));
  assert.deepEqual(
    { missing, dangling },
    { missing: [], dangling: [] },
    `索引缺：${missing.join(", ") || "(无)"}；索引指向不存在：${dangling.join(", ") || "(无)"}`,
  );
});

test("ADR 编号唯一（文件名与索引都不能重复占用同一个号）", () => {
  const numbered = readdirSync(adrDir)
    .filter((name) => name.endsWith(".md") && name[4] === "-" && !name.startsWith("0000"))
    .map((name) => name.slice(0, 4))
    .filter((n) => Number.isInteger(Number(n)));
  const duplicatedFiles = numbered.filter((n, i) => numbered.indexOf(n) !== i);
  const index = readFileSync(join(adrDir, "README.md"), "utf8");
  const indexed = index
    .split("\n")
    .filter((line) => line.startsWith("| ["))
    .map((line) => line.slice(3, 7))
    .filter((n) => Number.isInteger(Number(n)));
  const duplicatedIndex = indexed.filter((n, i) => indexed.indexOf(n) !== i);
  assert.deepEqual(duplicatedFiles, [], "ADR 文件名编号重复：" + duplicatedFiles.join(" / "));
  assert.deepEqual(duplicatedIndex, [], "ADR 索引编号重复：" + duplicatedIndex.join(" / "));
});
