// @ts-check
// DSH 版本规则的公共模块单测：目标版本、docs/runtime 文件名、README 引用与 shields 徽章
// 不再只认 `x.y.z-rc.N`；稳定版与一般预发布版都要能解析、比较、核对。
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  compareDshVersions,
  decodeShieldsBadgeVersion,
  dshVersionReferences,
  isDshVersion,
  latestRuntimeVersionOfFiles,
  runtimeVersionOfFile,
  scanDshVersionReferences,
  verifiedBadgeVersions,
} from "../lib/dsh-version.mjs";

test("isDshVersion：接受稳定版与常见预发布版，拒绝非法 semver", () => {
  for (const version of [
    "0.4.0",
    "0.4.0-rc.2",
    "0.4.0-rc.10",
    "0.4.0-alpha.1",
    "0.4.0-beta",
    "0.4.0-alpha-1",
    "1.2.3-0.3.7",
    "0.4.0-x.7.z.92",
  ]) {
    assert.equal(isDshVersion(version), true, `${version} 应被接受`);
  }
  for (const version of [
    "",
    "0.4",
    "0.4.0.0",
    "v0.4.0",
    "0.4.0-",
    "0.4.0-rc.",
    "0.4.0-.rc",
    "0.4.0-01",
    "0.4.0-alpha.01",
    "0.4.0+build.1",
    "latest",
    "0.4.0 rc.1",
  ]) {
    assert.equal(isDshVersion(version), false, `${version} 应被拒绝`);
  }
});

test("compareDshVersions：按 semver 优先级比较，稳定版高于同核心预发布版", () => {
  assert.ok(compareDshVersions("0.4.0", "0.4.0-rc.2") > 0, "稳定版 0.4.0 高于 0.4.0-rc.2");
  assert.ok(compareDshVersions("0.4.0-rc.2", "0.4.0") < 0);
  assert.equal(compareDshVersions("0.4.0-rc.2", "0.4.0-rc.2"), 0);
  assert.ok(compareDshVersions("0.10.0", "0.9.0") > 0, "核心段按数字比较");
  assert.ok(compareDshVersions("0.4.0-rc.10", "0.4.0-rc.2") > 0, "rc 数字按数值比较");
  assert.ok(compareDshVersions("0.4.0-1", "0.4.0-alpha") < 0, "纯数字标识低于字母数字标识");

  const order = [
    "0.4.0-alpha",
    "0.4.0-alpha.1",
    "0.4.0-alpha.beta",
    "0.4.0-beta",
    "0.4.0-beta.2",
    "0.4.0-beta.11",
    "0.4.0-rc.1",
    "0.4.0",
  ];
  for (let i = 0; i < order.length - 1; i += 1) {
    assert.ok(compareDshVersions(order[i], order[i + 1]) < 0, `${order[i]} 应低于 ${order[i + 1]}`);
  }
  assert.ok(
    compareDshVersions("0.4.0-9007199254740993", "0.4.0-9007199254740992") > 0,
    "超过 MAX_SAFE_INTEGER 的预发布数字标识也必须按十进制精确比较",
  );
  assert.ok(
    compareDshVersions("9007199254740993.0.0", "9007199254740992.0.0") > 0,
    "核心段大整数也不能用 Number 丢精度",
  );
  assert.throws(() => compareDshVersions("0.4", "0.4.0"), /不是合法的 DSH 版本/u);
});

test("runtimeVersionOfFile：稳定版与预发布版的 docs/runtime 文件名都能识别", () => {
  assert.equal(runtimeVersionOfFile("0.4.0.md"), "0.4.0");
  assert.equal(runtimeVersionOfFile("0.4.0-rc.2.md"), "0.4.0-rc.2");
  assert.equal(runtimeVersionOfFile("0.4.0-alpha.1.md"), "0.4.0-alpha.1");
  assert.equal(runtimeVersionOfFile("0.4.0-beta.2.md"), "0.4.0-beta.2");
  for (const name of [
    "README.md",
    "0.4.md",
    "v0.4.0.md",
    "0.4.0-rc.2.txt",
    "0.4.0-rc.02.md",
    "0.4.0-.md",
  ]) {
    assert.equal(runtimeVersionOfFile(name), null, `${name} 不应被识别为版本记录`);
  }
});

test("latestRuntimeVersionOfFiles：稳定版最高，预发布标识按 semver 排序", () => {
  assert.equal(
    latestRuntimeVersionOfFiles([
      "0.4.0-rc.2.md",
      "0.4.0-alpha.1.md",
      "0.4.0.md",
      "0.4.0-beta.2.md",
      "README.md",
    ]),
    "0.4.0",
  );
  assert.equal(
    latestRuntimeVersionOfFiles([
      "0.4.0-rc.1.md",
      "0.4.0-rc.2.md",
      "0.4.0-rc.10.md",
      "0.4.0-beta.2.md",
    ]),
    "0.4.0-rc.10",
  );
  assert.equal(latestRuntimeVersionOfFiles(["README.md", "notes.txt"]), "");
  assert.equal(latestRuntimeVersionOfFiles([]), "");
});

test("decodeShieldsBadgeVersion：稳定版无 --，预发布版还原 -- 并剥离颜色码", () => {
  assert.equal(decodeShieldsBadgeVersion("0.4.0-4b6bfb"), "0.4.0");
  assert.equal(decodeShieldsBadgeVersion("0.4.0--rc.2-4b6bfb"), "0.4.0-rc.2");
  assert.equal(decodeShieldsBadgeVersion("0.4.0--alpha.1-4b6bfb"), "0.4.0-alpha.1");
  assert.equal(decodeShieldsBadgeVersion("0.4.0--beta-4b6bfb"), "0.4.0-beta");
  assert.equal(decodeShieldsBadgeVersion("0.4.0--rc--1-4B6BFB"), "0.4.0-rc-1");
});

test("verifiedBadgeVersions：从根 README 与插件 README 徽章里抽出版本", () => {
  const text = [
    '<a href="docs/runtime/0.5.0.md"><img src="https://img.shields.io/badge/verified%20on%20DSH-0.5.0-4b6bfb" alt="Verified on DSH 0.5.0"></a>',
    "[![DSH](https://img.shields.io/badge/verified%20on%20DSH-0.4.0--rc.2-4b6bfb)](#compatibility)",
    "[![DSH](https://img.shields.io/badge/verified%20on%20DSH-0.5.0--beta.1-4b6bfb?style=flat)](#x)",
  ].join("\n");
  assert.deepEqual(verifiedBadgeVersions(text), ["0.5.0", "0.4.0-rc.2", "0.5.0-beta.1"]);
});

test("dshVersionReferences：兼容表 DSH 列与显式 DSH 语境识别版本", () => {
  const text = [
    "| Plugin | Verified on DSH | Notes |",
    "|---|---|---|",
    "| 0.6.10 | 0.5.0 | stable |",
    "| 0.6.9 | 0.5.1 | undocumented stable |",
    "| 0.6.8 | 0.5.0-beta.2 | prerelease |",
    "| 0.6.7 | 0.5.5 · plugin 0.6.7 note | notes |",
    "",
    "Compiled for 0.6.0 host; 0.5.0-rc.1 is mentioned bare; DSH 0.5.2 target.",
    "See docs/runtime/0.5.3.md, docs/runtime/0.5.0-rc.2.md and [![DSH](https://img.shields.io/badge/verified%20on%20DSH-0.5.4--alpha.1-4b6bfb)](#compat).",
  ].join("\n");
  assert.deepEqual(dshVersionReferences(text), [
    "0.5.4-alpha.1",
    "0.5.0",
    "0.5.1",
    "0.5.0-beta.2",
    "0.5.5",
    "0.5.0-rc.1",
    "0.5.2",
    "0.5.3",
    "0.5.0-rc.2",
  ]);
  assert.deepEqual(
    dshVersionReferences("| 0.5.0 | verified |\n| 0.5.1 | missing |"),
    ["0.5.0", "0.5.1"],
    "无表头但只有一列版本时按列内容推断",
  );
});

test("dshVersionReferences：无表头 plugin-first 不猜列，插件预发布版不误报", () => {
  assert.deepEqual(
    dshVersionReferences("| 0.6.0 | 0.4.0 |\n| 0.6.1 | 0.4.1 |"),
    [],
    "两列都像版本号的无表头表格无法判断哪列是 DSH，不能固定首列",
  );
  assert.deepEqual(
    dshVersionReferences(
      "| Plugin | Verified on DSH |\n|---|---|\n| 0.6.8-beta.1 | 0.4.0 |\n| 0.6.7-beta.2 | 0.4.1 |",
    ),
    ["0.4.0", "0.4.1"],
    "有表头时只认 DSH 列，插件列的预发布版本不算",
  );
  assert.deepEqual(
    dshVersionReferences(
      "| Plugin | Verified on DSH | Notes |\n|---|---|---|\n| 0.6.8-beta.1 | 0.4.0 | tested on host |",
    ),
    ["0.4.0"],
    "表格内弱语境只截当前单元格，Notes 里的 host 不会把插件列 beta 算进来",
  );
  assert.deepEqual(dshVersionReferences("插件 0.6.8-beta.1 已发布。"), []);
  assert.deepEqual(
    dshVersionReferences("DSH 0.4.0-beta.1 与 DSH 0.4.0-rc.2"),
    ["0.4.0-beta.1", "0.4.0-rc.2"],
    "显式 DSH 语境里的预发布版本仍要识别",
  );
});

test("scanDshVersionReferences：非法版本保留完整 token 并标记 valid=false", () => {
  const text = ["DSH 0.4.0+build.1", "DSH 0.4.0-rc.02", "DSH 0.4.0.0", "DSH 0.4.0-rc.2"].join("\n");
  assert.deepEqual(scanDshVersionReferences(text), [
    { version: "0.4.0+build.1", valid: false },
    { version: "0.4.0-rc.02", valid: false },
    { version: "0.4.0.0", valid: false },
    { version: "0.4.0-rc.2", valid: true },
  ]);
  assert.deepEqual(scanDshVersionReferences("runtime/0.4.0-rc.02.md"), [
    { version: "0.4.0-rc.02", valid: false },
  ]);
  assert.deepEqual(scanDshVersionReferences("runtime/0.4.0+build.1.md"), [
    { version: "0.4.0+build.1", valid: false },
  ]);
});
