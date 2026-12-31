// @ts-check
// 工件存储：每个 artifact 一个目录，版本按 v1.<ext> / v2.<ext> 递增，元数据在 meta.json。
//
// 设计取舍（docs/artifacts 调研 / ADR 0016 / ADR 0017）：
//   - 字节落文件而不是会话事件 / storageDomain：大 HTML 不能进会话日志（token + 磁盘代价）；
//   - 元数据与字节分开：列表只读 meta，预览只读最新版本；
//   - 每次写入先写唯一临时文件再原子发布，失败不会留下半个版本；
//   - 同一 id 的写路径在进程内串行化（append/archive/remove/restore），跨进程靠 `vN.<ext>`
//     的独占创建（`open(..., "wx")`，即 O_EXCL）抢版本号：冲突就重读 meta 重算，有限重试；
//   - `read()` 校验 meta 的 bytes/sha256：不一致抛 corrupt-version，绝不静默返回坏内容
//     （错误码仍是契约里已有的 `artifacts/failed`，附加 `reason: "corrupt-version"`）；
//   - 数据根可注入（见 ./paths.js 的跨包规范副本），测试用 mkdtemp；
//   - 0.2 起 meta 带 `kind`（html/markdown/json/csv/image）与归属字段（projectId/sessionId/
//     threadId/source）；旧 meta 缺这些字段时按 html + 无归属读，不迁移、不改名（见 ADR 0020）；
//   - 删除遵循 ADR 0002：默认移入 `<root>/artifacts-trash/`，硬删只发生在 purge（清回收站）。
//   - 所有私有读写都经 ./artifact-storage-io.js → ./private-storage.js 守卫（根 0700、文件 0600、
//     符号链接/硬链接/越界 fail-closed）；本模块不直接 import node:fs。
import { createHash, randomBytes } from "node:crypto";
import { join } from "node:path";
import {
  attributionOf,
  defaultMime,
  extFor,
  fillAttribution,
  filterArtifacts,
  isSafeArtifactId,
  isTextKind,
  latestBytes,
  META_SCHEMA,
  normalizeKind,
  normalizeMeta,
  normalizeSource,
  optionalText,
  resolvePayload,
  slugify,
  sniffImageMime,
  summarizeArtifacts,
  totalBytes,
} from "./artifact-meta.js";
import { assertSafeArtifactId, createArtifactStorageIo } from "./artifact-storage-io.js";
import { ARTIFACT_KINDS, ArtifactError, KIND_INFO, MAX_BYTES } from "./artifact-types.js";

/**
 * @typedef {import("./artifact-types.js").ArtifactMeta} ArtifactMeta
 * @typedef {import("./artifact-types.js").ArtifactVersion} ArtifactVersion
 * @typedef {import("./artifact-types.js").ArtifactSource} ArtifactSource
 * @typedef {import("./artifact-types.js").ListOptions} ListOptions
 * @typedef {import("./artifact-types.js").WriteInput} WriteInput
 */

// 对外导出面保持不变：调用方继续从 store.js 取这些符号。
export {
  ARTIFACT_KINDS,
  ArtifactError,
  defaultMime,
  extFor,
  filterArtifacts,
  isSafeArtifactId,
  isTextKind,
  KIND_INFO,
  latestBytes,
  MAX_BYTES,
  META_SCHEMA,
  normalizeKind,
  normalizeMeta,
  slugify,
  sniffImageMime,
  summarizeArtifacts,
  totalBytes,
};

/**
 * 抢版本号的最大尝试次数：正常并发由进程内队列消掉，这里只兜跨进程/残留文件；
 * 超过就明确报错，不无限重试。
 */
const VERSION_CLAIM_ATTEMPTS = 5;

/** 跨插件契约版本：方法名/参数/返回形状的版本号，**不跟随插件版本**（见 docs/plugin-conventions.md §8）。 */
export const ARTIFACT_CONTRACT = "artifacts/3";

/**
 * 版本字节与 meta 声明不一致（长度/sha256/文件缺失）。**绝不**回退成"没有这个版本"：
 * 静默返回坏内容比报错更糟（AUD-ARTIFACTS-02）。
 * @param {string} id
 * @param {number} version
 * @param {string} detail
 * @returns {ArtifactError}
 */
function corruptVersionError(id, version, detail) {
  return new ArtifactError(
    "artifacts/failed",
    `corrupt artifact version ${id} v${version}: ${detail}`,
    { reason: "corrupt-version" },
  );
}

/** @param {Buffer | string} value */
function digest(value) {
  return createHash("sha256").update(value).digest("hex");
}

/**
 * @param {{ root: string }} options
 */
export function createArtifactStore({ root }) {
  const io = createArtifactStorageIo({ root });
  const dir = io.root;
  const trashDir = io.trashRoot;

  /**
   * 进程内按 artifact id 串行化的写队列（append/archive/remove/restore 共用）。
   * `tail` 只在新写者到来时前进；队列空了就删 key，不随工件数无限增长。
   * 跨进程并发由版本号的 O_EXCL 抢占兜底。
   * @type {Map<string, Promise<unknown>>}
   */
  const writeQueues = new Map();

  /**
   * @template T
   * @param {string} key
   * @param {() => Promise<T>} task
   * @returns {Promise<T>}
   */
  async function withWriteLock(key, task) {
    const previous = writeQueues.get(key) ?? Promise.resolve();
    /** @type {() => void} */
    let release = () => {};
    const gate = new Promise((resolve) => {
      release = () => resolve(undefined);
    });
    const tail = previous.then(() => gate);
    writeQueues.set(key, tail);
    await previous;
    try {
      return await task();
    } finally {
      release();
      if (writeQueues.get(key) === tail) writeQueues.delete(key);
    }
  }

  /** @param {string} id @returns {Promise<ArtifactMeta | undefined>} */
  const readMeta = (id) => io.readMeta(id);
  /** @param {string} id @param {ArtifactMeta} meta @returns {Promise<void>} */
  const writeMeta = (id, meta) => io.writeMeta(id, meta);
  /** @param {string} id @returns {Promise<import("./annotations.js").ArtifactNote[]>} */
  const readNotes = (id) => io.readNotes(id);
  /** @param {string} id @param {import("./annotations.js").ArtifactNote[]} notes */
  const writeNotes = (id, notes) => io.writeNotes(id, notes);

  /**
   * 落一个版本文件并更新 meta。
   *
   * 并发安全：进程内由 `withWriteLock(id)` 串行化；版本号用 O_EXCL 抢占，
   * 抢不到就重读 meta 并按磁盘上已有的最大版本重算（跨进程写者/残留占位文件），
   * 最多 5 次后明确报错。
   * @param {string} id
   * @param {{ kind: string, mime: string, ext: string, data: Buffer }} payload
   * @param {WriteInput} input
   * @returns {Promise<ArtifactMeta>}
   */
  async function writeVersion(id, payload, input) {
    /** @type {string | undefined} */
    let lastConflict;
    for (let attempt = 1; attempt <= VERSION_CLAIM_ATTEMPTS; attempt += 1) {
      const meta = await readMeta(id);
      if (meta === undefined)
        throw new ArtifactError("artifacts/not-found", `unknown artifact: ${id}`);
      if (meta.archived === true)
        throw new ArtifactError("artifacts/archived", `artifact ${id} is archived (read-only)`);
      const version =
        attempt === 1
          ? meta.latest + 1
          : Math.max(meta.latest + 1, (await io.maxVersionOnDisk(id)) + 1);
      try {
        await io.ensureDir("artifacts", id);
        await io.publishVersion(id, version, meta.ext, payload.data);
      } catch (error) {
        if (/** @type {any} */ (error)?.code !== "EEXIST") throw error;
        lastConflict = `v${version}`;
        continue;
      }
      const at = Date.now();
      const source = normalizeSource(input.source);
      /** @type {ArtifactVersion} */
      const record = { version, bytes: payload.data.length, sha256: digest(payload.data), at };
      if (source !== undefined) record.source = source;
      const title = optionalText(input.title) ?? meta.title;
      /** @type {ArtifactMeta} */
      const next = {
        ...meta,
        // 归属只在"还没有"时补：meta 记的是**首次产生**它的会话/调用，
        // 每个版本自己的来源另存 versions[].source（能反查"这一版是哪次跑出来的"）。
        ...fillAttribution(meta, attributionOf(input)),
        title,
        latest: version,
        updatedAt: at,
        versions: [...meta.versions.filter((item) => item.version !== version), record].sort(
          (a, b) => a.version - b.version,
        ),
      };
      await writeMeta(id, next);
      return next;
    }
    throw new ArtifactError(
      "artifacts/failed",
      `artifact ${id}: could not claim a version file after ${VERSION_CLAIM_ATTEMPTS} attempts${
        lastConflict === undefined ? "" : ` (last conflict: ${lastConflict})`
      }`,
    );
  }

  /**
   * 新建 artifact（v1）。`kind` 省略时按 html（给了 `data` 则按 image）。
   *
   * 先落 v1 再写 meta（AUD-ARTIFACTS-07）：中途崩溃只留下"有版本文件、没 meta"的孤儿目录，
   * `scan()` 会跳过并告警；不会再出现 latest=0 的永久残骸行。
   * @param {WriteInput} input
   * @returns {Promise<ArtifactMeta>}
   */
  async function create(input) {
    const payload = resolvePayload(input);
    const title = optionalText(input.title) ?? "Artifact";
    const now = Date.now();
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const id = `${slugify(title)}-${randomBytes(3).toString("hex")}`;
      // 先读 meta（符号链接/非普通文件由守卫 fail-closed）；再 lstat 兜住损坏 JSON 的同名残留。
      if ((await readMeta(id)) !== undefined) continue;
      if ((await io.lstatEntry("artifacts", join(id, "meta.json"))) !== null) continue;
      const source = normalizeSource(input.source);
      /** @type {ArtifactVersion} */
      const record = {
        version: 1,
        bytes: payload.data.length,
        sha256: digest(payload.data),
        at: now,
      };
      if (source !== undefined) record.source = source;
      /** @type {ArtifactMeta} */
      const meta = {
        id,
        title,
        kind: payload.kind,
        mime: payload.mime,
        ext: payload.ext,
        latest: 1,
        createdAt: now,
        updatedAt: now,
        versions: [record],
        ...attributionOf(input),
      };
      try {
        await io.ensureDir("artifacts", id);
        await io.publishVersion(id, 1, payload.ext, payload.data);
      } catch (error) {
        // 极小概率撞上同名 id 的孤儿 v1（崩溃残留）：换一个随机后缀重来。
        if (/** @type {any} */ (error)?.code === "EEXIST") continue;
        throw error;
      }
      await writeMeta(id, meta);
      return meta;
    }
    throw new ArtifactError(
      "artifacts/failed",
      `artifact: could not allocate a unique id for title ${JSON.stringify(title)}`,
    );
  }

  /**
   * 追加一个版本。归档后是只读的（ADR 0002 的"保留只读"语义）。
   * @param {string} id
   * @param {WriteInput} input
   * @returns {Promise<ArtifactMeta>}
   */
  async function append(id, input) {
    return withWriteLock(String(id), async () => {
      const meta = await readMeta(id);
      if (meta === undefined)
        throw new ArtifactError("artifacts/not-found", `unknown artifact: ${id}`);
      if (meta.archived === true)
        throw new ArtifactError("artifacts/archived", `artifact ${id} is archived (read-only)`);
      const payload = resolvePayload(input, meta.kind);
      if (payload.kind !== meta.kind)
        throw new ArtifactError(
          "artifacts/kind-mismatch",
          `artifact ${id} is ${meta.kind}, cannot append ${payload.kind}`,
        );
      return writeVersion(id, payload, input);
    });
  }

  /**
   * 扫描一个根目录下的 artifact 目录；不认识的条目跳过并告警（ADR 0002 §5）。
   * @param {"artifacts" | "trash"} area
   * @returns {Promise<ArtifactMeta[]>}
   */
  async function scan(area) {
    const base = area === "trash" ? trashDir : dir;
    const entries = await io.listDir(area);
    /** @type {ArtifactMeta[]} */
    const metas = [];
    for (const entry of entries) {
      if (entry.name.startsWith(".")) continue;
      if (!isSafeArtifactId(entry.name)) {
        console.warn(`[artifacts] skipping unknown entry: ${join(base, entry.name)}`);
        continue;
      }
      const info = await io.lstatEntry(area, entry.name);
      if (info === null) continue;
      if (info.isSymbolicLink() || !info.isDirectory()) {
        if (info.isSymbolicLink())
          console.warn(`[artifacts] skipping symlinked entry: ${join(base, entry.name)}`);
        continue;
      }
      const meta = await io.readMetaFrom(area, entry.name);
      if (meta === undefined) {
        console.warn(`[artifacts] skipping unknown entry: ${join(base, entry.name)}`);
        continue;
      }
      // AUD-ARTIFACTS-07：老版本 create() 先写 meta(latest:0) 再写 v1，中途崩溃会留下
      // "有 meta、没版本"的残骸行。跳过并告警，绝不把它当成正常工件（列表/预览/封面都坏）。
      if (meta.latest === 0 && meta.versions.length === 0) {
        console.warn(
          `[artifacts] skipping empty artifact (no versions): ${join(base, entry.name)}`,
        );
        continue;
      }
      metas.push(meta);
    }
    return metas.sort((a, b) => b.updatedAt - a.updatedAt);
  }

  /**
   * 列表：默认全量（不含已归档），`options` 逐条过滤。
   * @param {ListOptions} [options]
   * @returns {Promise<ArtifactMeta[]>}
   */
  async function list(options = {}) {
    return filterArtifacts(await scan("artifacts"), options);
  }

  /**
   * 读某个版本（默认最新）。文本类型给 `text`（`html` 是 0.1.0 的旧名，继续给），
   * 图片给 `data`；`data` 在任何类型上都是权威字节。
   *
   * 完整性（AUD-ARTIFACTS-02）：meta 里登记了 bytes/sha256 的版本必须与落盘字节一致，
   * 不一致（含文件缺失/截断）抛 `corrupt-version`，**绝不**静默返回坏内容。
   * 旧 meta 可能没有可核对的摘要（sha256 不是 64 位 hex）时只读不校验，避免把老数据误判成损坏。
   * @param {string} id
   * @param {number} [version]
   * @returns {Promise<{
   *   meta: ArtifactMeta,
   *   version: number,
   *   kind: string,
   *   mime: string,
   *   ext: string,
   *   bytes: number,
   *   data: Buffer,
   *   text: string,
   *   html: string,
   * } | undefined>}
   */
  async function read(id, version) {
    const meta = await readMeta(id);
    if (meta === undefined) return undefined;
    const wanted = typeof version === "number" ? version : meta.latest;
    if (!Number.isInteger(wanted) || wanted < 1 || wanted > meta.latest) return undefined;
    // 没有登记在 meta 里的版本号（残骸占位/旧数据空洞）按"不存在"处理，不当成正文。
    const record = meta.versions.find((item) => item.version === wanted);
    if (record === undefined) return undefined;
    /** @type {Buffer} */
    let data;
    const bytes = await io.readVersionBytes(id, wanted, meta.ext);
    if (bytes === null) throw corruptVersionError(id, wanted, "the version file is missing");
    data = bytes;
    if (/^[0-9a-f]{64}$/u.test(record.sha256)) {
      if (data.length !== record.bytes)
        throw corruptVersionError(
          id,
          wanted,
          `meta declares ${record.bytes} bytes but the file has ${data.length}`,
        );
      const actual = digest(data);
      if (actual !== record.sha256)
        throw corruptVersionError(id, wanted, "sha256 does not match meta.json");
    }
    const text = isTextKind(meta.kind) ? data.toString("utf8") : "";
    return {
      meta,
      version: wanted,
      kind: meta.kind,
      mime: meta.mime,
      ext: meta.ext,
      bytes: data.length,
      data,
      text,
      html: text,
    };
  }

  /**
   * 归档 / 取消归档。归档后 `append` 被拒绝，列表默认不显示。
   * meta 是读-改-写：和 append 共用同一把按 id 的进程内锁。
   * @param {string} id
   * @param {boolean} [archived]
   * @returns {Promise<ArtifactMeta | undefined>}
   */
  async function archive(id, archived = true) {
    return withWriteLock(String(id), async () => {
      const meta = await readMeta(id);
      if (meta === undefined) return undefined;
      /** @type {ArtifactMeta} */
      const next = { ...meta };
      if (archived) {
        next.archived = true;
        next.archivedAt = Date.now();
      } else {
        next.archived = undefined;
        next.archivedAt = undefined;
      }
      await writeMeta(id, next);
      return next;
    });
  }

  /**
   * 移入回收站（ADR 0002：默认不是硬删）。返回是否真的移动。
   * 与 append 共用按 id 的锁：不让"正在写的版本文件"跟着半个目录被搬走。
   * @param {string} id
   * @returns {Promise<boolean>}
   */
  async function remove(id) {
    const safe = assertSafeArtifactId(id, dir);
    return withWriteLock(safe, async () => {
      const meta = await readMeta(safe);
      if (meta === undefined) return false;
      await io.ensureDir("trash");
      // 回收站目录名（trashKey）是权威键：同名已存在时加时间后缀，绝不覆盖上一条。
      let key = safe;
      if ((await io.lstatEntry("trash", key)) !== null) key = `${safe}.${Date.now().toString(36)}`;
      await io.moveArtifactToTrash(safe, assertSafeArtifactId(key, trashDir));
      return true;
    });
  }

  /**
   * 回收站条目：`trashKey`（目录名，权威键）→ meta。
   * 目录名与 `meta.id` 可能不同（同名 id 二次进回收站时会加时间后缀），所以调用方要用 trashKey。
   * @returns {Promise<Array<ArtifactMeta & { trashKey: string, trashedAt: number }>>}
   */
  async function listTrash() {
    const entries = await io.listDir("trash");
    /** @type {Array<ArtifactMeta & { trashKey: string, trashedAt: number }>} */
    const rows = [];
    for (const entry of entries) {
      if (entry.name.startsWith(".")) continue;
      if (!isSafeArtifactId(entry.name)) {
        console.warn(`[artifacts] skipping unknown trash entry: ${join(trashDir, entry.name)}`);
        continue;
      }
      const info = await io.lstatEntry("trash", entry.name);
      if (info === null) continue;
      if (info.isSymbolicLink() || !info.isDirectory()) {
        if (info.isSymbolicLink())
          console.warn(`[artifacts] skipping symlinked trash entry: ${join(trashDir, entry.name)}`);
        continue;
      }
      const meta = await io.readMetaFrom("trash", entry.name);
      if (meta === undefined) {
        console.warn(`[artifacts] skipping unknown trash entry: ${join(trashDir, entry.name)}`);
        continue;
      }
      rows.push({ ...meta, trashKey: entry.name, trashedAt: info.mtimeMs });
    }
    return rows.sort((a, b) => b.trashedAt - a.trashedAt);
  }

  /**
   * 回收站条目的锁键：`restore` 与 `purge` 共用同一把，保证「恢复 + 清空」同一 trashKey
   * 串行执行（否则 purge 可能报成功但实际被 restore 先搬走，或 restore 撞 ENOENT，复审 F7）。
   * 前缀用 `\u0000`（artifact id 校验不允许控制字符）：坏数据里即使 `meta.id === "trash:X"`，
   * restore 也不会在同一把锁上自我等待。
   * @type {(key: string) => string}
   */
  const trashLockKey = (key) => `\u0000trash:${key}`;

  /**
   * 从回收站恢复到它原本的 id。目标 id 已存在时返回 false（不覆盖活工件）。
   * @param {string} trashKey 回收站目录名（`listTrash()` 的 `trashKey`）
   * @returns {Promise<boolean>}
   */
  async function restore(trashKey) {
    const key = assertSafeArtifactId(trashKey, trashDir);
    return withWriteLock(trashLockKey(key), async () => {
      const meta = await io.readMetaFrom("trash", key);
      if (meta === undefined) return false;
      const target = /** @type {string} */ (meta.id);
      // 旧数据里可能有 id 不安全的 meta：留在回收站（不猜、不动），由调用方记为 unknown。
      if (!isSafeArtifactId(target)) return false;
      // 内层再锁目标 id：与 append/remove 串行（顺序固定 trash → artifact，无死锁）。
      return withWriteLock(target, async () => {
        if ((await readMeta(target)) !== undefined) return false;
        await io.ensureDir("artifacts");
        await io.moveTrashToArtifact(key, target);
        return true;
      });
    });
  }

  /**
   * 硬删回收站里的某个条目（清回收站）。只动 `artifacts-trash/<trashKey>` 这一层。
   * @param {string} trashKey
   * @returns {Promise<boolean>}
   */
  async function purge(trashKey) {
    const key = assertSafeArtifactId(trashKey, trashDir);
    return withWriteLock(trashLockKey(key), async () => {
      if ((await io.readMetaFrom("trash", key)) === undefined) return false;
      await io.removeTrashEntry(key);
      return true;
    });
  }

  return {
    root: dir,
    trashRoot: trashDir,
    create,
    append,
    list,
    read,
    readMeta,
    readNotes,
    writeNotes,
    archive,
    remove,
    restore,
    listTrash,
    purge,
  };
}
