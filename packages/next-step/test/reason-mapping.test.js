// @ts-check
// 「生成失败/跳过原因」的**契约对账**：host 会发出的每个 reason，客户端都得有展示映射。
//
// 为什么需要：host 侧 reason 是纯字符串（`gates.js` 的 cheapSkipReason、`generation-recovery`、
// 各条失败分支），客户端 `RETRY_ERROR_KEYS` 是手抄的映射表。新增一条 reason 而忘了加映射时，
// 界面会落到 `error.failed` 兜底——**看起来正常，但用户永远看不到具体原因**，且没有任何测试会红。
// 这条测试把这个缺口补上：host 发出的 reason ⊆ 客户端映射表 ∪ 明确的兜底集合。
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const libDir = join(here, "..", "lib");
const clientSource = readFileSync(join(libDir, "client.js"), "utf8");
const zh = JSON.parse(readFileSync(join(here, "..", "locale", "zh.json"), "utf8"));
const en = JSON.parse(readFileSync(join(here, "..", "locale", "en.json"), "utf8"));

/**
 * host 侧会**作为生成结果**返回的 reason（扫 `reason: "x"` 字面量）。
 *
 * 排除 `gates.js`（cheapSkipReason：不出卡的跳过原因）与 `turn-dispatch.js`（`consider:false` 的
 * 「这一轮不判定」原因，如 `subagent` / `no-turn`）——两者都在界面里**原样展示**，不需要映射表。
 * 只剩 `service.js`：它返回的是**失败**原因，必须能翻译成用户可读文案。
 */
function hostReasons() {
  /** @type {Set<string>} */
  const found = new Set();
  for (const name of readdirSync(libDir)) {
    if (!name.endsWith(".js") || name !== "service.js") continue;
    const source = readFileSync(join(libDir, name), "utf8");
    for (const match of source.matchAll(/reason: "([a-z0-9-]+)"/gu)) found.add(match[1]);
  }
  return found;
}

/**
 * 客户端的两张映射表：`ERROR_KEYS`（RPC 失败）与 `RETRY_ERROR_KEYS`（生成失败）。
 * 两张表分开维护是对的（展示位置不同），但**并集**必须覆盖 host 会发出的一切失败原因。
 * @returns {Map<string, string>}
 */
function clientMapping() {
  /** @type {Map<string, string>} */
  const map = new Map();
  for (const table of ["ERROR_KEYS", "RETRY_ERROR_KEYS"]) {
    const block = new RegExp(`let ${table} = \\{([\\s\\S]*?)\\n    \\};`, "u").exec(clientSource);
    assert.ok(block, `client.js 里找不到 ${table}`);
    for (const line of block[1].split("\n")) {
      const m = /^\s*"?([a-z0-9-]+)"?:\s*"([\w.]+)",?$/u.exec(line);
      if (m) map.set(m[1], m[2]);
    }
  }
  return map;
}

test("host 发出的每个 reason 都有客户端映射（否则界面只会显示兜底文案）", () => {
  const mapping = clientMapping();
  const missing = [...hostReasons()].filter((reason) => !mapping.has(reason)).sort();
  assert.deepEqual(
    missing,
    [],
    `这些 reason 客户端没有映射：${missing.join(", ")}。加进 lib/client.js 的 RETRY_ERROR_KEYS，或确认它们不该展示`,
  );
});

test("客户端映射值得到真实 locale 键（中英都要有）", () => {
  /** @param {any} obj @param {string} [prefix] @returns {string[]} */
  const flatten = (obj, prefix = "") =>
    Object.entries(obj ?? {}).flatMap(([k, v]) =>
      v && typeof v === "object" ? flatten(v, `${prefix}${k}.`) : [`${prefix}${k}`],
    );
  // locale 的命名空间是 `nextStep.*`（client 里 `error.stale` 实际指向 `nextStep.error.stale`）。
  const zhKeys = new Set(flatten(zh.nextStep, "nextStep."));
  const enKeys = new Set(flatten(en.nextStep, "nextStep."));
  for (const [reason, key] of clientMapping()) {
    // client 的 t() 已绑定命名空间，`t("error.stale")` 实际取 `nextStep.error.stale`。
    const full = `nextStep.${key}`;
    assert.ok(zhKeys.has(full), `${reason} → ${key} 在 zh.json 里不存在`);
    assert.ok(enKeys.has(full), `${reason} → ${key} 在 en.json 里不存在`);
  }
});
