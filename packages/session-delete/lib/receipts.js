// @ts-check
// 删除回执：每次破坏性操作落一份 JSON，供界面展示与事后核对。
// 位于 <data-root>/session-trash/receipts/，与回收站条目分开，条目被彻底删除也不影响回执。
import { randomUUID } from "node:crypto";
import { join } from "node:path";

import { requireInside, trashRoot } from "./paths.js";
import { readdirPrivate, readPrivateFile, writePrivateJsonAtomic } from "./private-storage.js";

const RECEIPT_SCHEMA = 1;

/** 回执 id 的单段安全形态（回执文件名的一部分，不能带路径分隔符/穿越）。 */
const RECEIPT_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/u;

/** @param {string} dataRoot @returns {string} */
function receiptsDir(dataRoot) {
  return join(trashRoot(dataRoot), "receipts");
}

/**
 * 写入一份回执，返回回执 id。
 * @param {string} dataRoot
 * @param {Record<string, unknown>} record
 * @returns {Promise<string>}
 */
export async function writeReceipt(dataRoot, record) {
  const dir = receiptsDir(dataRoot);
  const id =
    typeof record.id === "string" && record.id.length > 0
      ? record.id
      : `${Date.now().toString(36)}-${randomUUID().slice(0, 6)}`;
  if (!RECEIPT_ID_RE.test(id)) {
    throw Object.assign(new Error("invalid receipt id"), {
      code: "session-delete/invalid-receipt-id",
    });
  }
  const file = join(dir, `${id}.json`);
  requireInside(dataRoot, file);
  // receipts/ 目录 0700、回执 0600；父目录守卫由私有存储层逐次执行。
  await writePrivateJsonAtomic(dataRoot, file, { ...record, schema: RECEIPT_SCHEMA, id });
  return id;
}

/**
 * 最近的回执（新的在前）。
 * @param {string} dataRoot
 * @param {number} [limit]
 * @returns {Promise<any[]>}
 */
export async function listReceipts(dataRoot, limit = 50) {
  const dir = receiptsDir(dataRoot);
  /** @type {string[]} */
  let names = [];
  try {
    names = (await readdirPrivate(dataRoot, dir))
      .filter((entry) => entry.isFile() && entry.name.endsWith(".json"))
      .map((entry) => entry.name);
  } catch {
    // 目录缺失/不可枚举（含根是符号链接时 fail-closed）：不读取外部内容，按空列表返回。
    return [];
  }
  names.sort((a, b) => b.localeCompare(a));
  /** @type {any[]} */
  const out = [];
  for (const name of names.slice(0, Math.max(1, limit))) {
    try {
      const raw = await readPrivateFile(dataRoot, join(dir, name));
      if (raw === null) continue;
      out.push(JSON.parse(raw));
    } catch {
      // 单份回执损坏或成为符号链接/非普通文件不影响列表；守卫不跟随链接目标。
    }
  }
  return out;
}
