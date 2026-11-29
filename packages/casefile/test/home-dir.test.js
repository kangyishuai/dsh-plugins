// @ts-check
// 契约：主目录解析只有一处（`paths.js` 的 `homeDir`），且优先级与跨平台回退写死在这里。
//
// 为什么：`spec-actions.js` 曾直接写 `process.env.HOME ?? process.env.USERPROFILE` 两处。
// 这有两个问题：① 测试无法注入（`paths.js` 的其它函数都支持 `env`/`home` 注入）；
// ② 跨平台回退规则各写一份，改一处忘一处就分叉。
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

import { homeDir } from "../lib/paths.js";

const root = join(import.meta.dirname, "..");

test("homeDir：HOME 优先，其次 USERPROFILE，最后注入的 home", () => {
  assert.equal(
    homeDir({ HOME: "/home/me", USERPROFILE: "C:\\Users\\me" }, "/fallback"),
    "/home/me",
  );
  assert.equal(homeDir({ USERPROFILE: "C:\\Users\\me" }, "/fallback"), "C:\\Users\\me");
  assert.equal(homeDir({}, "/fallback"), "/fallback");
  // 空串不算命中（CI 上常见 `HOME=""`）
  assert.equal(homeDir({ HOME: "" }, "/fallback"), "/fallback");
});

test("宿主代码不再直接读 process.env.HOME / USERPROFILE（只允许 paths.js）", () => {
  const offenders = [];
  const files = [
    "lib/spec-actions.js",
    "lib/actions.js",
    "lib/audit.js",
    "lib/autonomy-actions.js",
  ];
  for (const rel of files) {
    let source;
    try {
      source = readFileSync(join(root, rel), "utf8");
    } catch {
      continue;
    }
    if (/process\.env\.(HOME|USERPROFILE)/u.test(source)) offenders.push(rel);
  }
  assert.deepEqual(offenders, [], `这些文件应改用 paths.js 的 homeDir()：${offenders.join(", ")}`);
});
