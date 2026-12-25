// @ts-check
// 跑一次 pnpm 子命令，边跑边转发输出、最后把 code 与完整输出交回。
//
// 为什么单独一个模块：`gate.mjs` 与 `gate-all.mjs` 各写了一份**逐字节相同**的实现。
// 它看着只是「spawn + 收集输出」，但决定了两件事——**输出是否实时可见**（长时间构建时
// 用户要看到进度）与 **退出码怎么归一**（`code ?? 1`，signal 结束也要算失败）。

import { spawn } from "node:child_process";

/**
 * @param {string[]} args 传给 pnpm 的参数（如 `["verify"]`）
 * @param {{ cwd: string, env?: NodeJS.ProcessEnv }} options `cwd` 是仓库根，子进程在里面跑；`env` 可选覆盖项
 * @returns {Promise<{ code: number, output: string }>}
 */
export function runPnpm(args, options) {
  return new Promise((done) => {
    const child = spawn("pnpm", args, {
      cwd: options.cwd,
      stdio: ["inherit", "pipe", "pipe"],
      env: options.env ? { ...process.env, ...options.env } : process.env,
    });
    /** @type {string[]} */
    const chunks = [];
    child.stdout?.on("data", (chunk) => {
      process.stdout.write(chunk);
      chunks.push(String(chunk));
    });
    child.stderr?.on("data", (chunk) => {
      process.stderr.write(chunk);
      chunks.push(String(chunk));
    });
    // signal 结束时 code 为 null：一律当失败，避免「被 kill 也算通过」。
    child.on("close", (code) => done({ code: code ?? 1, output: chunks.join("") }));
    child.on("error", () => done({ code: 1, output: chunks.join("") }));
  });
}
