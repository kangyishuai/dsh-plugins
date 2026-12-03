// @ts-check
// files.js 单测的共享测试桩：可推进时钟、临时 file store、目录树快照、读取断言、失败注入 fs。
// 为什么单独一个文件：files.test.js 曾 1,964 行（离 ARCH006 的 2,000 上限只剩 36 行），
// 按行为拆成 core / restore / trash 三个测试文件后共用同一份桩，避免各抄一份再漂移。
import assert from "node:assert/strict";
import * as defaultFs from "node:fs/promises";
import { mkdir, mkdtemp, readdir, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createFileStore } from "../../lib/files.js";

function createClock(start = 1_700_000_000_000) {
  let value = start;
  return {
    now: () => value,
    advance(ms = 1000) {
      value += ms;
      return value;
    },
  };
}

/**
 * 在临时目录里创建一个 store + 工作目录。
 * @param {Record<string, any>} [options] 传给 store 的 options
 * @param {{fs?: any}} [extra]
 * @returns {Promise<{root: string, home: string, cwd: string, store: ReturnType<typeof createFileStore>, clock: ReturnType<typeof createClock>}>}
 */
async function makeStore(options = {}, extra = {}) {
  const root = await mkdtemp(path.join(tmpdir(), "session-rewind-files-"));
  const home = path.join(root, "data");
  const cwd = path.join(root, "work");
  await mkdir(cwd, { recursive: true });
  const clock = createClock();
  let counter = 0;
  const store = createFileStore({
    home,
    options,
    ...(extra.fs === undefined ? {} : { fs: extra.fs }),
    now: clock.now,
    randomHex: () => {
      counter += 1;
      return counter.toString(16).padStart(8, "0");
    },
  });
  return { root, home, cwd, store, clock };
}

/**
 * 递归列出目录树（相对路径，排序后）。
 * @param {string} dir
 * @returns {Promise<string[]>}
 */
async function listTree(dir) {
  let items;
  try {
    items = await readdir(dir, { withFileTypes: true, recursive: true });
  } catch (error) {
    if (/** @type {any} */ (error).code === "ENOENT") return [];
    throw error;
  }
  return items
    .map((item) => path.relative(dir, path.join(/** @type {any} */ (item).parentPath, item.name)))
    .sort();
}

/**
 * 断言某个 path 的当前文本。
 * @param {string} filePath
 * @param {string} expected
 * @returns {Promise<void>}
 */
async function assertText(filePath, expected) {
  assert.equal(await readFile(filePath, "utf8"), expected);
}

/**
 * 造一个「按需失败」的 fs/promises 替身（写/读命中 predicate 时抛 EACCES）。
 * @param {(file: string) => boolean} shouldFailWrite 写路径判定
 * @param {(file: string) => boolean} [shouldFailRead] 读路径判定
 * @returns {any}
 */
function makeFailingFs(shouldFailWrite, shouldFailRead) {
  /**
   * @param {string} message
   * @returns {Error}
   */
  const denial = (message) => Object.assign(new Error(message), { code: "EACCES" });
  return {
    ...defaultFs,
    /**
     * @param {string} file
     * @param {any} data
     * @param {any} [options]
     * @returns {Promise<void>}
     */
    async writeFile(file, data, options) {
      if (shouldFailWrite(String(file))) throw denial(`EACCES: cannot write ${file}`);
      await defaultFs.writeFile(file, data, options);
    },
    /**
     * @param {string} file
     * @param {any} [options]
     * @returns {Promise<any>}
     */
    async readFile(file, options) {
      if (shouldFailRead?.(String(file)) === true) throw denial(`EACCES: cannot read ${file}`);
      return defaultFs.readFile(file, options);
    },
  };
}

export { assertText, createClock, listTree, makeFailingFs, makeStore };
