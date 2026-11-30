// @ts-check
// 契约：客户端那份「设置默认值 / 夹紧区间 / 金额位数」必须与 host 的权威表一致。
//
// 为什么客户端会有副本：设置面板首屏要在 host 回包之前就先画出输入框，所以必须自带一份默认值。
// 官方口径是「能由 host 回传就不要手抄」，但首屏这件事做不到——那就退一步：**用手抄 + 对账测试**。
// 曾经的真实漂移：客户端缺 `immuneTurns`/`tiers`/`confirmedHosts`/`pairingEnforcement`/`timeoutMs`
// 五个键，且金额位数与 host 不一致——这些都不会报错，只会让面板显示与实际保存值不一样。
import assert from "node:assert";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

import { DEFAULT_SETTINGS, INT_LIMITS, MONEY_LIMITS, RATE_LIMIT } from "../lib/settings.js";

const here = path.dirname(fileURLToPath(import.meta.url));

/** 从 client.js 源码里取出三张表（对象字面量 → 求值）。 */
function loadClientTables() {
  const source = fs.readFileSync(path.join(here, "..", "lib", "client.js"), "utf8");
  /**
   * @param {string} name
   * @returns {any}
   */
  const tableOf = (name) => {
    const match = new RegExp(`(?:let|const) ${name} = \\{([\\s\\S]*?)\\n\\s*\\};`, "u").exec(
      source,
    );
    assert.ok(match, `client.js 里找不到 ${name}`);
    // 用 vm 求值对象字面量：比正则解析值更可靠（数组/布尔/null 都能原样还原）。
    return vm.runInNewContext(`({${match[1]}})`, {}, { timeout: 1000 });
  };
  return {
    settingsDefaults: tableOf("SETTINGS_DEFAULTS"),
    settingsLimits: tableOf("SETTINGS_LIMITS"),
    settingsMoneyFields: tableOf("SETTINGS_MONEY_FIELDS"),
  };
}

const clientTest = loadClientTables();

describe("advisor 设置：客户端副本与 host 权威表一致", () => {
  it("客户端默认值的键是 host 键的子集（不许自创字段）", () => {
    const hostKeys = new Set(Object.keys(DEFAULT_SETTINGS));
    const extra = Object.keys(clientTest.settingsDefaults).filter((key) => !hostKeys.has(key));
    assert.deepEqual(extra, [], `客户端自创了 host 没有的字段：${extra.join(", ")}`);
  });

  it("共有字段的默认值必须逐项相等", () => {
    for (const [key, value] of Object.entries(clientTest.settingsDefaults)) {
      assert.deepEqual(
        value,
        /** @type {any} */ (DEFAULT_SETTINGS)[key],
        `默认值漂移：${key}（client=${JSON.stringify(value)}）`,
      );
    }
  });

  it("夹紧区间与 host 的 INT_LIMITS / MONEY_LIMITS / RATE_LIMIT 一致", () => {
    // host 的整数字段是 `[min, max]` 数组，金额字段是 `{ min, max, digits }` 对象 —— 先归一。
    /** @param {any} value @returns {{ min: number, max: number }} */
    const rangeOf = (value) =>
      Array.isArray(value) ? { min: value[0], max: value[1] } : { min: value.min, max: value.max };
    /** @type {Record<string, any>} */
    const host = { ...INT_LIMITS, ...MONEY_LIMITS, usdToCny: RATE_LIMIT };
    for (const [key, range] of Object.entries(clientTest.settingsLimits)) {
      const authoritative = host[key];
      assert.ok(authoritative, `客户端给 host 没有的字段设了区间：${key}`);
      assert.deepEqual(
        { min: range[0], max: range[1] },
        rangeOf(authoritative),
        `区间漂移：${key}`,
      );
    }
    // 反方向不强制：客户端只渲染自己那部分字段（例如 immuneTurns / timeoutMs 是 host 内部参数），
    // 少几个区间不算漂移；但只要它设了区间，就必须与 host 完全一致（上一轮已覆盖）。
  });

  it("金额字段的小数位与 host 一致", () => {
    for (const [key, digits] of Object.entries(clientTest.settingsMoneyFields)) {
      const authoritative =
        key === "usdToCny" ? RATE_LIMIT : /** @type {any} */ (MONEY_LIMITS)[key];
      assert.ok(authoritative, `客户端把非金额字段当金额：${key}`);
      assert.equal(digits, authoritative.digits, `小数位漂移：${key}`);
    }
  });
});
