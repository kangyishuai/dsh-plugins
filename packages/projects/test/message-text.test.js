// @ts-check
// 契约：`messageText` 是包内「消息 → 纯文本」的**唯一**读数器。
//
// 为什么：同一段 8 行逻辑原先在 `overview.js`（`assistantText`）与 `service.js`（`extractText`）
// 各写一份、字节相同、名字不同。它编码的是宿主消息形状这一事实——形状一变要改两处，
// 而两处一起改错也不会报错（各自都有调用方，产出相同的错误）。
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

import { messageText } from "../lib/message-text.js";

const root = join(import.meta.dirname, "..");

test("只取 text 块，按行拼接后 trim", () => {
  assert.equal(
    messageText({
      content: [
        { type: "text", text: " 第一段 " },
        { type: "text", text: "第二段" },
      ],
    }),
    "第一段 \n第二段",
  );
  assert.equal(messageText({ content: [{ type: "text", text: "  单段  " }] }), "单段");
});

test("非 text 块与坏形状一律忽略（不抛）", () => {
  assert.equal(messageText(undefined), "");
  assert.equal(messageText({}), "");
  assert.equal(messageText({ content: "not-an-array" }), "");
  assert.equal(
    messageText({
      content: [{ type: "tool", text: "x" }, { type: "text" }, null, { type: "text", text: 42 }],
    }),
    "",
  );
});

test("包内只有一处实现（不许再有 assistantText / extractText 的同体副本）", () => {
  for (const file of ["lib/overview.js", "lib/service.js"]) {
    const source = readFileSync(join(root, file), "utf8");
    assert.doesNotMatch(
      source,
      /function (assistantText|extractText)\(/u,
      `${file} 不该再定义同体副本（用 message-text.js 的 messageText）`,
    );
  }
});
