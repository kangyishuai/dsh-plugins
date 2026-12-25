// @ts-check
// 会话删除的网页冒烟需要一个“父会话带子会话”的确定性数据条件。
// 临时 HOME 复制了真实会话后，优先找一个**已存在的**父子关系并把父会话显式纳入级联检查；
// 不拿现场“前 4 条”碰运气，也不写回合法会话日志之外的结构。
import { open, readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { zstdDecompressSync } from "node:zlib";

const ZSTD_MAGIC = Buffer.from([0x28, 0xb5, 0x2f, 0xfd]);

/**
 * 只读文件头：v4 日志的第一帧是 session 头，不把大日志全文读进内存。
 * @param {string} path
 * @param {string} name
 * @returns {Promise<any | null>}
 */
async function readHeader(path, name) {
  if (name.endsWith(".zstd")) {
    const handle = await open(path, "r").catch(() => null);
    if (!handle) return null;
    try {
      const buffer = Buffer.alloc(65536);
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
      const first = buffer.indexOf(ZSTD_MAGIC);
      if (first < 0 || bytesRead <= first + 4) return null;
      const second = buffer.indexOf(ZSTD_MAGIC, first + 4);
      const end = second > 0 ? second : bytesRead;
      try {
        const text = zstdDecompressSync(buffer.subarray(first, end)).toString("utf8");
        return JSON.parse(text.split("\n")[0]);
      } catch {
        return null;
      }
    } finally {
      await handle.close().catch(() => {});
    }
  }
  // 老格式（未压缩）很少见：只读开头一小段。
  try {
    const raw = await readFile(path);
    if (raw.length > 2 * 1024 * 1024) return null;
    return JSON.parse(raw.toString("utf8").split("\n")[0]);
  } catch {
    return null;
  }
}

/**
 * @param {string} home
 * @returns {Promise<{ parentSessionId: string, childSessionIds: string[] } | null>}
 */
export async function seedSessionDeleteCascadeFixture(home) {
  const storePath = join(home, "storages", "workspace.json");
  /** @type {any} */
  let store;
  try {
    store = JSON.parse(await readFile(storePath, "utf8"));
  } catch {
    return null;
  }
  const workspaces = store?.tables?.workspaces;
  if (!workspaces || typeof workspaces !== "object") return null;

  const headers = new Map();
  const projectDirs = await readdir(join(home, "sessions"), { withFileTypes: true }).catch(
    () => [],
  );
  for (const projectDir of projectDirs) {
    if (!projectDir.isDirectory()) continue;
    const root = join(home, "sessions", projectDir.name);
    for (const sessionDir of await readdir(root, { withFileTypes: true }).catch(() => [])) {
      if (!sessionDir.isDirectory()) continue;
      const dir = join(root, sessionDir.name);
      const files = await readdir(dir).catch(() => []);
      const name = files.find((file) => /^session\.v4.*\.jsonl/u.test(file));
      if (!name) continue;
      const header = await readHeader(join(dir, name), name).catch(() => null);
      if (header?.type === "session" && header.id === sessionDir.name) {
        headers.set(sessionDir.name, header);
      }
    }
  }
  if (headers.size === 0) return null;

  /** @type {Map<string, string[]>} */
  const childrenByParent = new Map();
  for (const [id, header] of headers) {
    if (typeof header.parentSession !== "string" || header.parentSession === "") continue;
    const children = childrenByParent.get(header.parentSession) ?? [];
    children.push(id);
    childrenByParent.set(header.parentSession, children);
  }

  const candidates = [];
  for (const workspace of Object.values(workspaces)) {
    if (!workspace || !Array.isArray(workspace.sessionIds)) continue;
    for (const sessionId of workspace.sessionIds) {
      const header = headers.get(sessionId);
      const children = childrenByParent.get(sessionId);
      if (!header || header.parentSession || !children || children.length === 0) continue;
      candidates.push({
        parentSessionId: sessionId,
        childSessionIds: children,
        createdAt: typeof header.createdAt === "number" ? header.createdAt : 0,
      });
    }
  }
  if (candidates.length === 0) return null;
  // 取最早的父会话，降低它恰好是“侧栏第一行（会被开头删除步骤选中）”的概率。
  candidates.sort((a, b) => a.createdAt - b.createdAt);
  return {
    parentSessionId: candidates[0].parentSessionId,
    childSessionIds: candidates[0].childSessionIds,
  };
}
