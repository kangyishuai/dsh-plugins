// 本地宿主（`dsh --profile … --port 0`）启动日志里的**访问地址契约**。
//
// 为什么单独一个模块：冒烟脚本原来各自手写同一条正则（10 份、两种写法 —— `[\w-]` 与
// `[A-Za-z0-9_-]`，其实是同一个字符集）。宿主换了日志格式或 token 字符集，就得同时改 10 处，
// 漏一处就是「某个插件的冒烟永远 SKIP 在等启动」。这里只放**纯解析**：
// 各脚本「失败怎么判、要不要抛」的策略不同（有的看 `error:`，有的数 `did not activate`），
// 那些留在脚本自己身上，不做统一定义。

/** 宿主启动日志里的访问地址：`http://127.0.0.1:<port>/?token=<token>`。 */
export const BOOT_URL_PATTERN = /http:\/\/127\.0\.0\.1:(\d+)\/\?token=([A-Za-z0-9_-]+)/u;

/**
 * 从日志文本里解析访问地址（`port` 是数字）。
 * @param {string} text
 * @returns {{ port: number, token: string } | null}
 */
export function parseBootUrl(text) {
  const match = BOOT_URL_PATTERN.exec(String(text ?? ""));
  if (match === null) return null;
  const port = Number(match[1]);
  if (!Number.isSafeInteger(port) || port <= 0) return null;
  return { port, token: match[2] };
}

/**
 * 反向拼出访问地址（截图脚本用它打开页面）。
 * @param {number} port
 * @param {string} token
 * @returns {string}
 */
export function bootUrlOf(port, token) {
  return `http://127.0.0.1:${port}/?token=${token}`;
}
