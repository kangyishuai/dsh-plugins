// @ts-check
// 项目目录 ↔ 会话作用域的映射（**纯函数**）。
//
// 为什么单独一个模块：宿主的 `workspaceFiles.scopeOf(sessionId)` 以会话的授权根求值——
// 仅提供一个项目目录并不会授权它，会话 cwd 在 worktree 里时根也可能不是项目目录。
// 所以「为某个目录挑哪个会话」这个判定被文件视图
// 与文件搜索两处共用，各写一遍必然漂移（以前一处按 thread.dir 精确匹配、另一处直接取第一个线程）。

import { posix, win32 } from "node:path";

/**
 * 会话当前目录与项目目录的关系：exact（同一目录）、inside（会话在项目目录内）、
 * ancestor（会话在项目目录的祖先目录，宿主授权根覆盖项目目录）或空串（无关）。
 * 只做候选筛选；真正的授权判定仍由 `workspaceFiles.scopeOf` + list/search 的宿主校验完成。
 * @param {string} dir
 * @param {string} cwd
 * @returns {"" | "exact" | "inside" | "ancestor"}
 */
function directoryRelation(dir, cwd) {
  const target = String(dir ?? "");
  const own = String(cwd ?? "");
  if (target === "" || own === "") return "";
  const paths = /^[A-Za-z]:[\\/]/u.test(target) || target.startsWith("\\\\") ? win32 : posix;
  if (!paths.isAbsolute(target) || !paths.isAbsolute(own)) return "";
  /** @param {string} rel */
  const outside = (rel) =>
    rel === ".." || rel.startsWith(`..${paths.sep}`) || paths.isAbsolute(rel);
  const fromTarget = paths.relative(target, own);
  if (fromTarget === "") return "exact";
  if (!outside(fromTarget)) return "inside";
  const fromSession = paths.relative(own, target);
  if (fromSession !== "" && !outside(fromSession)) return "ancestor";
  return "";
}

/**
 * F33：为某个项目目录挑一个「会话作用域」。
 *
 * 调用方拿到候选会话后仍须用 `workspaceFiles.scopeOf(sessionId)` 解析授权根，再传绝对
 * `location.path`。优先挑 `thread.dir` 正好等于该目录的线程，其次挑目录在同一条路径链上的
 * 线程，最后才退回第一个线程；授权根是否覆盖目标目录由宿主最终判定。
 * @param {any[]} threads @param {string} dir @param {string} fallback
 * @returns {string}
 */
function sessionForProjectDir(threads, dir, fallback) {
  const withSession = (Array.isArray(threads) ? threads : []).filter(
    (thread) => String(thread?.sessionId ?? "") !== "",
  );
  const target = String(dir ?? "");
  const exact = withSession.find((thread) => String(thread?.dir ?? "") === target);
  if (exact) return String(exact.sessionId);
  const related = withSession.find((thread) => {
    const own = String(thread?.dir ?? "");
    if (own === "") return false;
    return own === target || own.startsWith(`${target}/`) || target.startsWith(`${own}/`);
  });
  if (related) return String(related.sessionId);
  return String(fallback ?? "");
}

/**
 * 直接候选：协调者 + 非隔离且目录精确匹配的线程。它们先于宿主会话发现与旧兜底尝试，
 * 决定某个目录是否需要惰性查询宿主会话列表。
 * @param {any[]} threads @param {string} dir @param {string} [coordinator]
 * @returns {string[]}
 */
export function sessionDirectCandidatesForProjectDir(threads, dir, coordinator = "") {
  const target = String(dir ?? "");
  const withSession = (Array.isArray(threads) ? threads : []).filter(
    (thread) => String(thread?.sessionId ?? "") !== "",
  );
  /** @type {string[]} */
  const candidates = [];
  const add = (/** @type {unknown} */ value) => {
    const sessionId = String(value ?? "");
    if (sessionId !== "" && !candidates.includes(sessionId)) candidates.push(sessionId);
  };
  add(coordinator);
  for (const thread of withSession) {
    if (!thread?.worktree && String(thread?.dir ?? "") === target) add(thread?.sessionId);
  }
  return candidates;
}

/**
 * 为 Library 的列目录 / 文件搜索准备候选会话：协调者（cwd 通常是项目主目录）优先，
 * 其次是非隔离且目录匹配的线程；随后是宿主现有会话里 cwd 与目录匹配/覆盖的
 * （多目录项目的第二目录常只有这类会话；惰性发现在直接候选失败后、旧兜底之前插入），
 * 最后才退回旧启发式与其它线程。这里不截断候选；
 * 调用方按每个目录的尝试预算惰性消费（已回收 worktree 的记录无法仅凭 worktree 字段区分）。
 * @param {any[]} threads @param {string} dir @param {string} fallback @param {string} [coordinator]
 * @param {{ sessionId?: unknown, cwd?: unknown }[]} [hostSessions]
 * @returns {string[]}
 */
export function sessionCandidatesForProjectDir(
  threads,
  dir,
  fallback,
  coordinator = "",
  hostSessions = [],
) {
  const target = String(dir ?? "");
  const withSession = (Array.isArray(threads) ? threads : []).filter(
    (thread) => String(thread?.sessionId ?? "") !== "",
  );
  /** @type {string[]} */
  const candidates = [];
  const add = (/** @type {unknown} */ value) => {
    const sessionId = String(value ?? "");
    if (sessionId !== "" && !candidates.includes(sessionId)) candidates.push(sessionId);
  };
  for (const sessionId of sessionDirectCandidatesForProjectDir(threads, dir, coordinator))
    add(sessionId);
  // 只按宿主会话摘要里的当前目录筛选候选（精确匹配 → 祖先目录（授权根覆盖目标）→ 目标目录内的会话）；
  // 不信任它做授权：调用方仍逐个调用 scopeOf 解析授权根，再让 list/search 做宿主侧包含判定。
  for (const relation of ["exact", "ancestor", "inside"]) {
    for (const row of Array.isArray(hostSessions) ? hostSessions : []) {
      if (directoryRelation(target, String(row?.cwd ?? "")) !== relation) continue;
      add(row?.sessionId);
    }
  }
  add(sessionForProjectDir(withSession, dir, fallback));
  for (const thread of withSession) add(thread?.sessionId);
  return candidates;
}
