// @ts-check
// 项目记忆的**磁盘布局**：唯一权威来源。
//
// 为什么单独一个模块：`<dataRoot>/<projectId>/memory/{MEMORY.md, fragments/*.md}` 这套布局原先
// 在四个文件里各拼一次（memory.js 拼 markdown 链接、memory-store.js 拼绝对路径、
// project-files.js 读两份文件、service.js 写 MEMORY.md 与 instructions.md），
// 连 `"MEMORY.md"` / `"fragments"` 两个字面量都有多份。
// 布局是**数据契约**（用户可能直接去看/改这些文件），所以它只能有一个定义。
//
// 只写常量与纯路径拼接；读写逻辑在 memory-store.js / service.js。

import { join } from "node:path";

/** 项目私有的记忆目录名（相对项目目录）。 */
export const MEMORY_DIR = "memory";

/** 记忆索引文件名（`memory/MEMORY.md`）。 */
export const MEMORY_INDEX_FILE = "MEMORY.md";

/** 记忆碎片目录名（`memory/fragments/`），相对项目目录。 */
export const FRAGMENT_DIR = "fragments";

/** 常设规则文件名（项目目录下）。 */
export const INSTRUCTIONS_FILE = "instructions.md";

/** 记忆索引相对路径（`memory/MEMORY.md`），用于 markdown 链接等相对引用。 */
export const MEMORY_INDEX_REL = `${MEMORY_DIR}/${MEMORY_INDEX_FILE}`;

/** 碎片目录相对路径（`memory/fragments`）。 */
export const FRAGMENT_DIR_REL = `${MEMORY_DIR}/${FRAGMENT_DIR}`;

/**
 * 一个项目的目录。
 * @param {string} dataRoot
 * @param {string} projectId
 * @returns {string}
 */
export function projectDir(dataRoot, projectId) {
  return join(dataRoot, String(projectId ?? ""));
}

/**
 * 常设规则文件路径。
 * @param {string} dataRoot
 * @param {string} projectId
 * @returns {string}
 */
export function instructionsPath(dataRoot, projectId) {
  return join(projectDir(dataRoot, projectId), INSTRUCTIONS_FILE);
}

/**
 * 记忆目录。
 * @param {string} dataRoot
 * @param {string} projectId
 * @returns {string}
 */
export function memoryDir(dataRoot, projectId) {
  return join(projectDir(dataRoot, projectId), MEMORY_DIR);
}

/**
 * 记忆索引文件路径。
 * @param {string} dataRoot
 * @param {string} projectId
 * @returns {string}
 */
export function memoryIndexPath(dataRoot, projectId) {
  return join(memoryDir(dataRoot, projectId), MEMORY_INDEX_FILE);
}

/**
 * 记忆碎片目录。
 * @param {string} dataRoot
 * @param {string} projectId
 * @returns {string}
 */
export function fragmentDir(dataRoot, projectId) {
  return join(memoryDir(dataRoot, projectId), FRAGMENT_DIR);
}
