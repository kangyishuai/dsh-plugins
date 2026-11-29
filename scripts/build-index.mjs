#!/usr/bin/env node
import { mkdir, readFile, writeFile } from "node:fs/promises";
// @ts-check
// CLI 入口：从 npm registry 重建插件索引源（`build/index.json`），或 `--check` 离线校验。
//
// 库部分（校验、图标内联、版本挑选、索引构造）在 lib/index-build.mjs —— 它是**可导入的库**，
// `smoke-index.mjs` 与单测都直接用它；这里只留参数解析、落盘与终端输出。
import { join, resolve } from "node:path";

import {
  buildIndex,
  checkIcons,
  checkMeta,
  collectPackages,
  DEFAULT_OUT,
  DEFAULT_REGISTRY,
  fetchPackument,
  iconDrift,
  isFormalPlugin,
  localIconAudit,
  missingPublishedVersions,
  readMetaFile,
  validateIndex,
} from "./lib/index-build.mjs";
import { isMain, REPO_ROOT } from "./lib/repo.mjs";

/**
 * CLI 入口。
 * @param {string[]} argv
 */
export async function main(argv = process.argv.slice(2)) {
  const check = argv.includes("--check");
  const outAt = argv.indexOf("--out");
  const out = resolve(
    REPO_ROOT,
    outAt === -1 ? DEFAULT_OUT : /** @type {string} */ (argv[outAt + 1]),
  );
  const registryAt = argv.indexOf("--registry");
  const registry =
    registryAt === -1 ? DEFAULT_REGISTRY : /** @type {string} */ (argv[registryAt + 1]);
  const meta = await readMetaFile(join(REPO_ROOT, "scripts", "index-meta.json"));
  /** @type {ReturnType<typeof collectPackages>} */
  let manifests;
  try {
    manifests = collectPackages(REPO_ROOT);
  } catch (error) {
    console.error(`读取 packages/ 失败：${/** @type {Error} */ (error).message}`);
    return 1;
  }

  const drift = checkMeta(manifests, meta);
  if (drift.length > 0) {
    console.error("scripts/index-meta.json 与 packages/ 不一致：");
    for (const line of drift) console.error(`  - ${line}`);
    return 1;
  }

  // 图标审计放在联网之前：正式插件缺图标/转换写坏时直接失败，不浪费几分钟去拉 registry。
  const iconIssues = checkIcons(manifests, meta);
  for (const warning of iconIssues.warnings) console.warn(`warn: ${warning}`);
  const localIcons = localIconAudit(manifests);
  const iconErrors = [...iconIssues.errors, ...localIcons.errors];
  if (iconErrors.length > 0) {
    console.error("插件图标不能写进索引：");
    for (const line of iconErrors) console.error(`  - ${line}`);
    return 1;
  }
  const iconSummary = `${localIcons.icons.length} 个图标（源文件合计 ${localIcons.totalBytes} B）`;

  if (check) {
    // 离线：meta 一致性 + 图标内联自检 +（存在时的）输出文件结构与图标字节核对，不联网。
    try {
      const existing = JSON.parse(await readFile(out, "utf8"));
      validateIndex(existing);
      // 只有正式插件（登记且非 0.0.0）必须出现在索引里；0.0.0 脚手架还没发版不硬报错。
      const formalNames = new Set(
        manifests
          .filter((manifest) => isFormalPlugin(manifest, meta))
          .map((manifest) => manifest.name),
      );
      const comparison = iconDrift(existing, manifests, formalNames);
      if (comparison.errors.length > 0) {
        console.error(`${out} 与本地包不一致：`);
        for (const line of comparison.errors) console.error(`  - ${line}`);
        return 1;
      }
      console.log(
        `check: ${out} 是合法的 format 1 索引（${existing.plugins.length} 个插件）；${comparison.icons.length} 个图标与本地图标文件逐字节一致（合计 ${comparison.totalBytes} B）`,
      );
    } catch (error) {
      if (/** @type {any} */ (error)?.code !== "ENOENT") throw error;
      console.log(
        `check: meta 一致；${iconSummary}可内联；还没有生成 ${out}（发版时由 workflow 生成）`,
      );
    }
    return 0;
  }

  /** @type {Map<string, any>} */
  const packuments = new Map();
  for (const manifest of manifests)
    packuments.set(manifest.name, await fetchPackument(manifest.name, { registry }));

  // 等每个包声明的版本都出现在 registry 上。
  //
  // 为什么不用固定次数：npm 的**元数据**与 **tarball/CDN** 分开传播，实测能差好几分钟。
  // 0.9.0 发版时固定 12 次 × 20s（共 4 分钟）就用完了，工作流报"等不到版本"而失败，
  // 只能人工重跑。改成指数退避 + 总预算（默认 15 分钟），并在每次重试时打印已等时长。
  const waitBudgetMs = Number(process.env.INDEX_VERSION_WAIT_MS ?? 15 * 60_000);
  const waitStartMs = Date.now();
  let delayMs = Number(process.env.INDEX_VERSION_DELAY_MS ?? 5_000);
  const maxDelayMs = 60_000;
  for (;;) {
    const missing = missingPublishedVersions(manifests, packuments);
    if (missing.length === 0) break;
    const waitedMs = Date.now() - waitStartMs;
    if (waitedMs + delayMs > waitBudgetMs) {
      throw new Error(
        `等不到这些版本出现在 npm（已等 ${Math.round(waitedMs / 1000)}s，预算 ${Math.round(
          waitBudgetMs / 1000,
        )}s）：${missing
          .map((item) => `${item.name}@${item.version}（registry 上是 ${item.latest}）`)
          .join("、")}`,
      );
    }
    console.log(
      `等待 registry 传播（已等 ${Math.round(waitedMs / 1000)}s，下次再等 ${Math.round(
        delayMs / 1000,
      )}s）：${missing.map((item) => `${item.name}@${item.version}`).join("、")}`,
    );
    await new Promise((resolve) => setTimeout(resolve, delayMs));
    delayMs = Math.min(maxDelayMs, Math.round(delayMs * 2));
    for (const item of missing) {
      packuments.set(item.name, await fetchPackument(item.name, { registry }));
    }
  }

  const index = buildIndex({ manifests, meta, packuments });
  await mkdir(join(out, ".."), { recursive: true });
  // 压缩成一行：宿主读取有 15 秒预算，缩进纯属浪费带宽。
  const body = `${JSON.stringify(index)}\n`;
  await writeFile(out, body);
  /** @type {{ name: string, icon?: string, versions: { version: string }[] }[]} */
  const plugins = index.plugins;
  const versionCount = plugins.reduce((sum, plugin) => sum + plugin.versions.length, 0);
  console.log(
    `wrote ${out}：${plugins.length} 个插件 / ${versionCount} 个版本 / ${iconSummary}；内联图标的索引共 ${Buffer.byteLength(body)} B`,
  );
  for (const plugin of plugins) {
    console.log(
      `  ${plugin.name.padEnd(42)} ${plugin.versions[0].version}（${plugin.versions.length} 个版本）`,
    );
  }
  return 0;
}

if (isMain(import.meta.url)) {
  process.exitCode = await main();
}
