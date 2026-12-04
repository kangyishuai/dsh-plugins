// @ts-check
// Remote 端点契约（静态扫描 service.js）的共享实现：6 个包的 remote-declarations.test.js 原先各抄一份。
// 宿主网关只 claim「声明过 Remote 且方法在原型上」的端点，所以这份名单就是插件对客户端的公开契约。

/**
 * 取 service.js 里某个类的类体文本（花括号配平）。
 * @param {string} serviceSource
 * @param {string} className
 * @returns {string}
 */
export function classBodyOf(serviceSource, className) {
  const match = new RegExp(`class\\s+${className}\\s+extends[^{]*\\{`, "u").exec(serviceSource);
  if (!match) throw new Error(`service.js 里找不到 class ${className}`);
  let depth = 0;
  const start = /** @type {number} */ (match.index) + match[0].length - 1;
  for (let i = start; i < serviceSource.length; i += 1) {
    if (serviceSource[i] === "{") depth += 1;
    else if (serviceSource[i] === "}") {
      depth -= 1;
      if (depth === 0) return serviceSource.slice(start, i + 1);
    }
  }
  throw new Error(`class ${className} 的花括号不配平`);
}

/**
 * 取 service.js 里某个类声明的全部 Remote 端点名。
 * @param {string} serviceSource
 * @param {string} className
 * @returns {string[]}
 */
export function declaredRemotes(serviceSource, className) {
  return [
    ...serviceSource.matchAll(
      new RegExp(`declareRemote\\(\\s*${className}\\s*,\\s*"([^"]+)"\\s*\\)`, "gu"),
    ),
  ].map((match) => String(match[1]));
}
