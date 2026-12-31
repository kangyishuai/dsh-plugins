// @ts-check
// 项目内容文件（人可读、可 git 管理）的读取。
// 布局：<dataRoot>/<projectId>/instructions.md 与 memory/MEMORY.md。
// 只读，不创建；缺文件返回空串（不当作错误）。全部读取都经 private-storage.js 守卫：
// 符号链接/越界/非普通文件 fail-closed（不跟随）；硬链接只读允许（不改 inode）。

import { join } from "node:path";

import { instructionsPath, memoryDir, memoryIndexPath, projectDir } from "./memory-layout.js";
import {
  lstatPrivateEntrySync,
  readdirPrivateSync,
  readPrivateFileSync,
  statPrivateFileSync,
} from "./private-storage.js";

/** 单个文件最多读这么多字符：防手滑把大文件塞进每一步的提示词。 */
export const MAX_FILE_CHARS = 64 * 1024;

/** 项目指令的软上限（Claude 的 instructions 计数是 16,000 字符）。 */
export const INSTRUCTION_CHAR_LIMIT = 16_000;

/**
 * @param {string} dataRoot
 * @param {string} file
 * @returns {string}
 */
function readCapped(dataRoot, file) {
  const text = readPrivateFileSync(dataRoot, file);
  if (text === null) return "";
  return text.length <= MAX_FILE_CHARS
    ? text
    : `${text.slice(0, MAX_FILE_CHARS)}\n…（文件过大，已截断）`;
}

/**
 * 文件的大小/更新时间；缺文件返回 null——**没有**和「空文件」是两件事。
 * @param {string} dataRoot
 * @param {string} file
 * @returns {{bytes: number, updatedAt: string} | null}
 */
function statSafe(dataRoot, file) {
  const stat = statPrivateFileSync(dataRoot, file);
  if (stat === null) return null;
  return { bytes: Number(stat.size) || 0, updatedAt: stat.mtime.toISOString() };
}

/**
 * 读一个项目的常设规则与记忆索引，并附带两份文件的 stat（UI 的计数与「更新于」用）。
 * @param {string} dataRoot
 * @param {string} projectId
 * @returns {{ instructions: string, memoryIndex: string, dir: string, instructionsStat: {bytes: number, updatedAt: string} | null, memoryStat: {bytes: number, updatedAt: string} | null }}
 */
export function readProjectFiles(dataRoot, projectId) {
  const dir = projectDir(dataRoot, projectId);
  const instructionsFile = instructionsPath(dataRoot, projectId);
  const memoryFile = memoryIndexPath(dataRoot, projectId);
  return {
    dir,
    instructions: readCapped(dataRoot, instructionsFile).trim(),
    memoryIndex: readCapped(dataRoot, memoryFile).trim(),
    instructionsStat: statSafe(dataRoot, instructionsFile),
    memoryStat: statSafe(dataRoot, memoryFile),
  };
}

/**
 * 列 memory 目录里的文件（Claude 的 Memory files 列表：名字 + 更新于）。
 * 枚举走守卫；目录缺失返回 []；未知符号链接/非普通文件跳过（不跟随、不 stat 目标）。
 * @param {string} dataRoot @param {string} projectId
 * @returns {Array<{ name: string, bytes: number, updatedAt: string }>}
 */
export function listMemoryFiles(dataRoot, projectId) {
  const dir = memoryDir(dataRoot, projectId);
  const entries = readdirPrivateSync(dataRoot, dir);
  const out = [];
  for (const entry of entries) {
    if (entry.isFile() !== true) continue;
    const file = join(dir, entry.name);
    // 枚举后复查：符号链接/非普通文件跳过（不 stat 链接目标）。
    const info = lstatPrivateEntrySync(dataRoot, file);
    if (info === null || info.isSymbolicLink() || !info.isFile()) continue;
    const stat = statPrivateFileSync(dataRoot, file);
    if (stat === null) continue;
    out.push({
      name: String(entry.name),
      bytes: Number(stat.size) || 0,
      updatedAt: stat.mtime.toISOString(),
    });
  }
  // 用码点序（localeCompare 会把小写排在大写前，跨环境不稳定）
  return out.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}
