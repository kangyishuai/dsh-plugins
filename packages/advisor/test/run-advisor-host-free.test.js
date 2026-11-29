// @ts-check
// 契约：征询编排模块（`lib/run-advisor.js`）必须**不 import 宿主包**。
//
// 抽它的全部理由就是这个：挂在依赖宿主包的 service 类上时，557 行核心逻辑只能靠集成测试与真机
// 观察；host-free 之后才能 `node --test` 直接驱动。一旦有人在里面 `import "@deepseek-ai/…"`，
// 这个模块就再也进不了单测——所以用机器检查钉住。
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

const source = readFileSync(join(import.meta.dirname, "..", "lib", "run-advisor.js"), "utf8");

test("run-advisor.js 不 import 任何宿主包", () => {
  const hostImports = [...source.matchAll(/from "(@deepseek-ai\/[^"]+)"/gu)].map((m) => m[1]);
  assert.deepEqual(hostImports, [], "宿主交互要走注入的端口（recordAdvice 等）");
});

test("宿主交互确实通过端口完成（recordAdvice 是必填参数）", () => {
  assert.match(source, /recordAdvice: \(session: any, payload: Record<string, any>\) => void,/u);
  assert.match(source, /recordAdvice\(session, \{/u);
});
