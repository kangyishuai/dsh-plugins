// @ts-check
// 契约：宿主启动日志里的访问地址**只由 scripts/lib/host-boot.mjs 解析**。
//
// 为什么：这条正则原来被抄了 10 份（还有两种写法：`[\w-]` 与 `[A-Za-z0-9_-]`，其实是同一个字符集）。
// 宿主换日志格式或 token 字符集时，漏改一处就是「某个插件的冒烟永远卡在等启动」——
// 而且它在 CI 里跑不到（这些脚本要真实桌面宿主），没人会发现。
import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { bootUrlOf, parseBootUrl } from "../lib/host-boot.mjs";
import { startDshHost } from "../lib/smoke-harness.mjs";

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

test("显式提供环境时，临时宿主不能重新继承父进程已清除的变量", {
  skip: process.platform === "win32",
}, async () => {
  const dir = mkdtempSync(join(tmpdir(), "smoke-env-"));
  const before = process.env.DSH_PARENT_FIXTURE;
  try {
    process.env.DSH_PARENT_FIXTURE = "parent";
    const script = [
      "#!/bin/sh",
      'if [ -n "$DSH_PARENT_FIXTURE" ] || [ "$DSH_HOME" != "$HOME_FIXTURE" ]; then',
      '  echo "error: inherited environment or misplaced home"',
      "  exit 1",
      "fi",
      'echo "ready at http://127.0.0.1:12345/?token=fixture"',
    ].join("\n");
    writeFileSync(join(dir, "dsh"), script, { mode: 0o700 });
    const { boot } = await startDshHost({
      home: dir,
      profile: "web",
      logPath: join(dir, "host.log"),
      env: { PATH: dir, HOME_FIXTURE: dir, DSH_HOME: "wrong-home" },
      timeoutMs: 5000,
    });
    assert.equal(boot.port, 12345);
  } finally {
    if (before === undefined) delete process.env.DSH_PARENT_FIXTURE;
    else process.env.DSH_PARENT_FIXTURE = before;
    rmSync(dir, { recursive: true, force: true });
  }
});
