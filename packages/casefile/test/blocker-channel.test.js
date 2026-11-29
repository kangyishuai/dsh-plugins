// @ts-check
// 契约（C5）：blocker 走**结构化通道**过线，客户端不再把中文句子当传输格式。
//
// 为什么只能做源码级断言：`service.js` import 了宿主的 `@deepseek-ai/dsh-typert-protocol`
// （单测环境没有这个包），`client.js` 的函数又封在模块加载闭包里——两半都拿不到可直接调用的对象。
// 所以这里守的是**两半的耦合方向**：宿主把 `blockers` 放进 `details`，客户端读 `details.blockers`。
//
// 旧做法（客户端按「：」「、」「:」解析消息）坏在哪：文案一改（标点、措辞、翻译）解析就静默失效，
// 界面开始显示内部令牌（`no-fresh-check`）——用户看不懂，但没有任何测试会红。
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

const root = join(import.meta.dirname, "..");
const SERVICE = readFileSync(join(root, "lib", "service.js"), "utf8");
const CLIENT = readFileSync(join(root, "lib", "client.js"), "utf8");

test("宿主把 blockers 放进 RemoteError.details", () => {
  assert.match(
    SERVICE,
    /details\.blockers = anyError\.blockers/u,
    "service.js 的 fail() 必须把 blockers 转发进 details（否则客户端只能解析文案）",
  );
  assert.match(
    SERVICE,
    /new RemoteError\([\s\S]{0,120}\{ details \}/u,
    "RemoteError 要带上 details",
  );
});

test("客户端读结构化 blockers，且不再按标点解析消息", () => {
  assert.match(
    CLIENT,
    /err\?\.details && Array\.isArray\(err\.details\.blockers\)/u,
    "要读 details.blockers",
  );
  // 旧的「按 ：/、 切分消息再翻 token」路径必须消失：它是把文案当协议的实现。
  assert.doesNotMatch(
    CLIENT,
    /message\.lastIndexOf\("："\)[\s\S]{0,200}\.split\("、"\)/u,
    "humanizeError 不该再按标点解析宿主消息",
  );
});

test("所有渲染错误的入口都走 humanizeError（不许有漏网的原样 message）", () => {
  // 有 4 处曾经直接 `setError(err.message)`：那些路径会把内部令牌（`open-obligations`）与
  // `[code]` 前缀原样甩给用户——同一份错误，一处好看一处难看。
  assert.doesNotMatch(
    CLIENT,
    /setError\(err\?\.message/u,
    "渲染错误必须统一走 humanizeError（结构化 blockers + 去 [code] 前缀）",
  );
});
