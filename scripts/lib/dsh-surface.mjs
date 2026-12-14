// @ts-check
// 运行时探针与主题快照共用同一份安装包索引和版本读取逻辑。
import { existsSync } from "node:fs";
import { open, readdir, readFile } from "node:fs/promises";
import { join } from "node:path";

/**
 * 宿主面（asar 或 npm 目录）统一抽象：虚拟路径都是 `/dsh/node_modules/...`。
 * asar 条目带 offset；目录条目带绝对 path。
 * @typedef {{ offset?: number, path?: string, size: number }} SurfaceEntry
 * @typedef {object} Surface
 * @property {"asar" | "npm"} kind
 * @property {string} path
 * @property {Map<string, SurfaceEntry>} files
 * @property {(path: string) => Promise<Buffer | undefined>} read
 * @property {() => Promise<void>} close
 */

/**
 * 读取 asar 的头部索引与按路径读文件的能力。
 * 虚拟路径统一成 `/dsh/node_modules/...`（与桌面版 app.asar 里一致），
 * 这样所有检查项不用关心宿主面是 asar 还是 npm 目录。
 * @param {string} asarPath
 * @returns {Promise<Surface>}
 */
export async function openAsarSurface(asarPath) {
  const handle = await open(asarPath, "r");
  const head = Buffer.alloc(16);
  await handle.read(head, 0, 16, 0);
  const jsonLength = head.readUInt32LE(12);
  const jsonBuffer = Buffer.alloc(jsonLength);
  await handle.read(jsonBuffer, 0, jsonLength, 16);
  const index = JSON.parse(jsonBuffer.toString("utf8"));
  // header JSON 之后会补齐到 4 字节边界，文件数据从补齐后的位置开始。
  // 少算这段填充（0–3 字节）会让每次按 offset 读文件都整体偏移，
  // 表现为 package.json 解析失败、特征匹配落在错误位置（实测 0.2.2-rc.1 偏 2 字节）。
  const dataStart = 16 + Math.ceil(jsonLength / 4) * 4;
  /** @type {Map<string, { offset: number, size: number }>} */
  const files = new Map();
  /** @param {any} node @param {string} prefix */
  const walkIndex = (node, prefix) => {
    for (const [name, value] of Object.entries(node.files ?? {})) {
      const path = `${prefix}/${name}`;
      if (value && typeof value === "object" && "files" in value) walkIndex(value, path);
      else if (value && typeof value === "object" && "size" in value && "offset" in value) {
        files.set(path, { offset: Number(value.offset), size: Number(value.size) });
      }
    }
  };
  walkIndex(index, "");
  return {
    kind: "asar",
    path: asarPath,
    files,
    /** @param {string} path */
    async read(path) {
      const entry = files.get(path);
      if (!entry) return undefined;
      const buffer = Buffer.alloc(entry.size);
      await handle.read(buffer, 0, entry.size, dataStart + entry.offset);
      return buffer;
    },
    async close() {
      await handle.close();
    },
  };
}

/**
 * 解析 `--surface` 指向的目录：既接受 node_modules 本身，也接受它的父目录
 * （`<prefix>` 里有 `node_modules/@deepseek-ai`）。
 * @param {string} dir
 * @returns {string}
 */
function resolveSurfaceRoot(dir) {
  const direct = join(dir, "@deepseek-ai");
  if (existsSync(direct)) return dir;
  const nested = join(dir, "node_modules");
  if (existsSync(join(nested, "@deepseek-ai"))) return nested;
  return dir;
}

/**
 * 打开 npm 装出来的宿主 surface 目录（虚拟路径同样映射到 `/dsh/node_modules/...`）。
 * 只枚举 `@deepseek-ai/` 下的文件：探针检查的全部对象都在这里，跳过平台二进制可省一大截。
 * @param {string} dir
 * @returns {Promise<Surface>}
 */
export async function openDirectorySurface(dir) {
  const root = resolveSurfaceRoot(dir);
  /** @type {Map<string, { path: string, size: number }>} */
  const files = new Map();
  /**
   * @param {string} absDir
   * @param {string} rel
   */
  const walkDir = async (absDir, rel) => {
    let entries;
    try {
      entries = await readdir(absDir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const abs = join(absDir, entry.name);
      const childRel = rel === "" ? entry.name : `${rel}/${entry.name}`;
      if (entry.isDirectory()) await walkDir(abs, childRel);
      else if (entry.isFile()) files.set(`/dsh/node_modules/${childRel}`, { path: abs, size: 0 });
    }
  };
  await walkDir(join(root, "@deepseek-ai"), "@deepseek-ai");
  return {
    kind: "npm",
    path: root,
    files,
    /** @param {string} path */
    async read(path) {
      const entry = files.get(path);
      if (!entry) return undefined;
      try {
        return await readFile(entry.path);
      } catch {
        return undefined;
      }
    },
    async close() {},
  };
}

/**
 * 宿主版本：桌面版取 `/dsh/package.json`（desktop-runtime），npm surface 退到
 * `@deepseek-ai/dsh` 的 package.json——两者都该是本轮目标运行时版本。
 * @param {Surface} surface
 * @returns {Promise<string>}
 */
export async function readGuestVersion(surface) {
  for (const path of ["/dsh/package.json", "/dsh/node_modules/@deepseek-ai/dsh/package.json"]) {
    const buffer = await surface.read(path);
    if (!buffer) continue;
    try {
      const version = JSON.parse(buffer.toString("utf8")).version;
      if (typeof version === "string" && version !== "") return version;
    } catch {
      /* 解析失败继续试下一个 */
    }
  }
  return "?";
}
