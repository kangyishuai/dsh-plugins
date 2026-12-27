// @ts-check
// session-rewind 网页冒烟的确定性会话夹具：在临时 DSH_HOME 里自建两个合法的 v4 会话日志，
// 不复制 live 会话和输入历史。第一帧只装一行 header，后续帧装事件（宿主校验 header 帧）。
import { randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { zstdCompressSync } from "node:zlib";
import { encodeSessionProjectKey } from "./session-log.mjs";

/**
 * @param {string} home
 * @param {string} cwd
 * @param {string} id
 * @param {string} title
 * @param {number} createdAt
 */
async function writeSyntheticRewindSession(home, cwd, id, title, createdAt) {
  let seq = 0;
  let time = createdAt;
  /** @type {any[]} */
  const events = [];
  /** @param {string} type @param {any} data @param {Record<string, unknown>} [extra] */
  const add = (type, data, extra = {}) =>
    events.push({ type, seq: seq++, time: time++, data, ...extra });
  add("permission/preset", { preset: "danger-full-access" });
  add("sandbox/mode", { mode: "danger-full-access" });
  add("approval/policy", { policy: "never" });
  const prompts = [
    "第一轮用户消息：请记住 alpha 关键词。",
    "第二轮用户消息：请记住 beta 关键词。",
    "第三轮用户消息：请记住 gamma 关键词。",
  ];
  for (let turn = 1; turn <= 3; turn += 1) {
    add("turn/start", { turn });
    add("step/start", { turn, step: 1 });
    add(
      "user/message",
      {
        content: [{ type: "text", text: prompts[turn - 1] }],
        source: { kind: "user", rpcId: randomUUID(), clientTimeZone: "Asia/Shanghai" },
        role: "user",
        id: randomUUID(),
      },
      { surfaceOp: "append" },
    );
    add(
      "assistant/message",
      {
        turn,
        step: 1,
        message: {
          role: "assistant",
          content: [{ type: "text", text: `收到第 ${turn} 轮消息。` }],
          source: { kind: "model", provider: "synthetic", model: "synthetic" },
          id: randomUUID(),
        },
        stream: [],
      },
      { surfaceOp: "append" },
    );
    add("step/end", { turn, step: 1 });
    add("turn/end", { turn, reason: { kind: "completed" } });
  }
  // 第一条人类消息的 seq 是 5；title 必须引用早于它的真实人类消息。
  add("session/title", { title, messageSeqs: [5], source: { kind: "fallback" } });
  const header = {
    type: "session",
    version: 4,
    id,
    createdAt,
    cwd,
    isSeeded: false,
    delegationDepth: 0,
    agentPreset: "standard",
  };
  const dir = join(home, "sessions", encodeSessionProjectKey(cwd), id);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const headerFrame = Buffer.from(`${JSON.stringify(header)}\n`, "utf8");
  const eventsFrame = Buffer.from(
    `${events.map((event) => JSON.stringify(event)).join("\n")}\n`,
    "utf8",
  );
  await writeFile(
    join(dir, "session.v4.jsonl.zstd"),
    Buffer.concat([zstdCompressSync(headerFrame), zstdCompressSync(eventsFrame)]),
    { mode: 0o600 },
  );
  await writeFile(join(dir, "session.lock"), "");
}

/**
 * 在临时 home 的工作区里播种两个有 3 轮对话的合成会话；返回其 id。
 * @param {string} home
 * @param {string} workspacePath 真实路径（与 workspace.json 中该工作区的 path 一致）
 * @returns {Promise<string[]>}
 */
export async function seedSessionRewindFixture(home, workspacePath) {
  const storePath = join(home, "storages", "workspace.json");
  const store = JSON.parse(await readFile(storePath, "utf8"));
  const workspaces = store?.tables?.workspaces;
  if (!workspaces || typeof workspaces !== "object") throw new Error("workspace store malformed");
  const mainDirectoryOf = (/** @type {any} */ item) => {
    if (typeof item?.path === "string") return item.path;
    const environment =
      typeof item?.defaultEnvironmentId === "string"
        ? store?.tables?.environments?.[item.defaultEnvironmentId]
        : undefined;
    const first = Array.isArray(environment?.resources) ? environment.resources[0] : undefined;
    return typeof first?.path === "string" ? first.path : "";
  };
  const workspace =
    Object.values(workspaces).find(
      (/** @type {any} */ item) => mainDirectoryOf(item) === workspacePath,
    ) ?? Object.values(workspaces)[0];
  if (!workspace || !Array.isArray(workspace.sessionIds)) {
    throw new Error("workspace store has no usable workspace");
  }
  const base = Date.now() - 2 * 60 * 1000;
  const ids = [`session-${randomUUID()}`, `session-${randomUUID()}`];
  for (let index = 0; index < ids.length; index += 1) {
    await writeSyntheticRewindSession(
      home,
      workspacePath,
      ids[index],
      `Synthetic rewind session ${String.fromCharCode(65 + index)}`,
      base - index * 10_000,
    );
  }
  workspace.sessionIds = [...new Set([...(workspace.sessionIds ?? []), ...ids])];
  workspace.updatedAt = new Date().toISOString();
  await writeFile(storePath, `${JSON.stringify(store, null, 2)}\n`, "utf8");
  return ids;
}
