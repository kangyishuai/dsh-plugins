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
import { createHash, randomBytes } from "node:crypto";
import { mkdir, readdir, readFile, rename, rm, stat } from "node:fs/promises";
import { dirname, join } from "node:path";
import { normalizeNotes } from "./annotations.js";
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
import { ARTIFACT_KINDS, ArtifactError, KIND_INFO, MAX_BYTES } from "./artifact-types.js";
import { publishFileExclusive, writeJsonAtomic } from "./fs-atomic.js";
import { artifactsDir, artifactsTrashDir } from "./paths.js";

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

/**
 * 校验并返回 id；不合法就抛 `artifacts/invalid`（调用方按 §8.4 的信封处理）。
 * `base` 给了就再核对一次 `dirname(join(base, id)) === base`（纵深防御，防未来有人把
 * 单段校验放宽后留下 `..` 口子）。
 * @param {unknown} id
 * @param {string} [base]
 * @returns {string}
 */
function assertSafeArtifactId(id, base) {
  const text = typeof id === "string" ? id : "";
  if (!isSafeArtifactId(text))
    throw new ArtifactError(
      "artifacts/invalid",
      `unsafe artifact id: ${text === "" ? "(empty)" : text}`,
    );
  if (base !== undefined && dirname(join(base, text)) !== base)
    throw new ArtifactError("artifacts/invalid", `artifact id escapes the store root: ${text}`);
  return text;
}

/** @param {Buffer | string} value */
function digest(value) {
  return createHash("sha256").update(value).digest("hex");
}

/**
 * 路径是否存在（不区分文件/目录；权限错误按"不存在"处理，交给后续操作报错）。
 * @param {string} path
 * @returns {Promise<boolean>}
 */
async function exists(path) {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

/**
 * @param {{ root: string }} options
 */
export function createArtifactStore({ root }) {
  const dir = artifactsDir(root);
  const trashDir = artifactsTrashDir(root);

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

  /** @param {string} id */
  const artifactDir = (id) => join(dir, assertSafeArtifactId(id, dir));
  /** @param {string} id */
  const metaPath = (id) => join(artifactDir(id), "meta.json");
  /** @param {string} id @returns {Promise<ArtifactMeta | undefined>} */
  async function readMeta(id) {
    try {
      return normalizeMeta(JSON.parse(await readFile(metaPath(id), "utf8")));
    } catch (error) {
      // 不安全的 id 必须原样抛出去（`artifacts/invalid`），不能伪装成"没有这个工件"。
      if (error instanceof ArtifactError) throw error;
      return undefined;
    }
  }

  /**
   * 原子写 meta（原语见 ./fs-atomic.js）。
   *
   * **写入时带 `schema`**：meta 是持久格式，没有版本号时「以后改结构」无法安全迁移——
   * 旧条目会被新代码按新语义读错。读侧 `normalizeMeta` 忽略不认识的字段，所以这是纯增量。
   * @param {string} id @param {ArtifactMeta} meta
   */
  async function writeMeta(id, meta) {
    await writeJsonAtomic(metaPath(id), { ...meta, schema: META_SCHEMA });
  }

  /**
   * 批注文件与 meta 同目录（v0.3）：一个工件一份，独立于契约行。
   * @param {string} id
   * @returns {string}
   */
  const notesPath = (id) => join(artifactDir(id), "notes.json");

  /**
   * 读批注：没有文件 = 空数组；**解析失败抛错**（绝不返回空数组假装"没有批注"，
   * 否则下一次写入会把用户的批注整份覆盖掉）。
   * @param {string} id
   * @returns {Promise<import("./annotations.js").ArtifactNote[]>}
   */
  async function readNotes(id) {
    const meta = await readMeta(id);
    if (meta === undefined)
      throw new ArtifactError("artifacts/not-found", `unknown artifact: ${id}`);
    try {
      const raw = await readFile(notesPath(id), "utf8");
      return normalizeNotes(JSON.parse(raw));
    } catch (error) {
      if (/** @type {any} */ (error)?.code === "ENOENT") return [];
      throw new ArtifactError(
        "artifacts/failed",
        `notes.json is unreadable for ${id}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  /**
   * 原子写批注（整份替换；条目上限由 ./annotations.js 保证）。
   * @param {string} id
   * @param {import("./annotations.js").ArtifactNote[]} notes
   * @returns {Promise<void>}
   */
  async function writeNotes(id, notes) {
    const meta = await readMeta(id);
    if (meta === undefined)
      throw new ArtifactError("artifacts/not-found", `unknown artifact: ${id}`);
    await writeJsonAtomic(notesPath(id), normalizeNotes(notes));
  }

  /**
   * 独占创建一个版本文件（`wx`，即 O_EXCL）：目标已存在就抛 EEXIST，由调用方重算版本号。
   * 先占名字（空文件），再把完整字节写进唯一 tmp 后 rename 覆盖占位：读者要么看到占位
   * （此时 meta 还没声明这个版本，不会被引用），要么看到完整字节——中途崩溃不会留下
   * 被当成正文的"半个版本"。
   * @param {string} file
   * @param {Buffer} data
   * @returns {Promise<void>}
   */
  function publishVersionFile(file, data) {
    return publishFileExclusive(file, data);
  }

  /**
   * 目录里已经出现的最大版本号（含未登记进 meta 的占位/残留文件）。
   * @param {string} id
   * @returns {Promise<number>}
   */
  async function maxVersionOnDisk(id) {
    /** @type {string[]} */
    let names = [];
    try {
      names = await readdir(artifactDir(id));
    } catch {
      return 0;
    }
    let max = 0;
    for (const name of names) {
      const match = /^v(\d+)\.[a-z0-9]{1,8}$/u.exec(name);
      if (match === null) continue;
      const version = Number(match[1]);
      if (Number.isInteger(version) && version > max) max = version;
    }
    return max;
  }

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
          : Math.max(meta.latest + 1, (await maxVersionOnDisk(id)) + 1);
      const file = join(artifactDir(id), `v${version}.${meta.ext}`);
      try {
        await mkdir(artifactDir(id), { recursive: true });
        await publishVersionFile(file, payload.data);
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
      if (await exists(metaPath(id))) continue;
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
        await mkdir(artifactDir(id), { recursive: true });
        await publishVersionFile(join(artifactDir(id), `v1.${payload.ext}`), payload.data);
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
   * @param {string} base
   * @returns {Promise<ArtifactMeta[]>}
   */
  async function scan(base) {
    /** @type {import("node:fs").Dirent[]} */
    let entries = [];
    try {
      entries = await readdir(base, { withFileTypes: true });
    } catch {
      return [];
    }
    /** @type {ArtifactMeta[]} */
    const metas = [];
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      if (entry.name.startsWith(".")) continue;
      const meta = await readMetaFrom(base, entry.name);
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
   * 从任意根目录（回收站也用）读 meta。
   * @param {string} base
   * @param {string} id
   * @returns {Promise<ArtifactMeta | undefined>}
   */
  async function readMetaFrom(base, id) {
    const safe = assertSafeArtifactId(id, base);
    try {
      return normalizeMeta(JSON.parse(await readFile(join(base, safe, "meta.json"), "utf8")));
    } catch (error) {
      if (error instanceof ArtifactError) throw error;
      return undefined;
    }
  }

  /**
   * 列表：默认全量（不含已归档），`options` 逐条过滤。
   * @param {ListOptions} [options]
   * @returns {Promise<ArtifactMeta[]>}
   */
  async function list(options = {}) {
    return filterArtifacts(await scan(dir), options);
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
    try {
      data = await readFile(join(artifactDir(id), `v${wanted}.${meta.ext}`));
    } catch (error) {
      if (/** @type {any} */ (error)?.code === "ENOENT")
        throw corruptVersionError(id, wanted, "the version file is missing");
      throw error;
    }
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
      await mkdir(trashDir, { recursive: true });
      // 回收站目录名（trashKey）是权威键：同名已存在时加时间后缀，绝不覆盖上一条。
      let key = safe;
      if (await exists(join(trashDir, key))) key = `${safe}.${Date.now().toString(36)}`;
      await rename(artifactDir(safe), join(trashDir, assertSafeArtifactId(key, trashDir)));
      return true;
    });
  }

  /**
   * 回收站条目：`trashKey`（目录名，权威键）→ meta。
   * 目录名与 `meta.id` 可能不同（同名 id 二次进回收站时会加时间后缀），所以调用方要用 trashKey。
   * @returns {Promise<Array<ArtifactMeta & { trashKey: string, trashedAt: number }>>}
   */
  async function listTrash() {
    /** @type {import("node:fs").Dirent[]} */
    let entries = [];
    try {
      entries = await readdir(trashDir, { withFileTypes: true });
    } catch {
      return [];
    }
    /** @type {Array<ArtifactMeta & { trashKey: string, trashedAt: number }>} */
    const rows = [];
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.name.startsWith(".")) continue;
      const meta = await readMetaFrom(trashDir, entry.name);
      if (meta === undefined) {
        console.warn(`[artifacts] skipping unknown trash entry: ${join(trashDir, entry.name)}`);
        continue;
      }
      let trashedAt = meta.updatedAt;
      try {
        trashedAt = (await stat(join(trashDir, entry.name))).mtimeMs;
      } catch {
        // 目录刚消失：用 meta 时间兜底。
      }
      rows.push({ ...meta, trashKey: entry.name, trashedAt });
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
      const meta = await readMetaFrom(trashDir, key);
      if (meta === undefined) return false;
      const target = /** @type {string} */ (meta.id);
      // 旧数据里可能有 id 不安全的 meta：留在回收站（不猜、不动），由调用方记为 unknown。
      if (!isSafeArtifactId(target)) return false;
      // 内层再锁目标 id：与 append/remove 串行（顺序固定 trash → artifact，无死锁）。
      return withWriteLock(target, async () => {
        if ((await readMeta(target)) !== undefined) return false;
        await mkdir(dir, { recursive: true });
        await rename(join(trashDir, key), artifactDir(target));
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
      if ((await readMetaFrom(trashDir, key)) === undefined) return false;
      await rm(join(trashDir, key), { recursive: true, force: true });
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
