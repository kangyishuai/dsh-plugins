// @ts-check
// **chunk 清单与实现的对账守卫**（ADR 0030）。
//
// 为什么需要：client 半已经按 ADR 0030 拆成多片 chunk（projects 16 片 + advisor 2 片 …），
// 文档里那张清单是「下一个 agent 的地图」。地图一过期就开始骗人（多一个没登记的，读者以为不存在；
// 少一个已删的，读者去找空文件）。这条守卫把 ADR 0030 里出现的 chunk 名与磁盘上的实际文件双向对账。
//
// 覆盖面：**所有包的 `lib/client.*.js`**（跨插件推广后不再只盯 projects）。
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, "..", "..");
const ADR = join(ROOT, "docs", "adr", "0030-client-half-chunk-split.md");
// 只认真正的 chunk：`client.<name>.js`，且排除测试文件（`client.test.js` 之类）。
const CHUNK_NAME = /^client\.(?!test\.)[A-Za-z0-9._-]+\.js$/u;

/**
 * 文档里作为**示例**出现的文件名（命名规则讲解 / 代码片段），不是真实登记。
 * 新增示例名要加到这里并注明出处。
 */
const DOC_EXAMPLE_NAMES = new Set(["client.settings.js"]);

/** ADR 0030 正文/表格里出现的 chunk 名（反引号包住的文件名，可能带 `lib/` 前缀）。 */
function registeredChunks() {
  const text = readFileSync(ADR, "utf8");
  const rows = [...text.matchAll(/`(?:lib\/)?(client\.[A-Za-z0-9._-]+\.js)`/gu)]
    .map((m) => m[1])
    .filter((name) => CHUNK_NAME.test(name) && !DOC_EXAMPLE_NAMES.has(name));
  return new Set(rows);
}

/** 所有包 `lib/` 下真实存在的 chunk 文件名。 */
function actualChunks() {
  /** @type {Set<string>} */
  const out = new Set();
  for (const pkg of readdirSync(join(ROOT, "packages"), { withFileTypes: true })) {
    if (!pkg.isDirectory()) continue;
    const lib = join(ROOT, "packages", pkg.name, "lib");
    if (!existsSync(lib)) continue;
    for (const name of readdirSync(lib)) {
      if (CHUNK_NAME.test(name)) out.add(name);
    }
  }
  return out;
}

test("ADR 0030 里提到的 chunk 与各包 lib/ 实际文件一致（多一个/少一个都红）", () => {
  const registered = registeredChunks();
  const actual = actualChunks();
  /** @type {string[]} */
  const problems = [];
  for (const name of actual) {
    if (!registered.has(name)) problems.push(`未登记：${name}（新增 chunk 要写进 ADR 0030）`);
  }
  for (const name of registered) {
    if (!actual.has(name)) problems.push(`已删除仍登记：${name}（删 chunk 要同步 ADR 0030）`);
  }
  assert.deepEqual(problems, []);
});

/** 每个包的 client 半与它的 chunk 清单。 */
function clientHalves() {
  /** @type {{ pkg: string, client: string, chunks: string[] }[]} */
  const out = [];
  for (const pkg of readdirSync(join(ROOT, "packages"), { withFileTypes: true })) {
    if (!pkg.isDirectory()) continue;
    const lib = join(ROOT, "packages", pkg.name, "lib");
    if (!existsSync(join(lib, "client.js"))) continue;
    out.push({
      pkg: pkg.name,
      client: readFileSync(join(lib, "client.js"), "utf8"),
      chunks: readdirSync(lib).filter((name) => CHUNK_NAME.test(name)),
    });
  }
  return out;
}

/** key 与文件名 camelCase 不一致、但已登记的例外（历史命名，probe / 文档都在用）。 */
const KEY_EXCEPTIONS = {
  "packages/artifacts/lib/client.js": { "client.library.js": "artifactsLibrary" },
};

/** @param {string} file @returns {string} */
function camelOf(file) {
  return file
    .replace(/^client\./u, "")
    .replace(/\.js$/u, "")
    .replace(/-([a-z])/gu, (_, ch) => ch.toUpperCase());
}

/** 从 client.js 里扫出所有 loadClientChunk("<key>", "./<file>" 声明。 */
function loadDeclarations(client) {
  /** @type {{ key: string, file: string }[]} */
  const out = [];
  const marker = 'loadClientChunk("';
  let at = client.indexOf(marker);
  while (at >= 0) {
    const keyStart = at + marker.length;
    const keyEnd = client.indexOf('"', keyStart);
    if (keyEnd < 0) break;
    const fileStart = client.indexOf('"./', keyEnd);
    if (fileStart < 0) break;
    const fileEnd = client.indexOf('"', fileStart + 3);
    if (fileEnd < 0) break;
    out.push({ key: client.slice(keyStart, keyEnd), file: client.slice(fileStart + 3, fileEnd) });
    at = client.indexOf(marker, fileEnd);
  }
  return out;
}

test("chunk 装载协议单一实现：每个 client.js 只有一处 require.async，且每片 chunk 恰有一条 loadClientChunk 声明", () => {
  // ADR 0030 的装载协议是跨包规范副本（cross-cutting.md「client-chunk-loader」，ARCH008 锁）。
  // 这条守卫守协议的三件事：唯一 require.async、声明与 chunk 文件一一对应、key 与 probe 判据一致。
  /** @type {string[]} */
  const problems = [];
  for (const { pkg, client, chunks } of clientHalves()) {
    if (chunks.length === 0) continue;
    const asyncCalls = client.match(/require\.async\(/gu) ?? [];
    if (asyncCalls.length !== 1) {
      problems.push(
        pkg +
          ": client.js 里有 " +
          asyncCalls.length +
          " 处 require.async（只允许 loadClientChunk 里那一处）",
      );
    }
    const declarations = loadDeclarations(client);
    if (declarations.length !== chunks.length) {
      problems.push(
        pkg +
          ": loadClientChunk 声明 " +
          declarations.length +
          " 条，chunk 文件 " +
          chunks.length +
          " 个",
      );
    }
    /** @type {Set<string>} */
    const seen = new Set();
    for (const { key, file } of declarations) {
      if (seen.has(file)) problems.push(pkg + ": chunk " + file + " 被声明多次");
      seen.add(file);
      if (!chunks.includes(file)) problems.push(pkg + ": 声明了不存在的 chunk " + file);
      const exception = KEY_EXCEPTIONS["packages/" + pkg + "/lib/client.js"]?.[file];
      if (exception === undefined && key !== camelOf(file)) {
        problems.push(pkg + ": " + file + " 的 key 应为 " + camelOf(file) + "，实际 " + key);
      }
      if (exception !== undefined && key !== exception) {
        problems.push(pkg + ": " + file + " 的历史 key 应为 " + exception + "，实际 " + key);
      }
    }
    for (const file of chunks) {
      if (!seen.has(file)) problems.push(pkg + ": chunk " + file + " 没有被 loadClientChunk 声明");
    }
    if (!client.includes("// >>> canonical:start client-chunk-loader")) {
      problems.push(pkg + ": client.js 缺少 client-chunk-loader 规范副本标记");
    }
  }
  assert.deepEqual(problems, [], "chunk 装载协议偏离：\n" + problems.join("\n"));
});

test("chunk 就绪机制只在规范副本里实现（不用它的包不复制）", () => {
  // ADR 0030 的真机教训（#453 / #469）：chunk 异步到货，惰性包装必须主动重渲染一次。
  // 机制锁在 cross-cutting.md「client-chunk-ready」；这条守卫只允许「规范副本 + 调用」，
  // 不允许任何包再写第二份 markChunkReady / useChunkReady。
  /** @type {string[]} */
  const problems = [];
  for (const { pkg, client } of clientHalves()) {
    const definitions = (client.match(/function markChunkReady\(/gu) ?? []).length;
    const hooks = (client.match(/function useChunkReady\(/gu) ?? []).length;
    if (definitions === 0 && hooks === 0) continue;
    if (definitions !== 1 || hooks !== 1) {
      problems.push(
        pkg +
          ": 就绪机制只能有一份实现（markChunkReady " +
          definitions +
          " / useChunkReady " +
          hooks +
          "）",
      );
      continue;
    }
    if (!client.includes("// >>> canonical:start client-chunk-ready")) {
      problems.push(pkg + ": 用了就绪机制但缺少 client-chunk-ready 规范副本标记");
    }
  }
  assert.deepEqual(problems, [], "chunk 就绪机制偏离：\n" + problems.join("\n"));
});
