// @ts-check
// F37/F3：记忆碎片的磁盘读写（**根目录可注入**，service 与测试共用同一套实现）。
//
// 为什么从 service 抽出来：service 的方法要 ctx、要 store，单测只能靠桩；
// 而「碎片落盘 / 索引改写 / 忘掉」是纯文件系统行为，抽成这里就能用临时目录真跑。
// 布局与 project-files.js 一致：<dataRoot>/<projectId>/memory/{MEMORY.md,fragments/*.md}。
// 所有私有读写都经 private-storage.js 的同步守卫：0700/0600、符号链接与越界 fail-closed、
// 写入拒绝硬链接；枚举不跟随符号链接，缺失保持既有的空结果语义。

import { lstatSync, readdirSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import {
  appendEntry,
  fragmentIndexLine,
  MEMORY_FRAGMENT_MAX_CHARS,
  MEMORY_FRAGMENT_MAX_COUNT,
  normalizeFragmentText,
  normalizeFragmentTitle,
  parseMemoryBlocks,
  previewText,
  removeMemoryBlock,
  uniqueFragmentSlug,
} from "./memory.js";
import { fragmentDir, memoryIndexPath } from "./memory-layout.js";
import {
  assertPrivateDirSync,
  createPrivateFileExclusiveSync,
  ensurePrivateDirSync,
  isProjectsStorageError,
  lstatPrivateEntrySync,
  readdirPrivateSync,
  readPrivateFileSync,
  removePrivateFileSync,
  statPrivateFileSync,
  writePrivateFileAtomicSync,
  writePrivateFileSync,
} from "./private-storage.js";

/** 稳定块 id 的形状（memory.js 的 stableBlockId 是 8 位十六进制）。 */
const BLOCK_ID_PATTERN = /^[0-9a-f]{8}$/u;

/**
 * 合法的碎片 slug：字母/数字/中文/`._-`，且不能是 `..`。
 * @param {unknown} slug
 * @returns {string} 合法返回原值（trim 后），非法返回空串
 */
function normalizeFragmentSlug(slug) {
  const value = String(slug ?? "").trim();
  if (value === "" || value === "." || value === "..") return "";
  if (value.includes("..") || value.includes("/") || value.includes("\\")) return "";
  if (!/^[\p{Letter}\p{Number}._-]+$/u.test(value)) return "";
  return value;
}

/**
 * 目录里合法的碎片文件名（只认 .md、忽略隐藏文件），按名字排序。
 * 传入 root 时走私有存储守卫（目录缺失/越界/符号链接按守卫语义）；不传 root 时仍是安全的
 * 独立目录枚举：不跟随目录/文件符号链接，只返回真实普通文件。
 * @param {string} dir
 * @param {string} [root]
 * @returns {string[]}
 */
export function listFragmentFiles(dir, root) {
  /** @type {string[]} */
  let names = [];
  const guarded = typeof root === "string" && root !== "";
  if (guarded) {
    if (!assertPrivateDirSync(root, dir)) return [];
    names = readdirPrivateSync(root, dir).map((entry) => String(entry.name));
  } else {
    let info;
    try {
      info = lstatSync(dir);
    } catch {
      return [];
    }
    if (info.isSymbolicLink() || !info.isDirectory()) return [];
    try {
      names = readdirSync(dir).map((name) => String(name));
    } catch {
      return [];
    }
  }
  return names
    .filter((name) => name.endsWith(".md") && !name.startsWith("."))
    .filter((name) => {
      const full = join(dir, name);
      if (guarded) {
        const info = lstatPrivateEntrySync(root, full);
        return info !== null && !info.isSymbolicLink() && info.isFile();
      }
      try {
        const info = lstatSync(full);
        return !info.isSymbolicLink() && info.isFile();
      } catch {
        return false;
      }
    })
    .sort();
}

/**
 * @param {string} dataRoot
 * @param {string} file
 * @returns {string}
 */
function statMtime(dataRoot, file) {
  try {
    const info = statPrivateFileSync(dataRoot, file);
    return info === null ? "" : info.mtime.toISOString();
  } catch (error) {
    if (isProjectsStorageError(error)) return "";
    throw error;
  }
}

/**
 * 列出碎片（标题从索引行取，读不到标题就用 slug）。缺目录/缺索引返回空列表。
 * @param {string} dataRoot @param {string} projectId
 * @returns {{ fragments: { slug: string, title: string, chars: number, preview: string, truncated: boolean, updatedAt: string }[], totalChars: number, limit: number, maxChars: number }}
 */
export function listFragments(dataRoot, projectId) {
  const dir = fragmentDir(dataRoot, projectId);
  const indexFile = memoryIndexPath(dataRoot, projectId);
  const indexText = readPrivateFileSync(dataRoot, indexFile) ?? "";
  /** @type {Map<string, string>} */
  const titles = new Map();
  for (const block of parseMemoryBlocks(indexText)) {
    if (block.fragment) titles.set(block.fragment.slug, block.fragment.title);
  }
  const fragments = listFragmentFiles(dir, dataRoot).map((name) => {
    const slug = name.replace(/\.md$/u, "");
    const full = join(dir, name);
    const text = readPrivateFileSync(dataRoot, full) ?? "";
    const info = previewText(text);
    return {
      slug,
      title: titles.get(slug) ?? slug,
      chars: info.chars,
      preview: info.preview,
      truncated: info.truncated,
      updatedAt: statMtime(dataRoot, full),
    };
  });
  return {
    fragments,
    totalChars: fragments.reduce((sum, item) => sum + item.chars, 0),
    limit: MEMORY_FRAGMENT_MAX_COUNT,
    maxChars: MEMORY_FRAGMENT_MAX_CHARS,
  };
}

/**
 * 读一个碎片全文。符号链接/越界等不安全路径返回 `{ok:false, reason:"fragment/unsafe-path"}`。
 * @param {string} dataRoot @param {string} projectId @param {unknown} slug
 * @returns {{ ok: true, slug: string, title: string, text: string, preview: string, truncated: boolean, chars: number } | { ok: false, reason: string }}
 */
export function readFragment(dataRoot, projectId, slug) {
  const safeSlug = normalizeFragmentSlug(slug);
  if (safeSlug === "") return { ok: false, reason: "fragment/invalid-slug" };
  const file = join(fragmentDir(dataRoot, projectId), `${safeSlug}.md`);
  try {
    const text = readPrivateFileSync(dataRoot, file);
    if (text === null) return { ok: false, reason: "fragment/not-found" };
    const info = listFragments(dataRoot, projectId).fragments.find(
      (item) => item.slug === safeSlug,
    );
    return {
      ok: true,
      slug: safeSlug,
      title: info ? info.title : safeSlug,
      text,
      ...previewText(text, 1200),
    };
  } catch (error) {
    if (isProjectsStorageError(error)) return { ok: false, reason: "fragment/unsafe-path" };
    throw error;
  }
}

/**
 * 新增一条碎片：正文落 `fragments/<slug>.md`，索引里追加一行指针。
 * 返回 `{ok:false, reason}` 表示被拒绝（原因可审计），不抛错。
 * 碎片文件经 O_CREAT|O_EXCL|O_NOFOLLOW 独占创建（0600）；索引写入失败/被拒都会回滚新碎片。
 * @param {string} dataRoot @param {string} projectId @param {unknown} title @param {unknown} text
 * @returns {{ ok: true, slug: string, title: string, chars: number } | { ok: false, reason: string, limit?: number }}
 */
export function addFragment(dataRoot, projectId, title, text) {
  const body = normalizeFragmentText(text);
  if (body.ok !== true) return { ok: false, reason: body.reason };
  const dir = fragmentDir(dataRoot, projectId);
  try {
    ensurePrivateDirSync(dataRoot, dir);
    const existing = listFragmentFiles(dir, dataRoot);
    if (existing.length >= MEMORY_FRAGMENT_MAX_COUNT) {
      return { ok: false, reason: "fragment-too-many", limit: MEMORY_FRAGMENT_MAX_COUNT };
    }
    const normalizedTitle = normalizeFragmentTitle(title);
    const finalTitle = normalizedTitle === "" ? `记忆 ${existing.length + 1}` : normalizedTitle;
    const slug = uniqueFragmentSlug(
      finalTitle,
      existing.map((name) => name.replace(/\.md$/u, "")),
    );
    const file = join(dir, `${slug}.md`);
    createPrivateFileExclusiveSync(dataRoot, file, `${body.text}\n`);
    const indexFile = memoryIndexPath(dataRoot, projectId);
    let current = "";
    try {
      current = readPrivateFileSync(dataRoot, indexFile) ?? "";
    } catch (error) {
      // 索引不可安全读取：回滚刚落盘的碎片（同样走守卫，不跟随符号链接）。
      try {
        removePrivateFileSync(dataRoot, file);
      } catch {
        /* 回滚失败不掩盖原始错误 */
      }
      if (isProjectsStorageError(error)) return { ok: false, reason: "fragment/unsafe-path" };
      throw error;
    }
    const line = fragmentIndexLine({ title: finalTitle, slug, text: body.text });
    const appended = appendEntry(current, line, { at: new Date().toISOString() });
    if (appended.ok !== true) {
      try {
        removePrivateFileSync(dataRoot, file);
      } catch {
        /* 回滚失败不掩盖原始拒绝原因 */
      }
      return { ok: false, reason: appended.reason };
    }
    try {
      writePrivateFileAtomicSync(dataRoot, indexFile, appended.text);
    } catch (error) {
      try {
        removePrivateFileSync(dataRoot, file);
      } catch {
        /* 回滚失败不掩盖原始错误 */
      }
      if (isProjectsStorageError(error)) return { ok: false, reason: "fragment/unsafe-path" };
      throw error;
    }
    return { ok: true, slug, title: finalTitle, chars: body.text.length };
  } catch (error) {
    if (isProjectsStorageError(error)) return { ok: false, reason: "fragment/unsafe-path" };
    throw error;
  }
}

/**
 * 忘掉一条记忆：kind=fragment 删碎片文件 + 索引行；kind=entry 只删索引里的一个块。
 * **路径守卫**：kind 必须已知；fragment 的 id 必须是合法 slug（`../`、`..%2F`、绝对路径、
 * 反斜杠一律拒绝），entry 的 id 必须是 8 位十六进制块 id；最终路径必须仍在碎片目录下。
 * 删除/改写走 private-storage 守卫：符号链接/非普通文件 fail-closed（不删链接目标），
 * 安全失败返回 `{ok:false, reason:"forget/unsafe-path"}`。
 * @param {string} dataRoot @param {string} projectId @param {unknown} kind @param {unknown} id
 * @returns {{ ok: true, kind: "fragment"|"entry", id: string, removed: string } | { ok: false, reason: string }}
 */
export function forgetMemoryItem(dataRoot, projectId, kind, id) {
  const safeKind = String(kind ?? "").trim();
  if (safeKind !== "fragment" && safeKind !== "entry") {
    return { ok: false, reason: "forget/unknown-kind" };
  }
  const rawId = String(id ?? "").trim();
  if (rawId === "") return { ok: false, reason: "forget/id-required" };
  let safeId = rawId;
  if (safeKind === "fragment") {
    safeId = normalizeFragmentSlug(rawId);
    if (safeId === "") return { ok: false, reason: "fragment/invalid-slug" };
    const dir = resolve(fragmentDir(dataRoot, projectId));
    const target = resolve(join(dir, `${safeId}.md`));
    const rel = relative(dir, target);
    if (rel === "" || rel.startsWith("..") || rel.includes("/") || rel.includes("\\")) {
      return { ok: false, reason: "fragment/invalid-slug" };
    }
  } else if (!BLOCK_ID_PATTERN.test(rawId)) {
    return { ok: false, reason: "forget/invalid-id" };
  }
  const indexFile = memoryIndexPath(dataRoot, projectId);
  try {
    const current = readPrivateFileSync(dataRoot, indexFile) ?? "";
    const blocks = parseMemoryBlocks(current);
    const target =
      safeKind === "fragment"
        ? blocks.find((block) => block.fragment?.slug === safeId)
        : blocks.find((block) => block.id === safeId);
    if (!target) return { ok: false, reason: "forget/not-found" };
    /** @type {string} */
    let fragmentFile = "";
    let fragmentText = "";
    let hadFragment = false;
    if (safeKind === "fragment") {
      fragmentFile = join(fragmentDir(dataRoot, projectId), `${safeId}.md`);
      // 先验证/读取碎片：符号链接/非普通文件必须在任何变更前拒绝（不删链接目标）。
      const info = lstatPrivateEntrySync(dataRoot, fragmentFile);
      if (info !== null && (info.isSymbolicLink() || !info.isFile())) {
        return { ok: false, reason: "forget/unsafe-path" };
      }
      if (info !== null) {
        const text = readPrivateFileSync(dataRoot, fragmentFile);
        if (text !== null) {
          fragmentText = text;
          hadFragment = true;
        }
      }
    }
    const removed = removeMemoryBlock(current, target.id);
    if (removed.ok !== true) return { ok: false, reason: "forget/failed" };
    // 先删碎片再原子更新索引：碎片删除失败时索引保持原样；索引失败时回滚已删碎片。
    if (safeKind === "fragment" && fragmentFile !== "") {
      removePrivateFileSync(dataRoot, fragmentFile);
    }
    try {
      if (removed.text === "") removePrivateFileSync(dataRoot, indexFile);
      else writePrivateFileAtomicSync(dataRoot, indexFile, removed.text);
    } catch (error) {
      if (hadFragment) {
        try {
          writePrivateFileSync(dataRoot, fragmentFile, fragmentText);
        } catch {
          // 碎片已删但无法恢复：不能返回暗示「重试即可」的失败，必须给出独立信号。
          return { ok: false, reason: "forget/rollback-failed" };
        }
      }
      throw error;
    }
    return { ok: true, kind: safeKind, id: safeId, removed: removed.removed.slice(0, 200) };
  } catch (error) {
    if (isProjectsStorageError(error)) return { ok: false, reason: "forget/unsafe-path" };
    const code = /** @type {any} */ (error)?.code;
    if (typeof code === "string" && /^E[A-Z]+$/u.test(code)) {
      return { ok: false, reason: "forget/failed" };
    }
    throw error;
  }
}
