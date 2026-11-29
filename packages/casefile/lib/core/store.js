// @ts-check
// core/store.js：项目文件的读写、版本守卫、审计。纯 Node，可单测。
//
// 存储布局（spec/02-architecture.md §3.2）：
//   <dataRoot>/projects/<id>/{project.json, evidence.jsonl, claims.jsonl,
//                            features.jsonl, unknowns.jsonl, audit.jsonl}
//
// 硬规则：
//   - 每个 JSON 文件带 version；读到更高版本 → 抛 readOnlyNewer，不静默改；
//   - 坏文件改名 `.broken` 并告警，不删除；
//   - JSONL append-only，修改用新记录 + supersedes（M0 先只追加）；
//   - 所有路径从 dataRoot 派生，不写死 ~/.dsh（可在临时目录里测）。

import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, extname, join } from "node:path";

import { writeJsonAtomicSync } from "../fs-atomic.js";
import { createAuditStore } from "./audit-store.js";
import { createBuilderSessions } from "./builder-sessions.js";
import { hashBytes } from "./digest.js";
import { CasefileInputError, ID_RE, SCHEMA_VERSION } from "./model.js";
import { createProjectRepo } from "./projects.js";
import { createProjectTrash } from "./trash.js";

/** 存储错误：带稳定 code。 */
export class CaseStoreError extends Error {
  /**
   * @param {string} code
   * @param {string} message
   */
  constructor(code, message) {
    super(message);
    this.name = "CaseStoreError";
    this.code = code;
  }
}

/** 每个项目的 JSONL 文件表。 */
const RECORD_FILES = /** @type {const} */ ({
  evidence: "evidence.jsonl",
  claims: "claims.jsonl",
  features: "features.jsonl",
  unknowns: "unknowns.jsonl",
  obligations: "obligations.jsonl",
  checks: "checks.jsonl",
  builds: "builds.jsonl",
  verifications: "verifications.jsonl",
  attestations: "attestations.jsonl",
});

/** 回收站条目名：`<ISO 时间戳（: . 换成 -）>-<projectId>`。只认这个形状，别的条目保留不删。 */

/** 归档单个产物的默认体积上限（64 MiB）：避免把整段录屏/大 HAR 读进主进程内存。 */

const DEFAULT_MAX_ARTIFACT_BYTES = 64 * 1024 * 1024;

/**
 * @param {unknown} value
 * @returns {value is Record<string, any>}
 */
function isRecord(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * 项目文件存储。
 */
export class CaseStore {
  /**
   * @param {{
   *   dataRoot: string,
   *   logger?: { warn: (...args: unknown[]) => void },
   *   maxArtifactBytes?: number,
   * }} options
   */
  constructor(options) {
    if (!options || typeof options.dataRoot !== "string" || options.dataRoot === "") {
      throw new CaseStoreError("no-data-root", "dataRoot 未配置：casefile 需要可注入的数据根目录");
    }
    this.dataRoot = options.dataRoot;
    this.logger = options.logger ?? { warn: () => {} };
    const configuredMaxArtifactBytes = options.maxArtifactBytes;
    /** @type {number} */
    this.maxArtifactBytes =
      typeof configuredMaxArtifactBytes === "number" && configuredMaxArtifactBytes > 0
        ? configuredMaxArtifactBytes
        : DEFAULT_MAX_ARTIFACT_BYTES;
    /** 进程内串行化用的 promise 链（按文件路径分键，单进程即可覆盖绝大部分并发）。 @type {Map<string, Promise<void>>} */
    this.locks = new Map();
    /** builder 会话索引文件（数据根级，不分项目）。 */

    // 项目回收站（搬迁/列表/恢复/彻底删除）见 core/trash.js；这里只把能力注入进去。
    // 项目库（建/读/改/归档 + 最近打开）见 core/projects.js。
    this.projects = createProjectRepo({
      dataRoot: this.dataRoot,
      logger: this.logger,
      projectDir: (/** @type {string} */ id) => this.projectDir(id),
      readJson: (/** @type {string} */ file) => this.readJson(file),
      writeJson: (/** @type {string} */ file, /** @type {any} */ value) =>
        this.writeJson(file, value),
      updateJson: (/** @type {string} */ file, /** @type {any} */ mutate) =>
        this.updateJson(file, mutate),
      withLock: (/** @type {string} */ key, /** @type {any} */ fn) => this.withLock(key, fn),
      audit: (/** @type {string} */ id, /** @type {any} */ entry) => this.audit(id, entry),
      CaseStoreError,
    });
    // builder 会话索引（集合语义 + 有界压缩）见 core/builder-sessions.js。
    this.builderSessions = createBuilderSessions({ dataRoot: this.dataRoot });
    // 审计落盘（项目内 / 数据根级）见 core/audit-store.js。
    this.auditStore = createAuditStore({
      dataRoot: this.dataRoot,
      projectDir: (/** @type {string} */ projectId) => this.projectDir(projectId),
    });
    this.trash = createProjectTrash({
      dataRoot: this.dataRoot,
      logger: this.logger,
      projectDir: (/** @type {string} */ projectId) => this.projectDir(projectId),
      getProject: (/** @type {string} */ projectId) => this.getProject(projectId),
      readJson: (/** @type {string} */ file) => this.readJson(file),
      CaseStoreError,
    });
    this.ensureRoot();
  }

  /** @returns {string} */
  get rootDir() {
    return this.dataRoot;
  }

  /** 创建数据根与 projects 目录。 */
  ensureRoot() {
    mkdirSync(join(this.dataRoot, "projects"), { recursive: true });
  }

  /**
   * 列出数据根下认识的 projectId（不认识的目录跳过）。
   * @returns {string[]}
   */
  listProjectIds() {
    return this.projects.listProjectIds();
  }

  /**
   * 记「最近打开的项目」（只用于提示，不代替会话指针；写失败不影响读）。
   * @param {string} projectId
   */
  markLastOpened(projectId) {
    this.projects.markLastOpened(projectId);
  }

  /** 读「最近打开的项目」id；文件不存在/读坏返回 null。 @returns {string | null} */
  lastOpenedProjectId() {
    return this.projects.lastOpenedProjectId();
  }

  /**
   * 建项目（不覆盖已有）。
   * @param {Record<string, any>} input
   * @returns {Record<string, any>}
   */
  createProject(input) {
    return this.projects.createProject(input);
  }

  /**
   * 读项目；不存在返回 null。
   * @param {string} projectId
   * @returns {Record<string, any> | null}
   */
  getProject(projectId) {
    return this.projects.getProject(projectId);
  }

  /**
   * 归档项目（只改 state，不搬目录）。
   * @param {string} projectId
   * @param {string} [reason]
   * @returns {Record<string, any>}
   */
  archiveProject(projectId, reason) {
    return this.projects.archiveProject(projectId, reason);
  }

  /**
   * 局部更新项目字段。
   * @param {string} projectId
   * @param {Record<string, any>} patch
   * @returns {Record<string, any>}
   */
  updateProject(projectId, patch) {
    return this.projects.updateProject(projectId, patch);
  }

  /**
   * 只更新 updatedAt（便宜的"最近活动"口径）。
   * @param {string} projectId
   */
  touch(projectId) {
    this.projects.touch(projectId);
  }

  /**
   * 由标题生成唯一 projectId。
   * @param {string} title
   * @returns {string}
   */
  uniqueProjectId(title) {
    return this.projects.uniqueProjectId(title);
  }

  /** 全部项目（按 updatedAt 倒序）。 @returns {Record<string, any>[]} */
  listProjects() {
    return this.projects.listProjects();
  }

  /** builder 会话索引文件路径（测试与排障用）。 @returns {string} */
  get builderSessionsFile() {
    return this.builderSessions.file;
  }

  /**
   * 记录一个 builder 子会话 id（数据根级，不分项目）。
   * @param {string} sessionId
   */
  recordBuilderSession(sessionId) {
    this.builderSessions.record(sessionId);
  }

  /** 把 builder 会话索引压回「只留最新 N 条唯一 id」（未超阈值不动文件）。 */
  compactBuilderSessions() {
    this.builderSessions.compact();
  }

  /** 读 builder 会话 id 集合。 @returns {Set<string>} */
  listBuilderSessions() {
    return this.builderSessions.list();
  }

  /**
   * 写审计（append-only）。
   * @param {string} projectId
   * @param {Record<string, any>} entry
   */
  audit(projectId, entry) {
    this.auditStore.audit(projectId, entry);
  }

  /**
   * 写数据根级审计（项目目录进回收站后仍可写）。
   * @param {Record<string, any>} entry
   */
  auditRoot(entry) {
    this.auditStore.auditRoot(entry);
  }

  /** 读数据根级审计。 @returns {Record<string, any>[]} */
  readAuditRoot() {
    return this.auditStore.readAuditRoot();
  }

  /**
   * 读项目内审计。
   * @param {string} projectId
   * @returns {Record<string, any>[]}
   */
  readAudit(projectId) {
    return this.auditStore.readAudit(projectId);
  }

  /**
   * 校验并返回项目目录。
   * @param {string} projectId
   * @returns {string}
   */
  projectDir(projectId) {
    if (!ID_RE.test(String(projectId ?? ""))) {
      throw new CaseStoreError("bad-project-id", `非法项目 id：${String(projectId)}`);
    }
    return join(this.dataRoot, "projects", projectId);
  }

  /**
   * 读一个 JSON 文件；坏文件改名 `.broken`，高版本抛错。
   * @param {string} file
   * @returns {Record<string, any> | null}
   */
  readJson(file) {
    if (!existsSync(file)) return null;
    let parsed;
    try {
      parsed = JSON.parse(readFileSync(file, "utf8"));
    } catch (error) {
      const broken = `${file}.broken`;
      try {
        renameSync(file, broken);
      } catch {
        /* ignore */
      }
      this.logger.warn(`casefile: 坏文件已改名 ${broken}：${String(error)}`);
      return null;
    }
    if (!isRecord(parsed)) return null;
    const version = Number(parsed.version ?? 0);
    if (version > SCHEMA_VERSION) {
      throw new CaseStoreError(
        "read-only-newer",
        `项目文件版本 ${version} 高于本插件支持的 ${SCHEMA_VERSION}；请升级 casefile 后重试（文件保持只读）`,
      );
    }
    return parsed;
  }

  /**
   * 原子写 JSON（原语见 ../fs-atomic.js：唯一临时名 + rename + 失败清理）。
   * **同步**是因为本包的 actions 是同步的；新代码不要再引入新的同步写路径。
   * @param {string} file
   * @param {Record<string, any>} value
   */
  writeJson(file, value) {
    writeJsonAtomicSync(file, value);
  }

  /**
   * 进程内按 key 串行化：`prior.then(fn)` 保证同一个文件的读-改-写不会交错。
   * 只覆盖单进程；跨进程仍可能竞争，但至少临时文件唯一，不会写出半截 JSON。
   * @template T
   * @param {string} key
   * @param {() => T | Promise<T>} fn
   * @returns {Promise<T>}
   */
  withLock(key, fn) {
    const prior = this.locks.get(key) ?? Promise.resolve();
    const run = prior.then(() => fn());
    const settled = run.then(
      () => {},
      () => {},
    );
    this.locks.set(key, settled);
    settled.then(() => {
      if (this.locks.get(key) === settled) this.locks.delete(key);
    });
    return run;
  }

  /**
   * 读-改-写一个 JSON 文件（在进程内锁里完成，避免丢失更新）。
   * 文件不存在时返回 null 且不创建。
   * `mutate` 可以是异步的：锁会一直持有到写盘完成，所以「读 → await → 写」不会交错。
   * 注意：node 的同步 IO 本身不可交错，锁覆盖的是**回调里含 await** 的情形；
   * 跨进程的竞争仍不覆盖（只靠唯一临时文件名保证不会写出半截 JSON）。
   * @param {string} file
   * @param {(current: Record<string, any>) => Record<string, any> | Promise<Record<string, any>>} mutate
   * @returns {Promise<Record<string, any> | null>}
   */
  updateJson(file, mutate) {
    return this.withLock(file, async () => {
      const current = this.readJson(file);
      if (current == null) return null;
      const next = (await mutate(current)) ?? current;
      this.writeJson(file, next);
      return next;
    });
  }

  /**
   * 追加一行 JSONL。
   * @param {string} projectId
   * @param {keyof typeof RECORD_FILES} name
   * @param {Record<string, any>} record
   */
  appendRecord(projectId, name, record) {
    const file = join(this.projectDir(projectId), RECORD_FILES[name]);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, `${JSON.stringify(record)}\n`, { encoding: "utf8", flag: "a" });
  }

  /**
   * 读一个 JSONL 文件（跳过空行与坏行）。
   * 同一 id 出现多次时**后者胜**：更新 = 追加同 id 的新记录（文件保持 append-only、可 diff）。
   * @param {string} projectId
   * @param {keyof typeof RECORD_FILES} name
   * @returns {Record<string, any>[]}
   */
  readRecords(projectId, name) {
    const file = join(this.projectDir(projectId), RECORD_FILES[name]);
    if (!existsSync(file)) return [];
    /** @type {Map<string, Record<string, any>>} */
    const byId = new Map();
    for (const line of readFileSync(file, "utf8").split("\n")) {
      const trimmed = line.trim();
      if (trimmed === "") continue;
      try {
        const parsed = JSON.parse(trimmed);
        if (!isRecord(parsed)) continue;
        const key = typeof parsed.id === "string" ? parsed.id : `__anon_${byId.size}`;
        byId.set(key, parsed);
      } catch (error) {
        this.logger.warn(`casefile: ${file} 有坏行已跳过：${String(error)}`);
      }
    }
    return [...byId.values()];
  }

  /**
   * 读一个项目的全部记录。
   * @param {string} projectId
   * @returns {{
   *   evidence: any[], claims: any[], features: any[], unknowns: any[], obligations: any[],
   *   checks: any[], builds: any[], verifications: any[], attestations: any[],
   * }}
   */
  readAll(projectId) {
    return {
      evidence: this.readRecords(projectId, "evidence"),
      claims: this.readRecords(projectId, "claims"),
      features: this.readRecords(projectId, "features"),
      unknowns: this.readRecords(projectId, "unknowns"),
      obligations: this.readRecords(projectId, "obligations"),
      checks: this.readRecords(projectId, "checks"),
      builds: this.readRecords(projectId, "builds"),
      verifications: this.readRecords(projectId, "verifications"),
      attestations: this.readRecords(projectId, "attestations"),
    };
  }

  /**
   * 把外部采集产物归档进项目目录，返回归档后的元信息。
   * 目的：/tmp 里的产物会被清理，清了就无法复算 sha256，项目只能停在 investigating。
   * @param {string} projectId
   * @param {string} sourcePath 绝对路径的现成产物
   * @returns {{ sha256: string, bytes: number, file: string, originalName: string }}
   */
  archiveArtifact(projectId, sourcePath) {
    const source = String(sourcePath ?? "").trim();
    if (source === "" || !existsSync(source)) {
      throw new CasefileInputError("invalid-input", `产物不存在：${source || "(空)"}`);
    }
    const stat = statSync(source);
    if (!stat.isFile()) {
      throw new CasefileInputError("invalid-input", `不是普通文件：${source}`);
    }
    // 先做 stat 预检再读正文：几百 MB 的 HAR/录屏直接 readFileSync 会让主进程内存尖峰（AUD-CASEFILE-06）。
    if (stat.size > this.maxArtifactBytes) {
      throw new CasefileInputError(
        "artifact-too-large",
        `产物 ${source} 有 ${stat.size} 字节，超过上限 ${this.maxArtifactBytes} 字节；请先裁剪或显式调大 maxArtifactBytes`,
      );
    }
    const bytes = readFileSync(source);
    const digest = hashBytes(bytes);
    const dir = join(this.projectDir(projectId), "artifacts");
    mkdirSync(dir, { recursive: true });
    const name = basename(source);
    const ext = extname(name);
    const file = join("artifacts", `${digest.slice(0, 16)}${ext}`);
    const target = join(this.projectDir(projectId), file);
    // 同样的内容只存一份：同一 sha256 已存在就直接复用
    if (!existsSync(target)) writeFileSync(target, bytes);
    return { sha256: digest, bytes: bytes.length, file, originalName: name };
  }
}
