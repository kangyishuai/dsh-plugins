// @ts-check
// 删除安全性：回收站路径、影响面表述、体积格式化；以及 store.removeProject 的语义。
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";

import { ProjectStore } from "../lib/store.js";
import {
  formatBytes,
  impactOf,
  isHashedTrashEntryName,
  isSafeTrashEntryId,
  MAX_TRASH_ENTRY_NAME,
  TRASH_DIR,
  trashDirFor,
  trashProjectIdOf,
} from "../lib/trash.js";

/** @type {string} */
let root;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "dsh-projects-trash-"));
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe("trashDirFor", () => {
  it("落在数据根的 trash 下，名字含项目 id 与时间戳", () => {
    const dir = trashDirFor({
      dataRoot: root,
      projectId: "prj_abc",
      now: Date.parse("2026-11-16T12:00:00Z"),
    });
    assert.ok(dir.startsWith(`${root}/${TRASH_DIR}/`), dir);
    assert.match(dir, /prj_abc-/u);
    assert.ok(!dir.includes(":"), "时间戳里的冒号必须清掉（路径安全）");
  });

  it("缺参数直接报错（不猜路径）", () => {
    assert.throws(() => trashDirFor({ dataRoot: "", projectId: "p" }), /requires dataRoot/u);
    assert.throws(() => trashDirFor({ dataRoot: "/x", projectId: "" }), /requires projectId/u);
    assert.throws(() => trashDirFor({ dataRoot: "/x", projectId: "../.." }), /requires projectId/u);
  });

  it("项目 id 可逆编码：常规 id 保持原文件名，空格/Emoji/Unicode/连字符/波浪号往返一致且无冲突", async () => {
    const { trashProjectIdOf } = await import("../lib/trash.js");
    const now = Date.parse("2026-11-16T12:00:00Z");
    for (const id of ["prj_abc", "my project", "😀", "我的项目", "prj_foo-bar", "a~20b"]) {
      const dir = trashDirFor({ dataRoot: root, projectId: id, now });
      const name = String(dir.split("/").at(-1));
      assert.equal(trashProjectIdOf(name), id, `往返 ${JSON.stringify(id)}`);
    }
    assert.match(
      trashDirFor({ dataRoot: root, projectId: "my project", now }),
      /trash\/my~20project-2026-11-16T12-00-00-000Z$/u,
    );
    assert.match(
      trashDirFor({ dataRoot: root, projectId: "prj_foo-bar", now }),
      /trash\/prj_foo-bar-2026-11-16T12-00-00-000Z$/u,
      "常规 [A-Za-z0-9_-] id 保持旧文件名兼容",
    );
    assert.notEqual(
      trashDirFor({ dataRoot: root, projectId: "my project", now }),
      trashDirFor({ dataRoot: root, projectId: "myproject", now }),
      "编码后的 id 不能与未编码 id 冲突",
    );
  });
});

/**
 * 0.12.8 之前的可逆编码条目名（23 汉字 → 232 字符）；只用于兼容性测试。
 * @param {string} id
 * @param {string} stamp
 * @returns {string}
 */
function legacyEncodedTrashEntry(id, stamp) {
  if (/^[A-Za-z0-9_-]+$/u.test(id)) return `${id}-${stamp}`;
  let encoded = "";
  for (const byte of Buffer.from(id, "utf8")) {
    const ch = String.fromCharCode(byte);
    encoded += /^[A-Za-z0-9_-]$/u.test(ch)
      ? ch
      : `~${byte.toString(16).toUpperCase().padStart(2, "0")}`;
  }
  return `${encoded}-${stamp}`;
}

describe("回收站长项目 id：hash 条目名（0.12.8）", () => {
  const FIXED_NOW = Date.parse("2027-01-01T00:00:00Z");
  const STAMP = "2027-01-01T00-00-00-000Z";
  const entryName = (/** @type {string} */ projectId, /** @type {number} */ now = FIXED_NOW) =>
    String(trashDirFor({ dataRoot: "/tmp/projects-trash-long", projectId, now }).split("/").at(-1));

  it("store 合法的最长 120 UTF-16 单元汉字/Emoji/多空格/混合 id 都生成 ≤200 的 ASCII hash 名且互不碰撞", () => {
    const mixUnits = ["项", "目", "i", "d", "😀", " ", "-", "~"];
    let mixed = "";
    for (let index = 0; mixed.length < 120; index += 1) {
      const unit = mixUnits[index % mixUnits.length];
      if (mixed.length + unit.length > 120) break;
      mixed += unit;
    }
    mixed += " ".repeat(120 - mixed.length);
    assert.equal(mixed.length, 120);
    const ids = ["项".repeat(120), "😀".repeat(60), " ".repeat(120), mixed];
    assert.equal(new Set(ids).size, ids.length);
    const names = ids.map((id) => {
      const name = entryName(id);
      assert.match(
        name,
        /^h~[0-9a-f]{64}-2027-01-01T00-00-00-000Z$/u,
        `hash 名 ${JSON.stringify(id)}`,
      );
      assert.equal(isHashedTrashEntryName(name), true);
      assert.equal(isSafeTrashEntryId(name), true);
      assert.ok(name.length <= 200, "生成的条目名必须 ≤200");
      assert.equal(Buffer.byteLength(name, "utf8"), name.length, "必须是 ASCII（字节=字符）");
      assert.equal(trashProjectIdOf(name), "", "hash 名不可反解");
      return name;
    });
    assert.equal(new Set(names).size, ids.length, "不同 id 不能碰撞");
    const longId = "项".repeat(120);
    const expected = createHash("sha256").update(longId, "utf8").digest("hex");
    assert.equal(entryName(longId), `h~${expected}-${STAMP}`);
    assert.notEqual(entryName(longId, FIXED_NOW + 1000), entryName(longId), "不同时间戳不覆盖");
    assert.equal(entryName(longId), entryName(longId), "同一 id 同一时间可复现");
  });

  it("常规/旧式短 id 保持原有 `<encoded>-<stamp>` 格式与可逆往返（120 ASCII 仍走旧格式）", () => {
    const now = Date.parse("2026-11-16T12:00:00Z");
    const nameOf = (/** @type {string} */ id) =>
      String(trashDirFor({ dataRoot: "/x", projectId: id, now }).split("/").at(-1));
    assert.equal(nameOf("prj_abc"), "prj_abc-2026-11-16T12-00-00-000Z");
    assert.equal(nameOf("prj_foo-bar"), "prj_foo-bar-2026-11-16T12-00-00-000Z");
    assert.equal(nameOf("my project"), "my~20project-2026-11-16T12-00-00-000Z");
    assert.equal(
      nameOf("我的项目"),
      "~E6~88~91~E7~9A~84~E9~A1~B9~E7~9B~AE-2026-11-16T12-00-00-000Z",
    );
    assert.equal(nameOf("a~20b"), "a~7E20b-2026-11-16T12-00-00-000Z");
    for (const id of ["prj_abc", "my project", "😀", "我的项目", "prj_foo-bar", "a~20b"]) {
      assert.equal(trashProjectIdOf(nameOf(id)), id, `旧格式往返 ${JSON.stringify(id)}`);
    }
    const longAscii = nameOf("a".repeat(120));
    assert.equal(longAscii, `${"a".repeat(120)}-2026-11-16T12-00-00-000Z`);
    assert.equal(isHashedTrashEntryName(longAscii), false);
    assert.equal(trashProjectIdOf(longAscii), "a".repeat(120));
    // 条目名 200/201 字符精确边界：编码后的 id 段分别为 175/176 字符。
    const atBoundary = `${"a".repeat(91)}${" ".repeat(28)}`;
    const overBoundary = `${"a".repeat(92)}${" ".repeat(28)}`;
    const atName = nameOf(atBoundary);
    const overName = nameOf(overBoundary);
    assert.equal(atName.length, 200);
    assert.equal(Buffer.byteLength(atName, "utf8"), 200);
    assert.equal(isHashedTrashEntryName(atName), false);
    assert.equal(trashProjectIdOf(atName), atBoundary);
    assert.equal(overName.length, 91);
    assert.match(overName, /^h~[0-9a-f]{64}-/u);
    assert.equal(isHashedTrashEntryName(overName), true);
    assert.equal(trashProjectIdOf(overName), "");
  });

  it("trashProjectIdOf/isHashedTrashEntryName：hash 名明确不可解码，不返回截断 id；旧无时间戳兼容不变", () => {
    const hashName = `h~${createHash("sha256").update("长".repeat(120)).digest("hex")}-${STAMP}`;
    assert.equal(isHashedTrashEntryName(hashName), true);
    assert.equal(trashProjectIdOf(hashName), "");
    assert.notEqual(trashProjectIdOf(hashName), hashName.slice(2, 66), "不能把 hex 当项目 id");
    assert.equal(trashProjectIdOf(`h~${"a".repeat(64)}`), "", "缺时间戳的 hash 形状也不解码");
    assert.equal(isHashedTrashEntryName(`h~${"a".repeat(64)}`), false);
    assert.equal(isHashedTrashEntryName(`h~${"a".repeat(63)}-${STAMP}`), false);
    assert.equal(isHashedTrashEntryName(`prj_abc-${STAMP}`), false);
    assert.equal(trashProjectIdOf(`prj_foo-bar-${STAMP}`), "prj_foo-bar");
    assert.equal(trashProjectIdOf(`我的项目-${STAMP}`), "我的项目");
    assert.equal(
      trashProjectIdOf("prj_mwxokjhl1xurtiic-2026-11-27T09-00-00-000Z"),
      "prj_mwxokjhl1xurtiic",
    );
    assert.equal(trashProjectIdOf("../evil-2026"), "evil");
    assert.equal(trashProjectIdOf(""), "");
    for (const id of [`h~${"a".repeat(64)}`, `h~${"a".repeat(64)}-suffix`]) {
      const name = String(
        trashDirFor({ dataRoot: "/x", projectId: id, now: FIXED_NOW }).split("/").at(-1),
      );
      assert.equal(isHashedTrashEntryName(name), false, "普通自定义 ID 不能被当成 hash 条目");
      assert.ok(name.includes("~7E"), "ID 里的 ~ 必须按 ~HH 转义");
      assert.equal(trashProjectIdOf(name), id, "自定义 hash-like ID 可逆往返");
    }
  });

  it("isSafeTrashEntryId：旧式 >200 长编码条目放宽到 255；超字符/超字节/危险名仍拒绝", () => {
    const stamp = "2027-01-01T00-00-00-000Z";
    const legacy23 = legacyEncodedTrashEntry("项".repeat(23), stamp);
    assert.equal(legacy23.length, 232);
    assert.equal(isSafeTrashEntryId(legacy23), true);
    assert.equal(trashProjectIdOf(legacy23), "项".repeat(23));
    const legacy25 = legacyEncodedTrashEntry("项".repeat(25), stamp);
    assert.equal(legacy25.length, 250);
    assert.equal(isSafeTrashEntryId(legacy25), true);
    assert.equal(trashProjectIdOf(legacy25), "项".repeat(25));
    assert.equal(isSafeTrashEntryId(legacyEncodedTrashEntry("项".repeat(26), stamp)), false);
    assert.equal(isSafeTrashEntryId("a".repeat(MAX_TRASH_ENTRY_NAME)), true);
    assert.equal(isSafeTrashEntryId("a".repeat(MAX_TRASH_ENTRY_NAME + 1)), false);
    assert.equal(Buffer.byteLength("汉".repeat(85), "utf8"), 255);
    assert.equal(isSafeTrashEntryId("汉".repeat(85)), true, "恰好 255 UTF-8 字节合法");
    assert.equal(Buffer.byteLength("汉".repeat(86), "utf8"), 258);
    assert.equal(isSafeTrashEntryId("汉".repeat(86)), false, "258 UTF-8 字节超过 255");
    assert.equal(isSafeTrashEntryId("我的项目-2026-11-27T09-00-00-000Z"), true);
    for (const bad of ["", ".", "..", "a/b", "a\\b", "a..b", "bad\u0000name", "bad\nname"]) {
      assert.equal(isSafeTrashEntryId(bad), false, JSON.stringify(bad));
    }
  });
});

describe("impactOf", () => {
  it("四件事都说清楚：数量 · 体积 · 是否在跑 · 能否恢复", () => {
    const impact = impactOf({
      threads: [{ state: "working" }, { state: "done" }],
      contentBytes: 2048,
      hasContentDir: true,
      name: "payments",
    });
    assert.equal(impact.threadCount, 2);
    assert.equal(impact.liveThreadCount, 1);
    assert.equal(impact.restorable, true);
    assert.match(impact.summary, /2 个线程（1 个在跑）/u);
    assert.match(impact.summary, /2 KB/u);
    assert.match(impact.summary, /可恢复/u);
    assert.match(impact.summary, /会话日志不受影响/u);
  });

  it("没有内容文件时明确说「无」，而不是 0 B", () => {
    const impact = impactOf({ threads: [], contentBytes: 0, hasContentDir: false, name: "x" });
    assert.match(impact.summary, /无项目内容文件/u);
    assert.equal(impact.hasContentDir, false);
  });

  it("非法字节数按 0 处理", () => {
    const impact = impactOf({
      threads: [],
      contentBytes: Number.NaN,
      hasContentDir: true,
      name: "x",
    });
    assert.equal(impact.contentBytes, 0);
  });
});

describe("formatBytes", () => {
  it("按量级给单位", () => {
    assert.equal(formatBytes(0), "0 B");
    assert.equal(formatBytes(1023), "1023 B");
    assert.equal(formatBytes(1024), "1 KB");
    assert.equal(formatBytes(1024 * 1024), "1 MB");
    assert.equal(formatBytes(3 * 1024 * 1024 * 1024), "3 GB");
  });
});

describe("ProjectStore.removeProject", () => {
  it("删记录、摘线程，但不动会话日志（store 从不写会话文件）", () => {
    const store = new ProjectStore({ root }).load();
    const project = store.createProject("payments");
    store.attachThread("session-a", project.id);
    store.attachThread("session-b", project.id);

    const removed = store.removeProject(project.id);
    assert.equal(removed.project.name, "payments");
    assert.deepEqual(removed.threads.map((t) => t.sessionId).sort(), ["session-a", "session-b"]);
    assert.equal(store.getProject(project.id), undefined);
    assert.deepEqual(store.listThreads(project.id), []);
    assert.equal(store.projectOfSession("session-a"), undefined);
  });

  it("未知项目报错；其它项目不受影响", () => {
    const store = new ProjectStore({ root }).load();
    const a = store.createProject("a");
    const b = store.createProject("b");
    store.attachThread("session-x", b.id);
    assert.throws(() => store.removeProject("nope"), /unknown project/u);
    store.removeProject(a.id);
    assert.ok(store.getProject(b.id));
    assert.equal(store.projectOfSession("session-x")?.id, b.id);
  });
});

describe("回收站：worktree 影响面与目录名解析", () => {
  it("有 worktree 时影响面必须写明它们会留在磁盘", async () => {
    const { impactOf } = await import("../lib/trash.js");
    const impact = impactOf({
      threads: [{ state: "idle" }, { state: "working" }],
      contentBytes: 0,
      hasContentDir: false,
      name: "p",
      worktrees: [{ sessionId: "s1", branch: "dsh/p-1", worktree: "/tmp/wt-1" }],
    });
    assert.equal(impact.worktreeCount, 1);
    assert.match(impact.summary, /1 个 worktree 留在磁盘/u);
    assert.match(impact.summary, /2 个线程（1 个在跑）/u);
  });

  it("trashProjectIdOf 从 `<projectId>-<时间戳>` 里只取 id（时间戳的 - 不能混进来）", async () => {
    const { trashProjectIdOf } = await import("../lib/trash.js");
    assert.equal(
      trashProjectIdOf("prj_mwxokjhl1xurtiic-2026-11-27T09-00-00-000Z"),
      "prj_mwxokjhl1xurtiic",
    );
    assert.equal(trashProjectIdOf(""), "");
    assert.equal(trashProjectIdOf("../evil-2026"), "evil", "路径字符必须被剥掉，不能留 ../");
  });

  it("trashProjectIdOf 从末尾剥离时间戳：id 含连字符/Unicode 不再被截断", async () => {
    const { isSafeTrashEntryId, trashProjectIdOf } = await import("../lib/trash.js");
    assert.equal(trashProjectIdOf("prj_foo-bar-2026-11-27T09-00-00-000Z"), "prj_foo-bar");
    assert.equal(trashProjectIdOf("我的项目-2026-11-27T09-00-00-000Z"), "我的项目");
    assert.equal(trashProjectIdOf("p1-2026-11-27T09-00-00-000Z"), "p1");
    assert.equal(isSafeTrashEntryId("."), false);
    assert.equal(isSafeTrashEntryId(".."), false);
    assert.equal(isSafeTrashEntryId(""), false);
    assert.equal(isSafeTrashEntryId("a/b"), false);
    assert.equal(isSafeTrashEntryId("我的项目-2026-11-27T09-00-00-000Z"), true);
  });
});

describe("复审 F2：删除影响面必须披露宿主定时任务", () => {
  it("有 routine/提醒时 summary 写明会删几条，并回传计数", () => {
    const impact = impactOf({
      threads: [],
      contentBytes: 0,
      hasContentDir: false,
      name: "alpha",
      hostScheduleCount: 3,
    });
    assert.equal(impact.hostScheduleCount, 3);
    assert.match(impact.summary, /会删除 3 条宿主定时任务/u);
    assert.match(impact.summary, /不可从回收站恢复/u);
  });

  it("没有宿主定时时不提这一项（不制造噪音）", () => {
    const impact = impactOf({
      threads: [],
      contentBytes: 0,
      hasContentDir: false,
      name: "alpha",
      hostScheduleCount: 0,
    });
    assert.equal(impact.hostScheduleCount, 0);
    assert.doesNotMatch(impact.summary, /宿主定时/u);
  });
});
