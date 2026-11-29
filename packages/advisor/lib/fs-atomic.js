// @ts-check
// 原子写：整份文件的原子替换 + 临时文件识别。**跨包规范副本**——语义与实现文本以
// docs/architecture/cross-cutting.md 为准，由 scripts/check-architecture.mjs 逐字节校验；
// 不要在单个包里改（要改先改文档，再同步所有副本）。
//
// 为什么值得锁：同一文件被并发写时「读全文再覆盖」会丢数据、固定 `.tmp` 名会互相截断。
// 这三个包在三次独立审计里各自修了一遍同名的 bug，盘上正确性只取决于两件事：
// 一次写要么完整要么不发生（temp + rename）；临时名必须唯一。
import { randomBytes } from "node:crypto";
import { chmodSync, mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import * as nodeFs from "node:fs/promises";
import { dirname } from "node:path";

// >>> canonical:start atomic-write
/** 临时文件序号：同一进程内自增，保证同毫秒/同文件的两次写不会撞名。 */
let tempCounter = 0;

/** 每个路径的写队列尾巴（值总是已 settle 的 promise，不会把失败传给下一个）。 */
/** @type {Map<string, Promise<void>>} */
const TAILS = new Map();

/**
 * 同一个 path 上的任务按提交顺序串行执行（进程内 single-flight）。
 * 需要它的场景只有一种：**读-改-写**——先读旧值再写新值时，两个写者交错就会丢更新
 * （设置、偏好、计数器）。单纯整份替换不需要排队（`writeFileAtomic` 本身是原子的）。
 * 前一个任务失败不会阻塞后一个；失败照常传回各自的调用方。
 * @template T
 * @param {string} path
 * @param {() => Promise<T>} task
 * @returns {Promise<T>}
 */
export function serializeByPath(path, task) {
  const previous = TAILS.get(path) ?? Promise.resolve();
  const run = previous.then(task, task);
  /** @type {Promise<void>} */
  const tail = run.then(
    () => {},
    () => {},
  );
  TAILS.set(path, tail);
  void tail.then(() => {
    if (TAILS.get(path) === tail) TAILS.delete(path);
  });
  return run;
}

/**
 * 同目录唯一临时文件路径：`<file>.<pid>-<n>-<hex>.tmp`。
 * 必须与目标同目录——`rename` 只有同文件系统内才原子。对外不导出：临时名的知识只属于本模块，
 * 识别残留用 `isTempSibling()`。
 * @param {string} file
 * @returns {string}
 */
function tempSiblingPath(file) {
  tempCounter += 1;
  return `${file}.${process.pid}-${tempCounter}-${randomBytes(4).toString("hex")}.tmp`;
}

/**
 * 这个文件名是不是原子写留下的临时文件（崩溃在 rename 之前）。
 * 同时认历史命名的残骸（`<file>.tmp` 与 `<file>.tmp-<…>`），升级后老的也能被体检列出来。
 * @param {string} name
 * @returns {boolean}
 */
export function isTempSibling(name) {
  return name.endsWith(".tmp") || name.includes(".tmp-");
}

/**
 * 原子替换整份文件：先写同目录唯一临时文件，再 `rename`。
 * 崩溃最多留下一个临时文件；目标文件要么是旧内容、要么是新内容，不会有半截。
 * @param {string} file
 * @param {string | Uint8Array} data
 * @param {{ mode?: number, fs?: typeof nodeFs }} [options] `mode` 在 rename 前应用；
 *   `fs` 可注入（测试用，必须是 `node:fs/promises` 的形状）
 * @returns {Promise<void>}
 */
export async function writeFileAtomic(file, data, options = {}) {
  const io = options.fs ?? nodeFs;
  const temp = tempSiblingPath(file);
  await io.mkdir(dirname(file), { recursive: true });
  try {
    await io.writeFile(temp, data);
    if (typeof options.mode === "number") await io.chmod(temp, options.mode);
    await io.rename(temp, file);
  } catch (error) {
    // 清理失败不该掩盖原始错误；残留的临时文件可被 isTempSibling 识别。
    await io.rm(temp, { force: true }).catch(() => {});
    throw error;
  }
}

/**
 * `writeFileAtomic` 的同步版本（只给已有的同步写路径用，新代码不要引入同步 IO）。
 * @param {string} file
 * @param {string | Uint8Array} data
 * @param {{ mode?: number }} [options]
 * @returns {void}
 */
export function writeFileAtomicSync(file, data, options = {}) {
  const temp = tempSiblingPath(file);
  mkdirSync(dirname(file), { recursive: true });
  try {
    writeFileSync(temp, data);
    if (typeof options.mode === "number") chmodSync(temp, options.mode);
    renameSync(temp, file);
  } catch (error) {
    try {
      rmSync(temp, { force: true });
    } catch {
      // 同 async 版：清理失败不掩盖原始错误
    }
    throw error;
  }
}

/**
 * 原子写一份「整份替换」的小 JSON（设置、元数据、manifest）：两空格缩进 + 结尾换行。
 * 大文件（>100 KB 量级）自己 `JSON.stringify` 后走 `writeFileAtomic`——缩进会显著放大体积。
 * @param {string} file
 * @param {unknown} value
 * @param {{ mode?: number, fs?: typeof nodeFs }} [options]
 * @returns {Promise<void>}
 */
export function writeJsonAtomic(file, value, options = {}) {
  return writeFileAtomic(file, `${JSON.stringify(value, null, 2)}\n`, options);
}

/**
 * @param {string} file
 * @param {unknown} value
 * @param {{ mode?: number }} [options]
 * @returns {void}
 */
export function writeJsonAtomicSync(file, value, options = {}) {
  writeFileAtomicSync(file, `${JSON.stringify(value, null, 2)}\n`, options);
}
// <<< canonical:end atomic-write

/**
 * 追加一行 JSON（整份文件的写者排队，避免「读全文 + 覆盖」丢行）。
 * @param {string} path
 * @param {unknown} value
 * @param {{ rotateBytes?: number, rotateTo?: string }} [options] 超过 rotateBytes 时先改名到 rotateTo（默认 `${path}.1`）
 * @returns {Promise<void>}
 */
export function appendJsonLine(path, value, options = {}) {
  return serializeByPath(path, async () => {
    await nodeFs.mkdir(dirname(path), { recursive: true });
    const rotateBytes = Number(options.rotateBytes ?? 0) || 0;
    if (rotateBytes > 0) {
      const info = await nodeFs.stat(path).catch(() => undefined);
      if (info !== undefined && info.size > rotateBytes) {
        // 滚动失败（例如目标已存在且平台不允许覆盖）不该让本次记录丢掉：继续往旧文件追加。
        await nodeFs.rename(path, options.rotateTo ?? `${path}.1`).catch(() => {});
      }
    }
    await nodeFs.appendFile(path, `${JSON.stringify(value)}\n`, "utf8");
  });
}

/**
 * 读一份「一行一个 JSON」的文件；坏行跳过、文件不存在返回空数组。
 * @param {string} path
 * @returns {Promise<any[]>}
 */
export async function readJsonLines(path) {
  const text = await nodeFs.readFile(path, "utf8").catch(() => "");
  /** @type {any[]} */
  const out = [];
  for (const line of text.split("\n")) {
    if (line.trim() === "") continue;
    try {
      const parsed = JSON.parse(line);
      if (parsed !== null && typeof parsed === "object") out.push(parsed);
    } catch (_error) {
      /* 跳过坏行：一行脏数据不该毁掉整份账本 */
    }
  }
  return out;
}
