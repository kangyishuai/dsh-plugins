// @ts-check
// 读「client 半」的**全部**源码：`lib/client.js` + 同目录的 chunk（`lib/client.<name>.js`）。
//
// 为什么需要（ADR 0030）：client 半可以拆成多个文件，代码会从 `client.js` 搬进 chunk。
// 逐处正则的源码级守卫如果只读 `client.js`，搬家当天就会变成假红（Stage 2/3 各踩过一次）。
// 统一入口在这里，守卫只管「断言什么」，不再各写一遍读文件逻辑。
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const LIB_DIR = join(dirname(fileURLToPath(import.meta.url)), "..", "lib");

/**
 * @returns {string} `client.js` 与所有 `client.*.js` 拼接后的源码（用换行分隔）。
 */
export function readClientHalfSource() {
  const chunks = readdirSync(LIB_DIR)
    .filter((name) => /^client\.[A-Za-z0-9._-]+\.js$/u.test(name))
    .map((name) => readFileSync(join(LIB_DIR, name), "utf8"));
  return [readFileSync(join(LIB_DIR, "client.js"), "utf8"), ...chunks].join("\n");
}
