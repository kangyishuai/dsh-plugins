// @ts-check
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const SCOPE = "@kangyishuai";
export const PREFIX = `${SCOPE}/dsh-`;
export const REPO_ROOT = resolve(fileURLToPath(new URL("../..", import.meta.url)));

/** kebab-case 目录名：小写字母开头，字母数字和连字符 */
export const NAME_RE = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;

/**
 * pnpm new 和 pnpm check 共用的插件路径规则。
 * @param {string} name
 */
export function pluginLabelRule(name) {
  return `"plugin:${name}":
  - changed-files:
      - any-glob-to-any-file: "packages/${name}/**"`;
}

/**
 * 按仓库 .github 配置的顶层键分块，忽略空行和注释，保留子项缩进。
 * @param {string} source
 */
export function githubConfigBlocks(source) {
  return source
    .split(/\r?\n/u)
    .map((line) => line.replace(/(?:^|\s+)#.*$/u, "").trimEnd())
    .filter(Boolean)
    .join("\n")
    .split(/\n(?=\S)/u);
}

/** @param {string} kebab */
export function toCamel(kebab) {
  return kebab.replace(/-([a-z0-9])/g, (_, c) => c.toUpperCase());
}

/**
 * kebab-case 目录名 → 宿主建议的 sentence-case 显示名（只把第一个词首字母大写）。
 * 用于脚手架生成的 locale `meta.title` 占位：`hello-world` → `Hello world`。
 * @param {string} kebab
 */
export function toTitle(kebab) {
  return kebab
    .split("-")
    .map((word, index) => (index === 0 ? `${word.charAt(0).toUpperCase()}${word.slice(1)}` : word))
    .join(" ");
}

/**
 * 列出 packages/ 下的插件目录（跳过以 . 或 _ 开头的）
 * @param {string} root
 */
export function listPluginDirs(root) {
  const dir = join(root, "packages");
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true })
    .filter((d) => d.isDirectory() && !/^[._]/.test(d.name))
    .map((d) => d.name)
    .sort();
}

/** @param {string} file */
export function readJson(file) {
  return JSON.parse(readFileSync(file, "utf8"));
}

/**
 * 是否作为入口脚本运行（不依赖 import.meta.main，兼容 Node 22.19）
 * @param {string} metaUrl
 */
export function isMain(metaUrl) {
  return Boolean(process.argv[1]) && resolve(process.argv[1]) === fileURLToPath(metaUrl);
}
