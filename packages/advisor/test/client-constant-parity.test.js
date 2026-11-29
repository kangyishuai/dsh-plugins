// @ts-check
// client 半（classic script）与 host 半的**手抄常量**对照。
//
// 为什么手抄：client 是 classic script，不能 import host 模块。`COMMAND_NAME` 决定
// 命令行的名字（`/advisor`），client 用它做锚点与提示文案；两边不一致时，用户看到的名字
// 和实际注册的斜杠命令会对不上——这类漂移不会报错，只会「看起来没反应」。
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { COMMAND_NAME } from "../lib/command-text.js";

const here = dirname(fileURLToPath(import.meta.url));
const clientSource = readFileSync(join(here, "..", "lib", "client.js"), "utf8");

test("命令名：client 与 host 的 COMMAND_NAME 一致（否则斜杠命令对不上）", () => {
  const match = /(?:var|let|const)\s+COMMAND_NAME\s*=\s*"([^"]+)"/u.exec(clientSource);
  assert.ok(match, "client.js 里找不到 COMMAND_NAME");
  assert.equal(match[1], COMMAND_NAME);
});
