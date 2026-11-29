// @ts-check
// 契约：宿主启动日志里的访问地址**只由 scripts/lib/host-boot.mjs 解析**。
//
// 为什么：这条正则原来被抄了 10 份（还有两种写法：`[\w-]` 与 `[A-Za-z0-9_-]`，其实是同一个字符集）。
// 宿主换日志格式或 token 字符集时，漏改一处就是「某个插件的冒烟永远卡在等启动」——
// 而且它在 CI 里跑不到（这些脚本要真实桌面宿主），没人会发现。
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { bootUrlOf, parseBootUrl } from "../lib/host-boot.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const scriptsDir = join(here, "..");

test("parseBootUrl 解析真实启动日志行", () => {
  const line = "dsh ready: http://127.0.0.1:52341/?token=abc_12-XYZ";
  assert.deepEqual(parseBootUrl(line), { port: 52341, token: "abc_12-XYZ" });
  assert.equal(parseBootUrl("还没有输出"), null);
  assert.equal(parseBootUrl(null), null);
});

test("bootUrlOf 是 parseBootUrl 的逆运算", () => {
  const url = bootUrlOf(1234, "tok_en");
  assert.deepEqual(parseBootUrl(`ready at ${url}`), { port: 1234, token: "tok_en" });
});

test("除 host-boot.mjs 外，scripts/ 里不许再手写这条正则", () => {
  /** @type {string[]} */
  const offenders = [];
  for (const name of readdirSync(scriptsDir)) {
    if (!name.endsWith(".mjs")) continue;
    const source = readFileSync(join(scriptsDir, name), "utf8");
    if (/127\\\.0\\\.0\\\.1:\(\\d\+\)/u.test(source)) offenders.push(name);
  }
  assert.deepEqual(offenders, [], `这些脚本还在自己拼启动地址正则：${offenders.join(", ")}`);
});
