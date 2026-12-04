// @ts-check
// 源码区域截取（projects 的「接线守卫」测试用）：从源码里截出一个函数/方法体，再对它做文本断言。
// 背景：service-wiring-guards.test.js 原先有 6 个几乎相同的局部 helper，各绑定一个源码常量；
// 新增一个被守卫的模块就要再抄一份。这里收敛成两个通用函数。
import assert from "node:assert/strict";

/**
 * 截出一个顶层函数体（async/普通皆可），到下一个同级 function / return { 为止。
 * @param {string} source
 * @param {string} name
 * @param {string} [label] 报错时展示的模块名
 * @returns {string}
 */
export function functionRegion(source, name, label = "源码") {
  const asyncAt = source.indexOf(`async function ${name}(`);
  const start = asyncAt >= 0 ? asyncAt : source.indexOf(`function ${name}(`);
  assert.ok(start >= 0, `找不到 ${label} 函数 ${name}`);
  const rest = source.slice(start + 1);
  const boundaries = ["\n  async function ", "\n  function ", "\n  return {"];
  const candidates = boundaries
    .map((boundary) => rest.indexOf(boundary, 1))
    .filter((index) => index > 0);
  return rest.slice(0, candidates.length > 0 ? Math.min(...candidates) : rest.length);
}

/**
 * 截出一个类方法体（async/同步皆可），到下一个同级方法/注释/构造函数为止。
 * @param {string} source
 * @param {string} name
 * @returns {string}
 */
export function methodRegion(source, name) {
  const asyncStart = source.indexOf(`async ${name}(`);
  const syncStart = source.indexOf(`\n  ${name}(`);
  const start = asyncStart >= 0 ? asyncStart : syncStart;
  assert.ok(start >= 0, `找不到方法 ${name}`);
  const rest = source.slice(start + 1);
  const boundaries = ["\n  async ", "\n  /**", "\n  constructor("];
  const candidates = boundaries
    .map((boundary) => rest.indexOf(boundary, 1))
    .filter((index) => index > 0);
  return rest.slice(0, candidates.length > 0 ? Math.min(...candidates) : rest.length);
}
