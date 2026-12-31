// @ts-check
// POSIX 权限回归：casefile 私有数据根 0700、文件 0600、旧 0755/0644 迁移、符号链接 fail-closed、
// 硬链接跳过/写入拒绝。所有场景都在 mkdtemp 临时目录里，用真实 CaseStore/actions 流程验证。
import assert from "node:assert/strict";
import {
  chmodSync,
  existsSync,
  linkSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, test } from "node:test";

import { createActions } from "../lib/actions.js";
import { CaseStore } from "../lib/core/store.js";
import {
  appendPrivateFileSync,
  assertPrivateReadableSync,
  CasefileStorageError,
  ensurePrivateDirSync,
  initializePrivateStorage,
  movePrivateEntrySync,
  writePrivateFileSync,
  writePrivateJsonAtomicSync,
} from "../lib/private-storage.js";

const SKIP_POSIX = process.platform === "win32" ? "POSIX permission bits only" : false;

/** @type {string[]} */
const roots = [];
after(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

/** @param {string} prefix @returns {string} */
function tempDir(prefix) {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  roots.push(dir);
  return dir;
}

/** @param {string} target @returns {number} */
function modeOf(target) {
  return lstatSync(target).mode & 0o777;
}

/** @param {unknown} error @param {string} code */
function isStorageError(error, code) {
  return error instanceof CasefileStorageError && error.code === code;
}

/** @param {() => unknown} fn @param {string} code */
function throwsStorage(fn, code) {
  assert.throws(fn, (error) => isStorageError(error, code), `expected ${code}`);
}

/**
 * 权限断言固定 umask 022；否则 umask 077 会让「漏传 mode」的 0600 用例假通过。
 * @template T
 * @param {() => T | Promise<T>} task
 * @returns {Promise<T>}
 */
async function withUmask022(task) {
  const previous = process.umask(0o022);
  try {
    return await task();
  } finally {
    process.umask(previous);
  }
}

/**
 * 临时公共父目录 + 私有根（root 可能尚不存在，由 CaseStore 创建）。
 * @param {string} prefix
 * @returns {{ base: string, parent: string, root: string }}
 */
function makeLayout(prefix) {
  const base = tempDir(prefix);
  const parent = join(base, "public");
  mkdirSync(parent);
  chmodSync(parent, 0o755);
  return { base, parent, root: join(parent, "casefile") };
}

/**
 * 递归断言 casefile 私有树全部为目录 0700 / 普通文件 0600，没有符号链接或特殊文件。
 * @param {string} root
 */
function assertPrivateTree(root) {
  assert.equal(modeOf(root), 0o700, `root 必须是 0700：${root}`);
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    const full = join(root, entry.name);
    const info = lstatSync(full);
    if (info.isSymbolicLink()) assert.fail(`私有树内不应有符号链接：${full}`);
    if (info.isDirectory()) {
      assert.equal(modeOf(full), 0o700, `目录必须是 0700：${full}`);
      assertPrivateTree(full);
      continue;
    }
    if (!info.isFile()) assert.fail(`私有树内不应有特殊文件：${full}`);
    assert.equal(modeOf(full), 0o600, `文件必须是 0600：${full}`);
  }
}

/** @param {string} file @param {string | Buffer} expected */
function assertContent(file, expected) {
  const actual = readFileSync(file);
  const want = typeof expected === "string" ? Buffer.from(expected, "utf8") : expected;
  assert.deepEqual(actual, want, `迁移只改权限，不改内容：${file}`);
}

test(
  "迁移：旧 0755/0644 私有数据收紧为 0700/0600 且逐字节保留；未知条目、公共父目录与硬链接不动",
  { skip: SKIP_POSIX },
  async () =>
    withUmask022(async () => {
      const { base, parent, root } = makeLayout("casefile-perm-legacy-");
      mkdirSync(root);
      chmodSync(root, 0o755);
      const siblingDir = join(parent, "other");
      mkdirSync(siblingDir);
      chmodSync(siblingDir, 0o755);
      const siblingFile = join(parent, "keep.txt");
      writeFileSync(siblingFile, "keep\n");
      chmodSync(siblingFile, 0o644);

      /** @type {Map<string, string | Buffer>} */
      const expected = new Map();
      /** @type {Set<string>} */
      const legacyDirs = new Set();
      /**
       * 在旧版本留下的 0755/0644 布局里写文件（目录用 0755）。
       * @param {string} file
       * @param {string | Buffer} content
       */
      function legacyFile(file, content) {
        mkdirSync(dirname(file), { recursive: true });
        let current = dirname(file);
        while (current.startsWith(root) && current !== root) {
          legacyDirs.add(current);
          current = dirname(current);
        }
        writeFileSync(file, content);
        chmodSync(file, 0o644);
        expected.set(file, content);
      }
      const project = join(root, "projects", "p1");
      const stamp = "2026-12-31T00-00-00-000Z";
      legacyFile(join(root, "audit.jsonl"), `${JSON.stringify({ action: "root/legacy" })}\n`);
      legacyFile(join(root, "last-opened.json"), `${JSON.stringify({ projectId: "p1" })}\n`);
      legacyFile(join(root, "session-pointers.json"), `${JSON.stringify({ pointers: {} })}\n`);
      legacyFile(
        join(project, "project.json"),
        `${JSON.stringify({ version: 1, id: "p1", title: "Legacy" })}\n`,
      );
      legacyFile(join(project, "evidence.jsonl"), '{"id":"ev1","summary":"old"}\n');
      legacyFile(join(project, "claims.jsonl"), '{"id":"c1","text":"old","selected":false}\n');
      legacyFile(join(project, "audit.jsonl"), '{"action":"project/legacy"}\n');
      legacyFile(join(project, "artifacts", "artifact.bin"), Buffer.from([0, 1, 2, 255, 254, 10]));
      legacyFile(join(project, "checks", "check.json"), '{"id":"chk1"}\n');
      legacyFile(join(project, "spec", stamp, "spec.json"), '{"version":1}\n');
      legacyFile(join(project, "spec", stamp, "brief.md"), "# legacy brief\n");
      legacyFile(join(project, "reports", stamp, "report.md"), "# legacy report\n");
      legacyFile(join(project, "reports", stamp, "report.json"), '{"generatedAt":"old"}\n');
      legacyFile(
        join(project, "bundles", stamp, "bundle.json"),
        '{"integrity":{"digest":"old"}}\n',
      );
      legacyFile(
        join(root, "trash", "2026-12-31T00-00-00-000Z-old", "project.json"),
        '{"id":"old"}\n',
      );
      legacyFile(
        join(root, "trash", "2026-12-31T00-00-00-000Z-old", "nested", "notes.txt"),
        "trash notes\n",
      );

      // 旧版本下所有已知目录都应是 0755（用 umask 022 创建）。
      for (const dir of legacyDirs) {
        assert.equal(modeOf(dir), 0o755, `旧目录应为 0755：${dir}`);
        chmodSync(dir, 0o755);
      }
      for (const [file] of expected) assert.equal(modeOf(file), 0o644, `旧文件应为 0644：${file}`);

      // 未知顶层条目（用户文件、目录、.DS_Store）不属于迁移范围。
      const unknownNotes = join(root, "notes.txt");
      writeFileSync(unknownNotes, "user notes\n");
      chmodSync(unknownNotes, 0o644);
      const unknownDir = join(root, "misc");
      mkdirSync(unknownDir);
      chmodSync(unknownDir, 0o755);
      const unknownInside = join(unknownDir, "inside.txt");
      writeFileSync(unknownInside, "inside\n");
      chmodSync(unknownInside, 0o644);
      const dsStore = join(root, ".DS_Store");
      writeFileSync(dsStore, "metadata\n");
      chmodSync(dsStore, 0o644);

      // 硬链接：chmod inode 会误伤私有根外部的同一 inode，必须跳过迁移。
      const externalBuilder = join(base, "external-builder.jsonl");
      writeFileSync(externalBuilder, '{"sessionId":"external"}\n');
      chmodSync(externalBuilder, 0o644);
      linkSync(externalBuilder, join(root, "builder-sessions.jsonl"));
      const externalArtifact = join(base, "external-hard.bin");
      writeFileSync(externalArtifact, Buffer.from([9, 8, 7, 6]));
      chmodSync(externalArtifact, 0o644);
      const hardArtifact = join(project, "artifacts", "hard.bin");
      linkSync(externalArtifact, hardArtifact);

      const store = new CaseStore({ dataRoot: root });
      assert.equal(store.storageReady, true);
      assert.equal(modeOf(root), 0o700);
      assert.equal(modeOf(parent), 0o755, "root 以上的公共父目录不能收紧");
      for (const dir of legacyDirs) assert.equal(modeOf(dir), 0o700, `旧目录应迁移为 0700：${dir}`);
      for (const [file, content] of expected) {
        assert.equal(modeOf(file), 0o600, `旧文件应迁移为 0600：${file}`);
        assertContent(file, content);
      }
      assert.equal(modeOf(siblingDir), 0o755);
      assert.equal(modeOf(siblingFile), 0o644);
      assert.equal(readFileSync(siblingFile, "utf8"), "keep\n");
      assert.equal(modeOf(unknownNotes), 0o644, "未知顶层文件不迁移");
      assert.equal(modeOf(unknownDir), 0o755, "未知顶层目录不迁移、不递归");
      assert.equal(modeOf(unknownInside), 0o644);
      assert.equal(modeOf(dsStore), 0o644);
      assert.equal(modeOf(externalBuilder), 0o644, "硬链接文件跳过迁移");
      assert.equal(modeOf(join(root, "builder-sessions.jsonl")), 0o644);
      assert.equal(modeOf(externalArtifact), 0o644);
      assert.equal(modeOf(hardArtifact), 0o644);
      assert.equal(lstatSync(externalBuilder).nlink, 2, "迁移不应断开硬链接");
      assertContent(join(root, "builder-sessions.jsonl"), '{"sessionId":"external"}\n');
      assertContent(externalArtifact, Buffer.from([9, 8, 7, 6]));

      // 迁移后既有读取/列表/项目可读性不变。
      assert.equal(store.getProject("p1")?.title, "Legacy");
      assert.deepEqual(store.listProjectIds(), ["p1"]);
      assert.equal(store.lastOpenedProjectId(), "p1");
      assert.equal(store.readAuditRoot()[0]?.action, "root/legacy");

      // 再次初始化保持幂等，内容不动。
      assert.equal(initializePrivateStorage(root), true);
      for (const [file, content] of expected) assertContent(file, content);
      assert.equal(modeOf(join(root, "builder-sessions.jsonl")), 0o644);
    }),
);

test(
  "写入守卫：逐段 0700、覆盖截断、原子 JSON 0600，越界/符号链接/硬链接/非目录拒绝",
  { skip: SKIP_POSIX },
  async () =>
    withUmask022(async () => {
      const { base, parent, root } = makeLayout("casefile-perm-guard-");
      mkdirSync(root);
      chmodSync(root, 0o755);
      const outside = join(base, "outside");
      mkdirSync(outside);
      chmodSync(outside, 0o755);
      const outsideFile = join(outside, "secret.txt");
      writeFileSync(outsideFile, "outside secret\n");
      chmodSync(outsideFile, 0o644);

      const nested = join(root, "projects", "p1", "deep", "sub");
      ensurePrivateDirSync(root, nested);
      for (const dir of [
        root,
        join(root, "projects"),
        join(root, "projects", "p1"),
        dirname(nested),
        nested,
      ]) {
        assert.equal(modeOf(dir), 0o700, `逐段创建/收紧为 0700：${dir}`);
      }
      assert.equal(modeOf(parent), 0o755);

      const file = join(nested, "record.jsonl");
      writePrivateFileSync(root, file, "first line\n");
      assert.equal(modeOf(file), 0o600);
      assert.equal(readFileSync(file, "utf8"), "first line\n");
      writePrivateFileSync(root, file, "x");
      assert.equal(readFileSync(file, "utf8"), "x", "覆盖写必须截断旧内容");
      assert.equal(modeOf(file), 0o600);
      appendPrivateFileSync(root, file, "more\n");
      assert.equal(readFileSync(file, "utf8"), "xmore\n");
      assert.equal(modeOf(file), 0o600);

      const jsonFile = join(root, "projects", "p1", "last-opened.json");
      writePrivateJsonAtomicSync(root, jsonFile, { version: 1, projectId: "p1" });
      assert.equal(modeOf(jsonFile), 0o600);
      assert.deepEqual(JSON.parse(readFileSync(jsonFile, "utf8")), { version: 1, projectId: "p1" });
      assert.equal(
        readdirSync(dirname(jsonFile)).some((name) => name.includes(".tmp")),
        false,
        "原子写不应留下临时文件",
      );

      const escaped = join(root, "..", "escaped.txt");
      throwsStorage(
        () => writePrivateFileSync(root, escaped, "x"),
        "casefile-storage-outside-root",
      );
      throwsStorage(
        () => ensurePrivateDirSync(root, join(root, "..", "outside-dir")),
        "casefile-storage-outside-root",
      );
      throwsStorage(
        () => writePrivateJsonAtomicSync(root, escapePath(root), { x: 1 }),
        "casefile-storage-outside-root",
      );
      assert.equal(existsSync(escaped), false);
      assert.equal(existsSync(join(parent, "outside-dir")), false);
      assert.equal(modeOf(parent), 0o755);

      const plainFile = join(root, "plain.txt");
      writePrivateFileSync(root, plainFile, "plain\n");
      throwsStorage(
        () => ensurePrivateDirSync(root, join(plainFile, "sub")),
        "casefile-storage-not-directory",
      );
      throwsStorage(
        () => writePrivateFileSync(root, join(plainFile, "sub", "f"), "x"),
        "casefile-storage-not-directory",
      );
      assert.equal(modeOf(plainFile), 0o600);

      const dirTarget = join(root, "directory-target");
      ensurePrivateDirSync(root, dirTarget);
      throwsStorage(() => writePrivateFileSync(root, dirTarget, "x"), "casefile-storage-not-file");
      throwsStorage(() => appendPrivateFileSync(root, dirTarget, "x"), "casefile-storage-not-file");
      throwsStorage(
        () => writePrivateJsonAtomicSync(root, dirTarget, {}),
        "casefile-storage-not-file",
      );

      const linkFile = join(root, "linked.jsonl");
      symlinkSync(outsideFile, linkFile, "file");
      throwsStorage(() => appendPrivateFileSync(root, linkFile, "x"), "casefile-storage-symlink");
      throwsStorage(() => writePrivateFileSync(root, linkFile, "x"), "casefile-storage-symlink");
      throwsStorage(
        () => writePrivateJsonAtomicSync(root, linkFile, {}),
        "casefile-storage-symlink",
      );
      throwsStorage(() => assertPrivateReadableSync(root, linkFile), "casefile-storage-symlink");

      const linkDir = join(root, "linked-dir");
      symlinkSync(outside, linkDir, "dir");
      throwsStorage(
        () => ensurePrivateDirSync(root, join(linkDir, "sub")),
        "casefile-storage-symlink",
      );
      throwsStorage(
        () => writePrivateFileSync(root, join(linkDir, "f"), "x"),
        "casefile-storage-symlink",
      );

      const externalHard = join(base, "external-hard.bin");
      writeFileSync(externalHard, "hard external\n");
      chmodSync(externalHard, 0o644);
      const hard = join(root, "hard.jsonl");
      linkSync(externalHard, hard);
      throwsStorage(() => appendPrivateFileSync(root, hard, "x"), "casefile-storage-hardlink");
      throwsStorage(() => writePrivateFileSync(root, hard, "x"), "casefile-storage-hardlink");
      throwsStorage(() => writePrivateJsonAtomicSync(root, hard, {}), "casefile-storage-hardlink");
      throwsStorage(
        () => movePrivateEntrySync(root, hard, join(root, "moved.jsonl")),
        "casefile-storage-hardlink",
      );
      throwsStorage(
        () => movePrivateEntrySync(root, linkFile, join(root, "moved.jsonl")),
        "casefile-storage-symlink",
      );
      assert.equal(modeOf(externalHard), 0o644);
      assert.equal(modeOf(hard), 0o644);
      assert.equal(readFileSync(externalHard, "utf8"), "hard external\n");
      assert.equal(lstatSync(externalHard).nlink, 2);

      const movable = join(root, "movable.txt");
      writePrivateFileSync(root, movable, "move me\n");
      const moved = join(root, "moved", "target.txt");
      movePrivateEntrySync(root, movable, moved);
      assert.equal(existsSync(movable), false);
      assert.equal(modeOf(moved), 0o600);
      assert.equal(modeOf(dirname(moved)), 0o700);
      assert.equal(readFileSync(moved, "utf8"), "move me\n");

      const readable = join(root, "readable.json");
      writePrivateFileSync(root, readable, '{"ok":true}');
      assert.equal(assertPrivateReadableSync(root, readable), true);
      assert.equal(assertPrivateReadableSync(root, join(root, "missing.json")), false);
      throwsStorage(() => assertPrivateReadableSync(root, dirTarget), "casefile-storage-not-file");

      assert.equal(modeOf(outsideFile), 0o644);
      assert.equal(readFileSync(outsideFile, "utf8"), "outside secret\n");
      assert.deepEqual(readdirSync(outside), ["secret.txt"], "失败写入不能落到外部目录");
    }),
);

/** @param {string} root @returns {string} */
function escapePath(root) {
  return join(root, "..", "escaped-json.json");
}

test(
  "新写入：真实 CaseStore/actions 流程生成的私有目录 0700、文件 0600；外部产物源不变",
  { skip: SKIP_POSIX },
  async () =>
    withUmask022(async () => {
      const { parent, root } = makeLayout("casefile-perm-new-");
      const keep = join(parent, "keep.txt");
      writeFileSync(keep, "keep\n");
      chmodSync(keep, 0o644);
      assert.equal(existsSync(root), false);

      const store = new CaseStore({ dataRoot: root });
      assert.equal(store.storageReady, true);
      assert.equal(modeOf(parent), 0o755);
      assert.equal(modeOf(root), 0o700, "缺失的私有根创建为 0700");
      assert.equal(modeOf(join(root, "projects")), 0o700, "正常路径 projects 目录 0700");

      const project = store.createProject({ title: "Permissions" });
      assert.equal(modeOf(join(root, "projects", project.id)), 0o700);
      assert.equal(modeOf(join(root, "projects", project.id, "project.json")), 0o600);
      assert.equal(modeOf(join(root, "projects", project.id, "audit.jsonl")), 0o600);

      store.appendRecord(project.id, "claims", {
        id: "claim-perm",
        text: "claim",
        kind: "structure",
        status: "observed",
      });
      assert.equal(modeOf(join(root, "projects", project.id, "claims.jsonl")), 0o600);
      store.auditRoot({ actor: "user", action: "test/root-audit" });
      assert.equal(modeOf(join(root, "audit.jsonl")), 0o600);
      store.recordBuilderSession("builder-perm");
      assert.equal(modeOf(join(root, "builder-sessions.jsonl")), 0o600);
      assert.equal(store.listBuilderSessions().has("builder-perm"), true);
      store.markLastOpened(project.id);
      assert.equal(modeOf(join(root, "last-opened.json")), 0o600);
      assert.equal(store.lastOpenedProjectId(), project.id);

      const actions = createActions({ store, dataRoot: root });
      const session = { agent: { id: "session-perm" } };
      const opened = await actions.openProject({ title: "Actions" }, session);
      assert.equal(modeOf(join(root, "last-opened.json")), 0o600);
      assert.equal(modeOf(join(root, "session-pointers.json")), 0o600);
      assert.equal(actions.recall(session), opened.id);

      const source = join(parent, "capture.html");
      writeFileSync(source, "<html>采集产物</html>");
      chmodSync(source, 0o644);
      const evidence = await actions.addEvidence(opened.id, {
        summary: "外部采集快照",
        artifactPath: source,
      });
      assert.ok(evidence.artifact?.file);
      const archived = join(root, "projects", opened.id, evidence.artifact.file);
      assert.equal(modeOf(archived), 0o600);
      assert.equal(modeOf(join(root, "projects", opened.id, "artifacts")), 0o700);
      assert.equal(modeOf(source), 0o644, "归档只读外部源文件，不能改变其权限");
      assert.equal(readFileSync(source, "utf8"), "<html>采集产物</html>");
      assert.equal(modeOf(keep), 0o644);

      const claim = await actions.addClaim(opened.id, {
        text: "选中的结论",
        kind: "structure",
        status: "observed",
        evidenceIds: [evidence.id],
      });
      await actions.selectClaims(opened.id, [claim.id], true);

      const spec = await actions.exportSpecPack(opened.id);
      const specDir = String(spec.data?.path);
      assert.ok(specDir.startsWith(join(root, "projects", opened.id, "spec")));
      assert.equal(modeOf(specDir), 0o700);
      assert.equal(modeOf(join(specDir, "spec.json")), 0o600);
      assert.equal(modeOf(join(specDir, "brief.md")), 0o600);
      assert.equal(JSON.parse(readFileSync(join(specDir, "spec.json"), "utf8")).claims.length, 1);

      const report = await actions.exportReport(opened.id, { format: "both" });
      const reportDir = String(report.path);
      assert.equal(modeOf(reportDir), 0o700);
      for (const name of ["report.md", "report.html", "report.json"]) {
        assert.equal(modeOf(join(reportDir, name)), 0o600, `报告文件 0600：${name}`);
      }
      assert.ok(JSON.parse(readFileSync(join(reportDir, "report.json"), "utf8")).generatedAt);

      const bundle = await actions.exportBundle(opened.id);
      const bundleDir = String(bundle.path);
      assert.equal(modeOf(bundleDir), 0o700);
      assert.equal(modeOf(join(bundleDir, "bundle.json")), 0o600);
      assert.match(
        JSON.parse(readFileSync(join(bundleDir, "bundle.json"), "utf8")).integrity.digest,
        /^[0-9a-f]{64}$/u,
      );

      assertPrivateTree(root);
      assert.equal(modeOf(parent), 0o755);
      assert.equal(modeOf(keep), 0o644);
      assert.equal(modeOf(source), 0o644);
      assert.equal(store.getProject(opened.id)?.id, opened.id);
      assert.ok(store.readAuditRoot().some((row) => row.action === "test/root-audit"));
      assert.ok(store.readAudit(opened.id).some((row) => row.action === "spec/export"));
    }),
);

test(
  "builder-sessions 压缩重写仍经守卫：文件 0600、目录 0700，超限后压到阈值以下",
  { skip: SKIP_POSIX },
  async () =>
    withUmask022(async () => {
      const { parent, root } = makeLayout("casefile-perm-compact-");
      mkdirSync(root);
      chmodSync(root, 0o755);
      const file = join(root, "builder-sessions.jsonl");
      const lines = [];
      for (let i = 0; i < 6000; i += 1) {
        lines.push(
          `${JSON.stringify({ sessionId: `builder-${i}`, at: "2026-12-31T00:00:00.000Z" })}\n`,
        );
      }
      writeFileSync(file, lines.join(""), "utf8");
      chmodSync(file, 0o644);
      assert.ok(statSync(file).size > 256 * 1024);

      const store = new CaseStore({ dataRoot: root });
      assert.equal(modeOf(file), 0o600, "初始化迁移旧索引为 0600");
      store.compactBuilderSessions();
      assert.equal(modeOf(file), 0o600);
      assert.equal(modeOf(root), 0o700);
      assert.equal(modeOf(parent), 0o755);
      assert.ok(statSync(file).size < 256 * 1024, "压缩后必须低于阈值");
      assert.equal(store.listBuilderSessions().has("builder-5999"), true);
    }),
);

test("回收站：drop/restore 搬移保留项目内容与 0700/0600 权限", { skip: SKIP_POSIX }, async () =>
  withUmask022(async () => {
    const { parent, root } = makeLayout("casefile-perm-trash-");
    const store = new CaseStore({ dataRoot: root });
    const actions = createActions({ store, dataRoot: root });
    const project = await actions.openProject({ title: "Trash Me" });
    await actions.addClaim(project.id, { text: "保留的结论" });
    assertPrivateTree(root);

    const dropped = await actions.dropProject(project.id, { confirm: true });
    assert.equal(modeOf(join(root, "trash")), 0o700);
    assert.equal(modeOf(dropped.trashedTo), 0o700);
    assert.equal(modeOf(join(dropped.trashedTo, "project.json")), 0o600);
    assert.equal(modeOf(join(dropped.trashedTo, "claims.jsonl")), 0o600);
    assert.equal(existsSync(join(root, "projects", project.id)), false);
    assert.equal(modeOf(join(root, "audit.jsonl")), 0o600);
    assertPrivateTree(root);

    const restored = await actions.restoreTrash(String(dropped.trashedTo.split("/").at(-1)));
    assert.equal(restored.restoredTo, join(root, "projects", project.id));
    assert.equal(modeOf(restored.restoredTo), 0o700);
    assert.equal(modeOf(join(restored.restoredTo, "project.json")), 0o600);
    assert.equal(modeOf(join(restored.restoredTo, "claims.jsonl")), 0o600);
    assert.equal(store.getProject(project.id)?.title, "Trash Me");
    assert.equal(store.readRecords(project.id, "claims").length, 1);
    assert.equal(modeOf(parent), 0o755);
    assertPrivateTree(root);
  }),
);

test(
  "符号链接：私有根是链接时初始化 warn/false，CaseStore 不抛错，写入拒绝且目标不变",
  { skip: SKIP_POSIX },
  async () =>
    withUmask022(async () => {
      const { base, parent, root } = makeLayout("casefile-perm-root-link-");
      const outside = join(base, "outside");
      mkdirSync(outside);
      chmodSync(outside, 0o755);
      symlinkSync(outside, root, "dir");

      /** @type {string[]} */
      const warnings = [];
      const logger = {
        warn(/** @type {unknown} */ message) {
          warnings.push(String(message));
        },
      };
      assert.equal(initializePrivateStorage(root, logger), false);
      assert.equal(warnings.length, 1);
      assert.match(warnings[0] ?? "", /unable to harden private storage/u);
      assert.match(warnings[0] ?? "", /refusing symlinked private storage/u);
      assert.equal(modeOf(outside), 0o755);
      assert.deepEqual(readdirSync(outside), []);

      const store = new CaseStore({ dataRoot: root, logger });
      assert.equal(store.storageReady, false, "初始化失败不阻断构造，但记录失败状态");
      assert.equal(warnings.length, 2, "CaseStore 构造再次尝试并只 warn");
      throwsStorage(() => store.createProject({ title: "Blocked" }), "casefile-storage-symlink");
      throwsStorage(
        () => store.writeJson(join(root, "session-pointers.json"), { version: 1, pointers: {} }),
        "casefile-storage-symlink",
      );
      assert.equal(modeOf(outside), 0o755);
      assert.deepEqual(readdirSync(outside), []);
      assert.equal(modeOf(parent), 0o755);

      // logger.warn 自己抛错也必须被吞掉，初始化仍只返回 false。
      let failed = true;
      assert.doesNotThrow(() => {
        failed = initializePrivateStorage(root, {
          warn() {
            throw new Error("logger down");
          },
        });
      });
      assert.equal(failed, false);

      // 异步拒绝的 logger.warn 也不能留下未处理的 rejection。
      let unhandled = 0;
      const onUnhandled = () => {
        unhandled += 1;
      };
      process.on("unhandledRejection", onUnhandled);
      try {
        assert.equal(
          initializePrivateStorage(root, {
            warn() {
              return Promise.reject(new Error("async logger down"));
            },
          }),
          false,
        );
        await new Promise((resolve) => setImmediate(resolve));
        assert.equal(unhandled, 0);
      } finally {
        process.off("unhandledRejection", onUnhandled);
      }
    }),
);

test(
  "符号链接：已知根文件是链接时初始化 fail-closed，读取/写入都拒绝且目标不变",
  { skip: SKIP_POSIX },
  async () =>
    withUmask022(async () => {
      const { base, parent, root } = makeLayout("casefile-perm-file-link-");
      mkdirSync(root);
      chmodSync(root, 0o755);
      const outside = join(base, "outside");
      mkdirSync(outside);
      chmodSync(outside, 0o755);
      const target = join(outside, "audit-target.jsonl");
      const targetContent = `${JSON.stringify({ action: "outside" })}\n`;
      writeFileSync(target, targetContent);
      chmodSync(target, 0o644);
      const link = join(root, "audit.jsonl");
      symlinkSync(target, link, "file");

      /** @type {string[]} */
      const warnings = [];
      const logger = {
        warn(/** @type {unknown} */ message) {
          warnings.push(String(message));
        },
      };
      assert.equal(initializePrivateStorage(root, logger), false);
      assert.equal(warnings.length, 1);
      assert.match(warnings[0] ?? "", /refusing symlinked private storage file/u);
      assert.equal(modeOf(target), 0o644);
      assert.equal(readFileSync(target, "utf8"), targetContent);

      const store = new CaseStore({ dataRoot: root, logger });
      assert.equal(store.storageReady, false);
      assert.ok(warnings.length >= 2);
      throwsStorage(
        () => store.writeJson(link, { version: 1, action: "overwritten" }),
        "casefile-storage-symlink",
      );
      throwsStorage(() => store.readJson(link), "casefile-storage-symlink");
      assert.equal(modeOf(target), 0o644);
      assert.equal(readFileSync(target, "utf8"), targetContent);
      assert.equal(modeOf(parent), 0o755);
      assert.equal(modeOf(outside), 0o755);
    }),
);

test(
  "符号链接：projects 子目录是链接时迁移 fail-closed，不跟随也不改目标",
  { skip: SKIP_POSIX },
  async () =>
    withUmask022(async () => {
      const { base, root } = makeLayout("casefile-perm-subdir-link-");
      mkdirSync(root);
      chmodSync(root, 0o755);
      const projects = join(root, "projects");
      mkdirSync(projects);
      chmodSync(projects, 0o755);
      const outside = join(base, "outside");
      mkdirSync(outside);
      chmodSync(outside, 0o755);
      const victim = join(outside, "victim.txt");
      writeFileSync(victim, "victim\n");
      chmodSync(victim, 0o644);
      symlinkSync(outside, join(projects, "linked"), "dir");

      /** @type {string[]} */
      const warnings = [];
      const logger = {
        warn(/** @type {unknown} */ message) {
          warnings.push(String(message));
        },
      };
      assert.equal(initializePrivateStorage(root, logger), false);
      assert.equal(warnings.length, 1);
      assert.match(warnings[0] ?? "", /refusing symlinked private storage entry/u);
      assert.equal(modeOf(outside), 0o755);
      assert.equal(modeOf(victim), 0o644);
      assert.equal(readFileSync(victim, "utf8"), "victim\n");
      assert.deepEqual(readdirSync(outside), ["victim.txt"]);

      throwsStorage(
        () => writePrivateFileSync(root, join(projects, "linked", "new.jsonl"), "x"),
        "casefile-storage-symlink",
      );
      assert.equal(modeOf(outside), 0o755);
      assert.deepEqual(readdirSync(outside), ["victim.txt"]);
    }),
);

test(
  "符号链接：projects 内目标文件是链接时迁移 fail-closed，内容与目标模式不变",
  { skip: SKIP_POSIX },
  async () =>
    withUmask022(async () => {
      const { base, root } = makeLayout("casefile-perm-target-link-");
      mkdirSync(root);
      chmodSync(root, 0o755);
      const project = join(root, "projects", "p1");
      mkdirSync(project, { recursive: true });
      chmodSync(project, 0o755);
      const outside = join(base, "outside");
      mkdirSync(outside);
      chmodSync(outside, 0o755);
      const target = join(outside, "target.json");
      const targetContent = `${JSON.stringify({ version: 1, id: "p1", title: "Outside" })}\n`;
      writeFileSync(target, targetContent);
      chmodSync(target, 0o644);
      symlinkSync(target, join(project, "project.json"), "file");

      /** @type {string[]} */
      const warnings = [];
      const logger = {
        warn(/** @type {unknown} */ message) {
          warnings.push(String(message));
        },
      };
      assert.equal(initializePrivateStorage(root, logger), false);
      assert.equal(warnings.length, 1);
      assert.match(warnings[0] ?? "", /refusing symlinked private storage entry/u);
      assert.equal(modeOf(outside), 0o755);
      assert.equal(modeOf(target), 0o644);
      assert.equal(readFileSync(target, "utf8"), targetContent);

      throwsStorage(
        () => writePrivateFileSync(root, join(project, "project.json"), "{}"),
        "casefile-storage-symlink",
      );
      assert.equal(modeOf(target), 0o644);
      assert.equal(readFileSync(target, "utf8"), targetContent);
    }),
);
