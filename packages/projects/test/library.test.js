// @ts-check
// B5 · F33/F34/U15：Library 的纯逻辑与自存映射落盘。
// 为什么先测这一层：artifacts 在冒烟环境里**没装**，产物面的正确性只能靠
// 「自存映射 + 降级判定」的单测保证；宿主真实服务由 libraryView 的降级路径兜底。
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";

import {
  artifactsDegradation,
  mergeArtifactRefs,
  normalizeArtifactRef,
  provenanceOf,
  refFromArtifactRow,
  summarizeArtifactRefs,
} from "../lib/library.js";
import { createLibraryView } from "../lib/library-view.js";
import { ProjectStore } from "../lib/store.js";

/** @type {string} */
let root;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "dsh-projects-library-"));
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe("F33 产物引用归一（不编造、不越界）", () => {
  it("缺 id / 路径穿越 / 点开头 → 拒绝；正常行保留字段", () => {
    assert.equal(normalizeArtifactRef({}), null);
    assert.equal(normalizeArtifactRef({ id: "" }), null);
    assert.equal(normalizeArtifactRef({ id: "../escape" }), null);
    assert.equal(normalizeArtifactRef({ id: "a/b" }), null);
    assert.equal(normalizeArtifactRef({ id: ".hidden" }), null);
    const ref = normalizeArtifactRef({
      id: "art-1",
      title: "  Weekly report  ",
      kind: "MARKDOWN",
      version: 3,
      bytes: 2048,
      updatedAt: 1_700_000_000_000,
      sessionId: "s-1",
      source: { sessionId: "s-1", toolCallId: "call-9", via: "tool" },
    });
    assert.equal(ref?.id, "art-1");
    assert.equal(ref?.title, "Weekly report");
    assert.equal(ref?.kind, "markdown");
    assert.equal(ref?.version, 3);
    assert.equal(ref?.bytes, 2048);
    assert.equal(ref?.updatedAt, 1_700_000_000_000);
    assert.equal(ref?.source?.toolCallId, "call-9");
    // 未知类型不强行归成 html：UI 走兜底样式，但数据要保真
    assert.equal(normalizeArtifactRef({ id: "x", kind: "pdf" })?.kind, "pdf");
  });

  it("合并按 id 去重、版本更新覆盖、按更新时间倒序、上限 200", () => {
    const merged = mergeArtifactRefs(
      [
        { id: "a", version: 1, updatedAt: 10 },
        { id: "b", version: 1, updatedAt: 30 },
      ],
      { id: "a", version: 2, updatedAt: 20 },
    );
    assert.deepEqual(
      merged.map((item) => `${item.id}:v${item.version}`),
      ["b:v1", "a:v2"],
    );
    let list = [];
    for (let index = 0; index < 260; index += 1) {
      list = mergeArtifactRefs(list, { id: `id-${index}`, updatedAt: index + 1 });
    }
    assert.equal(list.length, 200);
    // 最新更新的排最前
    assert.equal(list[0].id, "id-259");
  });

  it("计量按最新版本字节求和；provenance 能说出会话与调用", () => {
    const summary = summarizeArtifactRefs([
      { id: "a", bytes: 100, updatedAt: 5 },
      { id: "b", bytes: 50, updatedAt: 9 },
    ]);
    assert.deepEqual(summary, { count: 2, bytes: 150, latestAt: 9 });
    assert.deepEqual(provenanceOf({ source: { sessionId: "s", toolCallId: "c", via: "tool" } }), {
      sessionId: "s",
      toolCallId: "c",
      via: "tool",
    });
  });

  it("artifacts 行投影成引用（latest → version，缺字段不编造）", () => {
    const ref = refFromArtifactRow({
      id: "art-2",
      title: "图表",
      kind: "image",
      latest: 4,
      bytes: 900,
      totalBytes: 4000,
      updatedAt: 1234,
      sessionId: "s-2",
      source: { toolCallId: "c-2" },
    });
    assert.equal(ref.version, 4);
    assert.equal(ref.totalBytes, 4000);
    assert.equal(ref.sessionId, "s-2");
    assert.equal(ref.source.toolCallId, "c-2");
  });

  it("artifacts 封面地址透传到引用（卡片要用真实缩略图，不能只画灰线）", () => {
    const ref = refFromArtifactRow({
      id: "art-cover",
      title: "封面",
      kind: "html",
      latest: 1,
      coverUrl: "/artifacts/art-cover/cover.svg",
    });
    assert.equal(ref.coverUrl, "/artifacts/art-cover/cover.svg");
  });

  it("没有封面地址时留空串（不编造 URL）", () => {
    const ref = refFromArtifactRow({ id: "art-nocover", title: "无封面", kind: "html" });
    assert.equal(ref.coverUrl, "");
  });
});

describe("F33 artifacts 降级判定（明示缺依赖，不显示「没有产物」）", () => {
  it("未安装 / 契约不符 / 正常 三种结论都有可读文案", () => {
    const missing = artifactsDegradation({ installed: false });
    assert.equal(missing.degraded, true);
    assert.equal(missing.reason, "artifacts-not-installed");
    assert.match(missing.note, /dsh-artifacts 0\.2/u);
    const mismatch = artifactsDegradation({ installed: true, contract: "artifacts/1" });
    assert.equal(mismatch.degraded, true);
    assert.equal(mismatch.reason, "artifacts-contract-mismatch");
    assert.match(mismatch.note, /artifacts\/1/u);
    for (const contract of ["artifacts/2", "artifacts/3"]) {
      const ok = artifactsDegradation({ installed: true, contract });
      assert.deepEqual(ok, { degraded: false, reason: "", note: "" });
    }
    assert.equal(artifactsDegradation({ installed: true, contract: "artifacts/4" }).degraded, true);
  });
});

describe("F33 自存映射：写→落盘→冷启动回读", () => {
  it("recordArtifact 按 id 合并、冷启动后还在；非法引用返回 null 且不写盘；未知项目抛错", () => {
    const store = new ProjectStore({ root });
    store.load();
    const project = store.createProject("library");
    const first = store.recordArtifact(project.id, {
      id: "art-1",
      title: "报告",
      kind: "markdown",
      version: 1,
      bytes: 100,
      sessionId: "session-1",
      source: { sessionId: "session-1", toolCallId: "call-1" },
    });
    assert.equal(first?.refs.length, 1);
    assert.equal(store.recordArtifact(project.id, { id: "../nope" }), null);
    assert.equal(store.listArtifactRefs(project.id).length, 1);
    // 同 id 新版本覆盖
    store.recordArtifact(project.id, { id: "art-1", version: 2, bytes: 200, updatedAt: 20 });
    const live = store.listArtifactRefs(project.id);
    assert.equal(live.length, 1);
    assert.equal(live[0].version, 2);
    assert.equal(live[0].bytes, 200);
    store.save();
    const reloaded = new ProjectStore({ root });
    reloaded.load();
    const back = reloaded.listArtifactRefs(project.id);
    assert.equal(back.length, 1);
    assert.equal(back[0].id, "art-1");
    assert.equal(back[0].version, 2);
    assert.throws(() => store.recordArtifact("nope", { id: "art-1" }), /unknown project/u);
  });

  it("产出时间 at 落盘且冷启动可读（产物卡「时间未知」的根因）", () => {
    const store = new ProjectStore({ root });
    store.load();
    const project = store.createProject("at 落盘");
    const at = "2026-11-24T12:34:56.000Z";
    store.recordArtifact(project.id, {
      id: "art-at",
      title: "带时间的产物",
      kind: "html",
      version: 1,
      bytes: 10,
      at,
      source: { sessionId: "session-at", toolCallId: "call-at" },
    });
    store.save();
    const reloaded = new ProjectStore({ root });
    reloaded.load();
    const back = reloaded.listArtifactRefs(project.id);
    assert.equal(back.length, 1);
    assert.equal(back[0].at, at);
  });
});

describe("项目与工件库的读接口", () => {
  function setup() {
    const store = new ProjectStore({ root });
    store.load();
    const project = store.createProject("联动");
    store.recordArtifact(project.id, { id: "one", title: "旧引用", version: 1, bytes: 1 });
    store.recordArtifact(project.id, { id: "two", title: "本地引用", version: 1, bytes: 17 });
    return {
      id: project.id,
      read: (/** @type {any} */ service) =>
        createLibraryView({
          getStore: () => store,
          hostService: (name) => (name === "artifacts" ? service : undefined),
        }).libraryView(project.id),
    };
  }

  it("按 projectId 读取，服务与本地引用去重，部分列表如实标记", async () => {
    const { id, read } = setup();
    for (const contract of ["artifacts/3", "artifacts/2"]) {
      const { artifacts } = await read({
        version: () => ({ ok: true, contract }),
        list(/** @type {any} */ request) {
          assert.deepEqual(request, { projectId: id });
          return {
            ok: true,
            contract,
            artifacts: [
              {
                id: "one",
                title: "新内容",
                latest: 3,
                kind: "markdown",
                bytes: 19,
                coverUrl: "/artifacts/one/cover.svg",
              },
            ],
            hasMore: contract === "artifacts/3",
          };
        },
      });
      assert.equal(artifacts.available, true);
      assert.equal(artifacts.hasMore, contract === "artifacts/3");
      assert.equal(artifacts.rows[0].version, 3);
      assert.equal(artifacts.rows[0].title, "新内容");
      assert.deepEqual(artifacts.summary, { count: 2, bytes: 36 });
    }
  });

  it("未知契约不调用列表，失败或漂移的响应不能表现为可用的空库", async () => {
    const { read } = setup();
    let called = false;
    const mismatch = await read({
      version: () => ({ contract: "artifacts/4" }),
      list() {
        called = true;
      },
    });
    assert.equal(called, false);
    assert.equal(mismatch.artifacts.reason, "artifacts-contract-mismatch");
    for (const page of [
      { ok: false, artifacts: [] },
      { ok: true },
      { contract: "artifacts/4", artifacts: [] },
    ]) {
      const { artifacts } = await read({
        version: () => ({ contract: "artifacts/3" }),
        list: () => page,
      });
      assert.equal(artifacts.available, false);
      assert.notEqual(artifacts.reason, "");
      assert.equal(artifacts.stored.length, 2);
    }
  });
});

describe("F33 DSH 0.4.0 workspaceFiles 授权坐标", () => {
  it("先按会话解析 scope，再用绝对 location.path 调用 list", async () => {
    const project = {
      id: "p1",
      dirs: ["/project"],
      coordinatorSessionId: "",
    };
    const store = {
      getProject: () => project,
      listArtifactRefs: () => [],
      listThreads: () => [{ sessionId: "s1", dir: "/project" }],
    };
    /** @type {string[]} */
    const scoped = [];
    /** @type {{ scope: any, location: any, aborted: boolean }[]} */
    const listed = [];
    const { files } = await createLibraryView({
      getStore: () => store,
      hostService: (name) =>
        name === "workspaceFiles"
          ? {
              async scopeOf(/** @type {string} */ sessionId) {
                scoped.push(sessionId);
                return {
                  sessionId,
                  roots: [{ host: { kind: "local" }, rootDir: "/project" }],
                };
              },
              async list(
                /** @type {any} */ scope,
                /** @type {any} */ location,
                /** @type {AbortSignal} */ signal,
              ) {
                listed.push({ scope, location, aborted: signal.aborted === false });
                return {
                  path: "",
                  entries: [{ name: "seed.txt", type: "file", size: 4 }],
                  truncated: false,
                };
              },
            }
          : undefined,
    }).libraryView("p1");

    assert.equal(files.available, true);
    assert.deepEqual(scoped, ["s1"]);
    assert.equal(listed.length, 1);
    assert.equal(listed[0].scope.sessionId, "s1");
    assert.deepEqual(listed[0].location, { path: "/project" });
    assert.equal(listed[0].aborted, true);
    assert.deepEqual(files.dirs[0].entries, [
      { name: "seed.txt", path: "seed.txt", type: "file", size: 4, updatedAt: null },
    ]);
  });

  it("宿主缺少 scopeOf 时明确降级为 host-unavailable", async () => {
    const project = { id: "p1", dirs: ["/project"], coordinatorSessionId: "" };
    const store = {
      getProject: () => project,
      listArtifactRefs: () => [],
      listThreads: () => [{ sessionId: "s1", dir: "/project" }],
    };
    const { files } = await createLibraryView({
      getStore: () => store,
      hostService: (name) =>
        name === "workspaceFiles" ? { list: async () => ({ entries: [] }) } : undefined,
    }).libraryView("p1");
    assert.equal(files.available, false);
    assert.equal(files.reason, "host-unavailable");
  });

  it("searchLibraryFiles 在 worktree 线程授权失败后换候选会话，并跳过多目录里不可达的目录", async () => {
    const project = {
      id: "p1",
      dirs: ["/project", "/other"],
      coordinatorSessionId: "",
    };
    const threads = [
      { sessionId: "worktree", dir: "/project" },
      { sessionId: "plain", dir: null },
    ];
    const store = {
      getProject: () => project,
      listArtifactRefs: () => [],
      listThreads: () => threads,
    };
    /** @type {{ sessionId: string, path: string }[]} */
    const searched = [];
    const result = await createLibraryView({
      getStore: () => store,
      hostService: (name) =>
        name === "workspaceFiles"
          ? {
              async scopeOf(/** @type {string} */ sessionId) {
                return {
                  sessionId,
                  roots: [
                    {
                      host: { kind: "local" },
                      rootDir: sessionId === "worktree" ? "/project/.worktrees/t1" : "/project",
                    },
                  ],
                };
              },
              async search(
                /** @type {any} */ scope,
                /** @type {any} */ location,
                /** @type {any} */ request,
              ) {
                searched.push({ sessionId: scope.sessionId, path: location.path });
                if (scope.roots[0].rootDir !== location.path) {
                  throw new Error(`"${location.path}" is outside the workspace`);
                }
                assert.equal(request.query, "seed");
                return { matches: [{ path: "seed.txt", type: "file" }], truncated: false };
              },
            }
          : undefined,
    }).searchLibraryFiles("p1", "seed");

    assert.equal(result.available, true);
    assert.equal(result.nameOnly, true);
    assert.equal(result.dirsSearched, 1);
    assert.equal(result.dirsTotal, 2);
    assert.equal(result.partial, true);
    assert.deepEqual(
      result.skippedDirs.map((/** @type {any} */ item) => ({
        dir: item.dir,
        reason: item.reason,
      })),
      [{ dir: "/other", reason: "no-session" }],
    );
    assert.deepEqual(result.matches, [{ path: "seed.txt", type: "file", dir: "/project" }]);
    assert.deepEqual(searched.slice(0, 2), [
      { sessionId: "worktree", path: "/project" },
      { sessionId: "plain", path: "/project" },
    ]);
    assert.ok(
      searched.some((call) => call.path === "/other"),
      "不可达的第二个目录仍会尝试并被明确跳过",
    );
  });

  it("多个隔离 worktree 线程时先试协调者（不能两个候选都落在 worktree 授权根上）", async () => {
    const project = { id: "p1", dirs: ["/project"], coordinatorSessionId: "coord" };
    const threads = [
      { sessionId: "wt1", dir: "/project", worktree: "/project/.worktrees/t1" },
      { sessionId: "wt2", dir: "/project", worktree: "/project/.worktrees/t2" },
      // worktree 被回收后记录里的 worktree 变回 null，但会话 cwd 仍是旧 worktree
      { sessionId: "reclaimed", dir: "/project", worktree: null },
    ];
    /** @type {string[]} */
    const scoped = [];
    const { files } = await createLibraryView({
      getStore: () => ({
        getProject: () => project,
        listArtifactRefs: () => [],
        listThreads: () => threads,
      }),
      hostService: (name) =>
        name === "workspaceFiles"
          ? {
              async scopeOf(/** @type {string} */ sessionId) {
                scoped.push(sessionId);
                return {
                  sessionId,
                  roots: [
                    {
                      host: { kind: "local" },
                      rootDir:
                        sessionId === "coord" ? "/project" : `/project/.worktrees/${sessionId}`,
                    },
                  ],
                };
              },
              async list(/** @type {any} */ scope, /** @type {any} */ location) {
                if (scope.roots[0].rootDir !== location.path)
                  throw new Error("outside the workspace");
                return { entries: [{ name: "seed.txt", type: "file", size: 4 }], truncated: false };
              },
            }
          : undefined,
    }).libraryView("p1");
    assert.equal(files.available, true);
    assert.deepEqual(scoped, ["coord"]);
    assert.equal(files.dirs[0].entries[0].name, "seed.txt");
  });

  it("首个候选失败、第二个候选成功列出空目录时，返回成功而不是首个候选的错误", async () => {
    const project = { id: "p1", dirs: ["/project"], coordinatorSessionId: "coord" };
    const threads = [{ sessionId: "plain", dir: "/project" }];
    const { files } = await createLibraryView({
      getStore: () => ({
        getProject: () => project,
        listArtifactRefs: () => [],
        listThreads: () => threads,
      }),
      hostService: (name) =>
        name === "workspaceFiles"
          ? {
              async scopeOf(/** @type {string} */ sessionId) {
                return {
                  sessionId,
                  roots: [{ host: { kind: "local" }, rootDir: "/project" }],
                };
              },
              async list(/** @type {any} */ scope) {
                if (scope.sessionId === "coord") throw new Error("stale session scope");
                return { entries: [], truncated: false };
              },
            }
          : undefined,
    }).libraryView("p1");
    assert.equal(files.available, true);
    assert.equal(files.dirs[0].ok, true);
    assert.deepEqual(files.dirs[0].entries, []);
  });

  it("只有隔离 worktree 线程且没有协调者时，文件面与搜索都明确报 no-session", async () => {
    const project = { id: "p1", dirs: ["/project"], coordinatorSessionId: "" };
    const threads = [{ sessionId: "wt1", dir: "/project", worktree: "/project/.worktrees/t1" }];
    const library = createLibraryView({
      getStore: () => ({
        getProject: () => project,
        listArtifactRefs: () => [],
        listThreads: () => threads,
      }),
      hostService: (name) =>
        name === "workspaceFiles"
          ? {
              async scopeOf(/** @type {string} */ sessionId) {
                return {
                  sessionId,
                  roots: [{ host: { kind: "local" }, rootDir: "/project/.worktrees/t1" }],
                };
              },
              async list() {
                throw new Error("/project is outside the workspace");
              },
              async search() {
                throw new Error("/project is outside the workspace");
              },
            }
          : undefined,
    });
    const { files } = await library.libraryView("p1");
    assert.equal(files.available, false);
    assert.equal(files.reason, "no-session");
    assert.equal(files.dirs[0].reason, "no-session");
    const search = await library.searchLibraryFiles("p1", "seed");
    assert.equal(search.available, false);
    assert.equal(search.reason, "no-session");
    assert.deepEqual(
      (search.skippedDirs ?? []).map((/** @type {any} */ item) => item.reason),
      ["no-session"],
    );
  });

  it("前面的目录用尽多个候选时仍给后面的目录保留一次尝试", async () => {
    const project = { id: "p1", dirs: ["/a", "/b", "/c"], coordinatorSessionId: "" };
    const threads = [
      { sessionId: "wt1", dir: "/c", worktree: "/c/.wt1" },
      { sessionId: "wt2", dir: "/c", worktree: "/c/.wt2" },
      { sessionId: "wt3", dir: "/c", worktree: "/c/.wt3" },
      { sessionId: "plain-c", dir: "/c" },
    ];
    /** @type {{ sessionId: string, path: string }[]} */
    const calls = [];
    const { files } = await createLibraryView({
      getStore: () => ({
        getProject: () => project,
        listArtifactRefs: () => [],
        listThreads: () => threads,
      }),
      hostService: (name) =>
        name === "workspaceFiles"
          ? {
              async scopeOf(/** @type {string} */ sessionId) {
                return {
                  sessionId,
                  roots: [
                    {
                      host: { kind: "local" },
                      rootDir: sessionId === "plain-c" ? "/c" : `/c/.wt${sessionId.slice(2)}`,
                    },
                  ],
                };
              },
              async list(/** @type {any} */ scope, /** @type {any} */ location) {
                calls.push({ sessionId: scope.sessionId, path: location.path });
                if (scope.roots[0].rootDir !== location.path) {
                  throw new Error(`${location.path} is outside the workspace`);
                }
                return { entries: [{ name: "hit.txt", type: "file" }], truncated: false };
              },
            }
          : undefined,
    }).libraryView("p1");
    assert.equal(files.available, true);
    assert.equal(files.partial, false);
    assert.deepEqual(
      files.dirs.map((/** @type {any} */ dir) => dir.dir),
      ["/a", "/b", "/c"],
    );
    assert.equal(files.dirs[2].ok, true);
    assert.equal(files.dirs[2].entries[0].name, "hit.txt");
    assert.equal(calls.filter((call) => call.path === "/c").length, 1);
  });

  it("多个已回收 worktree（worktree=null）排在前面时，仍会继续尝试后面的项目目录会话", async () => {
    const project = { id: "p1", dirs: ["/repo"], coordinatorSessionId: "" };
    const threads = [
      ...[1, 2, 3, 4].map((n) => ({ sessionId: `merged${n}`, dir: "/repo", worktree: null })),
      { sessionId: "plain", dir: "/repo", worktree: null },
    ];
    /** @type {string[]} */
    const scoped = [];
    const library = createLibraryView({
      getStore: () => ({
        getProject: () => project,
        listArtifactRefs: () => [],
        listThreads: () => threads,
      }),
      hostService: (name) =>
        name === "workspaceFiles"
          ? {
              async scopeOf(/** @type {string} */ sessionId) {
                scoped.push(sessionId);
                return {
                  sessionId,
                  roots: [
                    {
                      host: { kind: "local" },
                      rootDir: sessionId === "plain" ? "/repo" : `/repo/.wt-${sessionId}`,
                    },
                  ],
                };
              },
              async list(/** @type {any} */ scope, /** @type {any} */ location) {
                if (scope.roots[0].rootDir !== location.path)
                  throw new Error("outside the workspace");
                return { entries: [{ name: "seed.txt", type: "file" }], truncated: false };
              },
              async search(/** @type {any} */ scope, /** @type {any} */ location) {
                if (scope.roots[0].rootDir !== location.path)
                  throw new Error("outside the workspace");
                return { matches: [{ path: "seed.txt", type: "file" }], truncated: false };
              },
            }
          : undefined,
    });
    const { files } = await library.libraryView("p1");
    assert.equal(files.available, true);
    assert.equal(files.dirs[0].ok, true);
    assert.deepEqual(scoped, ["merged1", "merged2", "merged3", "merged4", "plain"]);
    const search = await library.searchLibraryFiles("p1", "seed");
    assert.equal(search.available, true);
    assert.equal(search.matches.length, 1);
  });

  it("多目录项目复用 cwd 落在第二目录的现有会话，仍逐会话走 scopeOf 与宿主校验", async () => {
    const project = {
      id: "p1",
      dirs: ["/project", "/other"],
      coordinatorSessionId: "coord",
    };
    const threads = [{ sessionId: "wt1", dir: "/project", worktree: "/project/.worktrees/t1" }];
    /** @type {string[]} */
    const scoped = [];
    /** @type {{ sessionId: string, path: string }[]} */
    const listed = [];
    /** @type {{ sessionId: string, path: string }[]} */
    const searched = [];
    let listCalls = 0;
    const hostService = (/** @type {string} */ name) => {
      if (name === "sessionController") {
        return {
          /** @param {any} request @param {AbortSignal} signal */
          async list(request, signal) {
            listCalls += 1;
            assert.deepEqual(request, {});
            assert.equal(signal.aborted, false);
            return {
              items: [
                { sessionId: "coord", cwd: "/project" },
                {
                  sessionId: "other-projected",
                  cwd: "/stale-header",
                  projections: { values: { workingDirectory: "/other" } },
                },
                {
                  sessionId: "other-live",
                  cwd: "/other",
                  projections: { values: { workingDirectory: "/other" } },
                },
                { sessionId: "outside", cwd: "/outside" },
                { sessionId: "evil-prefix", cwd: "/project-evil" },
              ],
            };
          },
        };
      }
      if (name === "workspaceFiles") {
        return {
          /** @param {string} sessionId */
          async scopeOf(sessionId) {
            scoped.push(sessionId);
            const rootDir =
              sessionId === "coord"
                ? "/project"
                : sessionId === "other-projected"
                  ? "/elsewhere"
                  : "/other";
            if (sessionId === "wt1") {
              return {
                sessionId,
                roots: [{ host: { kind: "local" }, rootDir: "/project/.worktrees/t1" }],
              };
            }
            return {
              sessionId,
              roots: [{ host: { kind: "local" }, rootDir: rootDir }],
            };
          },
          /** @param {any} scope @param {any} location */
          async list(scope, location) {
            listed.push({ sessionId: scope.sessionId, path: location.path });
            if (scope.roots[0].rootDir !== location.path) {
              throw new Error(`"${location.path}" is outside the workspace`);
            }
            return {
              entries: [{ name: `${scope.sessionId}.txt`, type: "file", size: 1 }],
              truncated: false,
            };
          },
          /** @param {any} scope @param {any} location @param {any} request */
          async search(scope, location, request) {
            searched.push({ sessionId: scope.sessionId, path: location.path });
            if (scope.roots[0].rootDir !== location.path) {
              throw new Error(`"${location.path}" is outside the workspace`);
            }
            assert.equal(request.query, "seed");
            return { matches: [{ path: "seed.txt", type: "file" }], truncated: false };
          },
        };
      }
      return undefined;
    };
    const store = {
      getProject: () => project,
      listArtifactRefs: () => [],
      listThreads: () => threads,
    };
    const library = createLibraryView({ getStore: () => store, hostService });
    const { files } = await library.libraryView("p1");
    assert.equal(listCalls, 1, "一次 Library 调用最多查一次宿主会话列表");
    assert.equal(files.available, true);
    assert.equal(files.partial, false);
    assert.deepEqual(
      files.dirs.map((/** @type {any} */ dir) => ({ dir: dir.dir, ok: dir.ok })),
      [
        { dir: "/project", ok: true },
        { dir: "/other", ok: true },
      ],
    );
    assert.equal(files.dirs[1].entries[0].name, "other-live.txt");
    // 只把 cwd 落在项目目录内的会话当候选；目录前缀相近或无关的会话不会拿到 scope。
    assert.ok(scoped.includes("other-live"));
    assert.ok(scoped.includes("other-projected"));
    assert.ok(!scoped.includes("outside"));
    assert.ok(!scoped.includes("evil-prefix"));
    assert.deepEqual(
      listed.map((call) => call.sessionId),
      ["coord", "other-projected", "other-live"],
    );

    const search = await library.searchLibraryFiles("p1", "seed");
    assert.equal(listCalls, 2, "搜索是独立调用，最多再查一次会话列表");
    assert.equal(search.available, true);
    assert.equal(search.partial, false);
    assert.equal(search.dirsSearched, 2);
    assert.deepEqual(
      search.skippedDirs.map((/** @type {any} */ item) => item.dir),
      [],
    );
    assert.ok(searched.some((call) => call.sessionId === "other-live" && call.path === "/other"));
  });

  it("目录关系按路径边界判断：/project-evil、祖先目录与内外方向都正确分层", async () => {
    const project = { id: "p1", dirs: ["/project/sub"], coordinatorSessionId: "" };
    /** @type {any[]} */
    const threads = [];
    /** @type {string[]} */
    const scoped = [];
    let listCalls = 0;
    const { files } = await createLibraryView({
      getStore: () => ({
        getProject: () => project,
        listArtifactRefs: () => [],
        listThreads: () => threads,
      }),
      hostService: (/** @type {string} */ name) => {
        if (name === "sessionController") {
          return {
            async list() {
              listCalls += 1;
              return {
                items: [
                  { sessionId: "evil", cwd: "/project/sub-evil" },
                  { sessionId: "parent", cwd: "/project" },
                  { sessionId: "inside", cwd: "/project/sub/deep" },
                  { sessionId: "exact", cwd: "/project/sub" },
                ],
              };
            },
          };
        }
        if (name === "workspaceFiles") {
          return {
            /** @param {string} sessionId */
            async scopeOf(sessionId) {
              scoped.push(sessionId);
              if (sessionId === "parent") {
                return {
                  sessionId,
                  roots: [{ host: { kind: "local" }, rootDir: "/project" }],
                };
              }
              return {
                sessionId,
                roots: [{ host: { kind: "local" }, rootDir: "/project/sub" }],
              };
            },
            /** @param {any} scope */
            async list(scope) {
              // 让前两个候选都失败，观察候选顺序确实按 exact → ancestor → inside 继续回退。
              if (scope.sessionId !== "inside") throw new Error("scope rejected");
              return { entries: [], truncated: false };
            },
          };
        }
        return undefined;
      },
    }).libraryView("p1");
    assert.equal(listCalls, 1);
    assert.equal(files.available, true);
    assert.equal(files.dirs[0].ok, true);
    assert.ok(!scoped.includes("evil"), "/project/sub-evil 不能匹配 /project/sub");
    // 精确匹配 → 祖先（授权根覆盖目标）→ 目标目录内；失败后继续换候选。
    assert.deepEqual(scoped, ["exact", "parent", "inside"]);
  });

  it("权限负向：会话摘要声称 cwd 在项目目录但 scope 解析到别处时仍由宿主拒绝，最终如实 no-session", async () => {
    const project = { id: "p1", dirs: ["/project"], coordinatorSessionId: "" };
    /** @type {string[]} */
    const scoped = [];
    const { files } = await createLibraryView({
      getStore: () => ({
        getProject: () => project,
        listArtifactRefs: () => [],
        listThreads: () => [
          { sessionId: "wt1", dir: "/project", worktree: "/project/.worktrees/t1" },
        ],
      }),
      hostService: (/** @type {string} */ name) => {
        if (name === "sessionController") {
          return {
            async list() {
              return {
                items: [
                  { sessionId: "liar", cwd: "/project" },
                  { sessionId: "outside", cwd: "/outside" },
                ],
              };
            },
          };
        }
        if (name === "workspaceFiles") {
          return {
            /** @param {string} sessionId */
            async scopeOf(sessionId) {
              scoped.push(sessionId);
              return {
                sessionId,
                roots: [
                  {
                    host: { kind: "local" },
                    rootDir: sessionId === "liar" ? "/elsewhere" : "/project/.worktrees/t1",
                  },
                ],
              };
            },
            async list() {
              throw new Error('"/project" is outside the workspace');
            },
            async search() {
              throw new Error('"/project" is outside the workspace');
            },
          };
        }
        return undefined;
      },
    }).libraryView("p1");
    assert.ok(scoped.includes("liar"), "摘要只负责把会话列为候选");
    assert.ok(!scoped.includes("outside"), "无关会话不能被列为候选");
    assert.equal(files.available, false);
    assert.equal(files.reason, "no-session");
    assert.equal(files.dirs[0].ok, false);
    assert.equal(files.dirs[0].reason, "no-session");
  });

  it("已有直接覆盖目录的线程/协调者时不查询宿主会话列表", async () => {
    const project = { id: "p1", dirs: ["/project"], coordinatorSessionId: "" };
    let listCalls = 0;
    const { files } = await createLibraryView({
      getStore: () => ({
        getProject: () => project,
        listArtifactRefs: () => [],
        listThreads: () => [{ sessionId: "plain", dir: "/project", worktree: null }],
      }),
      hostService: (/** @type {string} */ name) => {
        if (name === "sessionController") {
          return {
            async list() {
              listCalls += 1;
              return { items: [] };
            },
          };
        }
        if (name === "workspaceFiles") {
          return {
            async scopeOf(/** @type {string} */ sessionId) {
              return {
                sessionId,
                roots: [{ host: { kind: "local" }, rootDir: "/project" }],
              };
            },
            async list() {
              return { entries: [], truncated: false };
            },
          };
        }
        return undefined;
      },
    }).libraryView("p1");
    assert.equal(files.available, true);
    assert.equal(listCalls, 0);
  });

  it("会话列表失败/超时只退回旧候选，不把 no-session 改写成异常", async () => {
    const project = { id: "p1", dirs: ["/project"], coordinatorSessionId: "" };
    const { files } = await createLibraryView({
      getStore: () => ({
        getProject: () => project,
        listArtifactRefs: () => [],
        listThreads: () => [
          { sessionId: "wt1", dir: "/project", worktree: "/project/.worktrees/t1" },
        ],
      }),
      hostService: (/** @type {string} */ name) => {
        if (name === "sessionController") {
          return {
            async list() {
              throw new Error("session list timed out");
            },
          };
        }
        if (name === "workspaceFiles") {
          return {
            /** @param {string} sessionId */
            async scopeOf(sessionId) {
              return {
                sessionId,
                roots: [{ host: { kind: "local" }, rootDir: "/project/.worktrees/t1" }],
              };
            },
            async list() {
              throw new Error('"/project" is outside the workspace');
            },
          };
        }
        return undefined;
      },
    }).libraryView("p1");
    assert.equal(files.available, false);
    assert.equal(files.reason, "no-session");
  });

  it("已回收 worktree（worktree=null）线程不会阻止发现 cwd 真正落在项目目录的现有会话", async () => {
    const project = { id: "p1", dirs: ["/project"], coordinatorSessionId: "" };
    let listCalls = 0;
    /** @type {string[]} */
    const scoped = [];
    const { files } = await createLibraryView({
      getStore: () => ({
        getProject: () => project,
        listArtifactRefs: () => [],
        listThreads: () => [{ sessionId: "merged", dir: "/project", worktree: null }],
      }),
      hostService: (/** @type {string} */ name) => {
        if (name === "sessionController") {
          return {
            async list() {
              listCalls += 1;
              return { items: [{ sessionId: "real-project-session", cwd: "/project" }] };
            },
          };
        }
        if (name === "workspaceFiles") {
          return {
            /** @param {string} sessionId */
            async scopeOf(sessionId) {
              scoped.push(sessionId);
              return {
                sessionId,
                roots: [
                  {
                    host: { kind: "local" },
                    rootDir: sessionId === "merged" ? "/project/.worktrees/old" : "/project",
                  },
                ],
              };
            },
            /** @param {any} scope @param {any} location */
            async list(scope, location) {
              if (scope.roots[0].rootDir !== location.path) {
                throw new Error(`"${location.path}" is outside the workspace`);
              }
              return { entries: [{ name: "found.txt", type: "file" }], truncated: false };
            },
          };
        }
        return undefined;
      },
    }).libraryView("p1");
    assert.equal(listCalls, 1);
    assert.equal(files.available, true);
    assert.equal(files.dirs[0].entries[0].name, "found.txt");
    assert.deepEqual(scoped, ["merged", "real-project-session"]);
  });

  it("会话列表明确签名错误时才回退 list(signal)，成功返回现有会话候选", async () => {
    const project = { id: "p1", dirs: ["/project"], coordinatorSessionId: "" };
    let listCalls = 0;
    const { files } = await createLibraryView({
      getStore: () => ({
        getProject: () => project,
        listArtifactRefs: () => [],
        listThreads: () => [],
      }),
      hostService: (/** @type {string} */ name) => {
        if (name === "sessionController") {
          return {
            /** @param {any} request @param {any} signal */
            async list(request, signal) {
              listCalls += 1;
              if (listCalls === 1) {
                assert.deepEqual(request, {});
                assert.ok(signal instanceof AbortSignal);
                throw new TypeError("list expects an AbortSignal");
              }
              assert.ok(request instanceof AbortSignal);
              assert.equal(signal, undefined);
              return { items: [{ sessionId: "legacy", cwd: "/project" }] };
            },
          };
        }
        if (name === "workspaceFiles") {
          return {
            /** @param {string} sessionId */
            async scopeOf(sessionId) {
              return {
                sessionId,
                roots: [{ host: { kind: "local" }, rootDir: "/project" }],
              };
            },
            async list() {
              return { entries: [{ name: "legacy.txt", type: "file" }], truncated: false };
            },
          };
        }
        return undefined;
      },
    }).libraryView("p1");
    assert.equal(listCalls, 2);
    assert.equal(files.available, true);
    assert.equal(files.dirs[0].entries[0].name, "legacy.txt");
  });

  it("会话列表不响应时 discovery 在 2 秒级硬截止且不重试第二签名", async () => {
    const project = { id: "p1", dirs: ["/project"], coordinatorSessionId: "" };
    let listCalls = 0;
    const started = Date.now();
    const { files } = await createLibraryView({
      getStore: () => ({
        getProject: () => project,
        listArtifactRefs: () => [],
        listThreads: () => [],
      }),
      hostService: (/** @type {string} */ name) => {
        if (name === "sessionController") {
          return {
            /** @param {any} request @param {any} signal */
            list(request, signal) {
              listCalls += 1;
              assert.deepEqual(request, {});
              assert.ok(signal instanceof AbortSignal);
              return new Promise(() => {});
            },
          };
        }
        if (name === "workspaceFiles") {
          return {
            /** @param {string} sessionId */
            async scopeOf(sessionId) {
              return {
                sessionId,
                roots: [{ host: { kind: "local" }, rootDir: "/project" }],
              };
            },
            async list() {
              return { entries: [], truncated: false };
            },
          };
        }
        return undefined;
      },
    }).libraryView("p1");
    const elapsed = Date.now() - started;
    assert.equal(listCalls, 1, "超时后不能再尝试第二签名");
    assert.equal(files.available, false);
    assert.equal(files.reason, "no-session");
    assert.ok(elapsed >= 1500, `不应提前放弃（${elapsed}ms）`);
    assert.ok(elapsed < 3500, `2 秒硬截止不应拖到 ${elapsed}ms`);
  });

  it("大量 cwd 在目标目录内的会话不会抢在 ancestor 会话前耗尽预算", async () => {
    const project = { id: "p1", dirs: ["/code/app"], coordinatorSessionId: "" };
    /** @type {{ sessionId: string, cwd: string }[]} */
    const items = [];
    for (let index = 0; index < 30; index += 1) {
      items.push({ sessionId: `inside-${index}`, cwd: `/code/app/sub-${index}` });
    }
    items.push({ sessionId: "ancestor", cwd: "/code" });
    /** @type {string[]} */
    const scoped = [];
    const { files } = await createLibraryView({
      getStore: () => ({
        getProject: () => project,
        listArtifactRefs: () => [],
        listThreads: () => [],
      }),
      hostService: (/** @type {string} */ name) => {
        if (name === "sessionController") {
          return {
            async list() {
              return { items };
            },
          };
        }
        if (name === "workspaceFiles") {
          return {
            /** @param {string} sessionId */
            async scopeOf(sessionId) {
              scoped.push(sessionId);
              return {
                sessionId,
                roots: [
                  {
                    host: { kind: "local" },
                    rootDir: sessionId === "ancestor" ? "/code" : "/code/app",
                  },
                ],
              };
            },
            /** @param {any} scope @param {any} location */
            async list(scope, location) {
              if (scope.sessionId !== "ancestor") {
                throw new Error(`"${location.path}" is outside the workspace`);
              }
              return { entries: [{ name: "ok.txt", type: "file" }], truncated: false };
            },
          };
        }
        return undefined;
      },
    }).libraryView("p1");
    assert.deepEqual(scoped, ["ancestor"], "ancestor 应在 inside 之前尝试并用 1 次预算成功");
    assert.equal(files.available, true);
    assert.equal(files.dirs[0].entries[0].name, "ok.txt");
  });

  it("多个 worktree 线程不会在 hostSessions 查询前耗尽第二目录预算", async () => {
    const project = { id: "p1", dirs: ["/project", "/other"], coordinatorSessionId: "coord" };
    const threads = Array.from({ length: 20 }, (_, index) => ({
      sessionId: `wt-${index}`,
      dir: "/project",
      worktree: `/project/.worktrees/t-${index}`,
    }));
    let listCalls = 0;
    /** @type {string[]} */
    const scoped = [];
    const { files } = await createLibraryView({
      getStore: () => ({
        getProject: () => project,
        listArtifactRefs: () => [],
        listThreads: () => threads,
      }),
      hostService: (/** @type {string} */ name) => {
        if (name === "sessionController") {
          return {
            async list() {
              listCalls += 1;
              return { items: [{ sessionId: "other-host", cwd: "/other" }] };
            },
          };
        }
        if (name === "workspaceFiles") {
          return {
            /** @param {string} sessionId */
            async scopeOf(sessionId) {
              scoped.push(sessionId);
              return {
                sessionId,
                roots: [
                  {
                    host: { kind: "local" },
                    rootDir:
                      sessionId === "coord"
                        ? "/project"
                        : sessionId === "other-host"
                          ? "/other"
                          : "/project/.worktrees/x",
                  },
                ],
              };
            },
            /** @param {any} scope @param {any} location */
            async list(scope, location) {
              if (scope.roots[0].rootDir !== location.path) {
                throw new Error(`"${location.path}" is outside the workspace`);
              }
              return { entries: [], truncated: false };
            },
          };
        }
        return undefined;
      },
    }).libraryView("p1");
    assert.equal(listCalls, 1);
    assert.equal(files.available, true);
    assert.equal(files.partial, false);
    assert.deepEqual(
      files.dirs.map((/** @type {any} */ dir) => dir.ok),
      [true, true],
    );
    assert.ok(scoped.includes("other-host"));
    assert.ok(
      !scoped.some((sessionId) => sessionId.startsWith("wt-")),
      "host 候选应在 20 个 worktree 线程前尝试",
    );
  });

  it("search 预算耗尽时 skippedDirs 标 budget-exhausted，不误报 no-session", async () => {
    const project = {
      id: "p1",
      dirs: Array.from({ length: 10 }, (_, index) => `/dir-${index}`),
      coordinatorSessionId: "",
    };
    const threads = Array.from({ length: 30 }, (_, index) => ({
      sessionId: `wt-${index}`,
      dir: "/dir-0",
      worktree: `/wt-${index}`,
    }));
    const result = await createLibraryView({
      getStore: () => ({
        getProject: () => project,
        listArtifactRefs: () => [],
        listThreads: () => threads,
      }),
      hostService: (/** @type {string} */ name) => {
        if (name === "workspaceFiles") {
          return {
            /** @param {string} sessionId */
            async scopeOf(sessionId) {
              return {
                sessionId,
                roots: [{ host: { kind: "local" }, rootDir: `/elsewhere/${sessionId}` }],
              };
            },
            async search() {
              throw new Error('"/dir-0" is outside the workspace');
            },
          };
        }
        return undefined;
      },
    }).searchLibraryFiles("p1", "seed");
    const skippedDirs = Array.isArray(result.skippedDirs) ? result.skippedDirs : [];
    assert.equal(result.available, false);
    assert.equal(result.reason, "budget-exhausted");
    assert.ok(skippedDirs.length > 0);
    assert.ok(skippedDirs.every((/** @type {any} */ item) => item.reason === "budget-exhausted"));
    assert.ok(!skippedDirs.some((/** @type {any} */ item) => item.reason === "no-session"));
  });

  it("宿主摘要超过 500 条时暴露 hostLookupTruncated，不静默当完整", async () => {
    const project = { id: "p1", dirs: ["/project"], coordinatorSessionId: "" };
    const items = Array.from({ length: 600 }, (_, index) => ({
      sessionId: `s-${index}`,
      cwd: index === 599 ? "/project" : `/outside/${index}`,
    }));
    let listCalls = 0;
    const { files } = await createLibraryView({
      getStore: () => ({
        getProject: () => project,
        listArtifactRefs: () => [],
        listThreads: () => [],
      }),
      hostService: (/** @type {string} */ name) => {
        if (name === "sessionController") {
          return {
            async list() {
              listCalls += 1;
              return { items };
            },
          };
        }
        if (name === "workspaceFiles") {
          return {
            /** @param {string} sessionId */
            async scopeOf(sessionId) {
              return {
                sessionId,
                roots: [{ host: { kind: "local" }, rootDir: "/outside" }],
              };
            },
            async list() {
              throw new Error('"/project" is outside the workspace');
            },
          };
        }
        return undefined;
      },
    }).libraryView("p1");
    assert.equal(listCalls, 1);
    assert.equal(files.hostLookupTruncated, true);
    assert.equal(files.available, false);
    assert.equal(files.reason, "no-session");
  });

  it("9/10 目录项目只在主目录试协调者，其余目录各用精确 host 会话，不出现 budget-exhausted", async () => {
    for (const count of [9, 10]) {
      const dirs = Array.from({ length: count }, (_, index) => `/p${index}`);
      const items = dirs.map((dir, index) => ({
        sessionId: index === 0 ? "coord" : `s-${index}`,
        cwd: dir,
      }));
      let listCalls = 0;
      /** @type {string[]} */
      const listedPaths = [];
      /** @type {string[]} */
      const searchedPaths = [];
      const library = createLibraryView({
        getStore: () => ({
          getProject: () => ({ id: "p1", dirs, coordinatorSessionId: "coord" }),
          listArtifactRefs: () => [],
          listThreads: () => [],
        }),
        hostService: (/** @type {string} */ name) => {
          if (name === "sessionController") {
            return {
              async list() {
                listCalls += 1;
                return { items };
              },
            };
          }
          if (name === "workspaceFiles") {
            return {
              /** @param {string} sessionId */
              async scopeOf(sessionId) {
                const row = items.find((item) => item.sessionId === sessionId);
                return {
                  sessionId,
                  roots: [{ host: { kind: "local" }, rootDir: row?.cwd ?? "/none" }],
                };
              },
              /** @param {any} scope @param {any} location */
              async list(scope, location) {
                listedPaths.push(location.path);
                if (scope.roots[0].rootDir !== location.path) {
                  throw new Error(`"${location.path}" is outside the workspace`);
                }
                return { entries: [{ name: "ok.txt", type: "file" }], truncated: false };
              },
              /** @param {any} scope @param {any} location */
              async search(scope, location) {
                searchedPaths.push(location.path);
                if (scope.roots[0].rootDir !== location.path) {
                  throw new Error(`"${location.path}" is outside the workspace`);
                }
                return { matches: [{ path: "ok.txt", type: "file" }], truncated: false };
              },
            };
          }
          return undefined;
        },
      });
      const { files } = await library.libraryView("p1");
      assert.equal(files.available, true);
      assert.equal(files.partial, false);
      assert.equal(files.dirs.length, count);
      assert.ok(files.dirs.every((/** @type {any} */ dir) => dir.ok === true));
      assert.ok(!files.dirs.some((/** @type {any} */ dir) => dir.reason === "budget-exhausted"));
      assert.equal(listCalls, 1);
      assert.deepEqual(listedPaths.slice().sort(), dirs.slice().sort());
      const search = await library.searchLibraryFiles("p1", "seed");
      assert.equal(search.available, true);
      assert.equal(search.partial, false);
      assert.equal(search.dirsSearched, count);
      assert.deepEqual(search.skippedDirs, []);
      assert.equal(listCalls, 2);
      assert.deepEqual(searchedPaths.slice().sort(), dirs.slice().sort());
    }
  });
});
