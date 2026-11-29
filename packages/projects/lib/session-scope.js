// @ts-check
// 项目目录 ↔ 会话作用域的映射（**纯函数**）。
//
// 为什么单独一个模块：宿主的 `workspaceFiles` 以会话为作用域求值——用项目目录当 root 时，
// 会话 cwd 在 worktree 里就列不出内容。所以「为某个目录挑哪个会话」这个判定被文件视图
// 与文件搜索两处共用，各写一遍必然漂移（以前一处按 thread.dir 精确匹配、另一处直接取第一个线程）。

/**
 * F33：为某个项目目录挑一个「会话作用域」。
 *
 * `workspaceFiles` 的 scope 是 `{sessionId, workspaceRoot}`：会话的 cwd 在 worktree 里时，
 * 用项目目录当 root 可能列不出内容（宿主按会话 workspace 求值）。所以优先挑 `thread.dir`
 * 正好等于该目录的线程，其次挑目录在同一条路径链上的线程，最后才退回第一个线程。
 * @param {any[]} threads @param {string} dir @param {string} fallback
 * @returns {string}
 */
export function sessionForProjectDir(threads, dir, fallback) {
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
