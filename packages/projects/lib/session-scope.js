// @ts-check
// 项目目录 ↔ 会话作用域的映射（**纯函数**）。
//
// 为什么单独一个模块：宿主的 `workspaceFiles.scopeOf(sessionId)` 以会话的授权根求值——
// 仅提供一个项目目录并不会授权它，会话 cwd 在 worktree 里时根也可能不是项目目录。
// 所以「为某个目录挑哪个会话」这个判定被文件视图
// 与文件搜索两处共用，各写一遍必然漂移（以前一处按 thread.dir 精确匹配、另一处直接取第一个线程）。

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
 * 为 Library 的列目录 / 文件搜索准备候选会话：协调者（cwd 通常是项目主目录）优先，
 * 其次是非隔离且目录匹配的线程，再退回旧启发式与其它线程。这里不截断候选；
 * 调用方按每个目录的尝试预算惰性消费（已回收 worktree 的记录无法仅凭 worktree 字段区分）。
 * @param {any[]} threads @param {string} dir @param {string} fallback @param {string} [coordinator]
 * @returns {string[]}
 */
export function sessionCandidatesForProjectDir(threads, dir, fallback, coordinator = "") {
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
  add(sessionForProjectDir(withSession, dir, fallback));
  for (const thread of withSession) add(thread?.sessionId);
  return candidates;
}
