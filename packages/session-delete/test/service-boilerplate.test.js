// @ts-check
// 契约：service 的 Remote 方法**不许**再手写 `try/catch(rethrow)` 样板。
//
// 宿主只认 `RemoteError`（普通 Error 会被网关吞成 `internal`，界面看不到 code）。以前 17 个方法
// 各写一份 `try { … } catch (error) { rethrow(error); }`——漏写一份就让那个端点的错误不可诊断。
// 现在统一走 `asRemote(() => …)`。这条测试守两件事：
//   1. 不出现「try 里只有 return await、catch 里只有 rethrow」的样板；
//   2. `asRemote` 包装的数量与声明的方法数量足够多（防止有人又回到手写）。
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

const serviceSource = readFileSync(join(import.meta.dirname, "..", "lib", "service.js"), "utf8");

test("不再手写 try/catch(rethrow) 样板（统一走 asRemote）", () => {
  // 先剥掉注释：`asRemote` 的文档里就写着这个样板，不剥会永远假红。
  const code = serviceSource.replace(/\/\*[\s\S]*?\*\//gu, "").replace(/^\s*\/\/.*$/gmu, "");
  const boilerplate =
    /try \{\s*return await [\s\S]*?\} catch \(error\) \{\s*rethrow\(error\);\s*\}/u;
  assert.doesNotMatch(code, boilerplate);
});

test("asRemote 的使用面足够宽（Remote 方法基本都走它）", () => {
  const wrapped = [...serviceSource.matchAll(/return asRemote\(/gu)].length;
  assert.ok(wrapped >= 15, `asRemote 只用了 ${wrapped} 处，看起来有人又回去手写样板了`);
});
