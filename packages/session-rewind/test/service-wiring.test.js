// @ts-check
// 启动/诊断接线守卫（源码级）：service.js 依赖只在宿主里存在的包，单测不能直接 import。
// 锁住「构造器激活启动维护」「启动维护委托 startup.js」「health 初始化并把
// pluginVersion/initError 交给 buildHealth」——删掉任意一条接线，启动/诊断的单测仍会绿，这里会红。
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { classBodyOf } from "../../../scripts/lib/remote-contracts.mjs";

const serviceSource = readFileSync(new URL("../lib/service.js", import.meta.url), "utf8");
const classBody = classBodyOf(serviceSource, "SessionRewindService");

/**
 * 取类里某个方法的花括号配平方法体文本。
 * @param {string} name
 * @returns {string}
 */
function methodBodyOf(name) {
  const header = new RegExp(`^  (?:async )?${name}\\s*\\([^\\n]*\\)\\s*\\{`, "mu").exec(classBody);
  assert.ok(header, `找不到方法 ${name}`);
  let depth = 0;
  const start = header.index + header[0].length - 1;
  for (let i = start; i < classBody.length; i += 1) {
    if (classBody[i] === "{") depth += 1;
    else if (classBody[i] === "}") {
      depth -= 1;
      if (depth === 0) return classBody.slice(start, i + 1);
    }
  }
  throw new Error(`方法 ${name} 的花括号不配平`);
}

test("构造器激活时会启动 startupMaintenance", () => {
  const constructorBody = methodBodyOf("constructor");
  assert.match(constructorBody, /void this\.startupMaintenance\(\);/u);
});

test("startupMaintenance 委托 startup.js 编排（真实 store + cleanup/GC 回调）", () => {
  assert.match(
    serviceSource,
    /import\s*\{[^}]*initializePrivateStorage[^}]*runStartupMaintenance[^}]*\}\s*from\s*"\.\/startup\.js"/u,
  );
  const body = methodBodyOf("startupMaintenance");
  assert.match(body, /await runStartupMaintenance\(\s*\{/u);
  assert.match(body, /store:\s*this\.store/u);
  assert.match(body, /logger:\s*this\.ctx\?\.logger\s*\?\?\s*console/u);
  assert.match(body, /cleanupOrphans:\s*\(\)\s*=>\s*this\.cleanupOrphans\(\)/u);
  assert.match(body, /collectBlobs:\s*\(\)\s*=>\s*this\.collectBlobs\(\)/u);
});

test("health 初始化私有存储并把 pluginVersion/initError 传给 buildHealth", () => {
  assert.match(
    serviceSource,
    /import\s*\{[^}]*\bbuildHealth\b[^}]*\bPLUGIN_VERSION\b[^}]*\}\s*from\s*"\.\/health\.js"/u,
  );
  const body = methodBodyOf("health");
  assert.match(body, /initializePrivateStorage\(this\.store\)/u);
  assert.match(body, /buildHealth\(\{/u);
  assert.match(body, /pluginVersion:\s*PLUGIN_VERSION/u);
  assert.match(body, /init\.ok\s*\?\s*\{\}\s*:\s*\{\s*initError:\s*init\.error\s*\}/u);
});
