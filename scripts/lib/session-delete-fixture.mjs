// @ts-check
// 会话删除网页冒烟的确定性父子夹具：在每次运行的临时 DSH_HOME 里自建合法 v4 会话日志，
// 不复制 live 的会话数据。日志必须是多帧 zstd：第一帧只装一行 header，后续帧装事件；
// 宿主会拒绝单帧装完整日志的文件（assertZstdHeaderFrame）。
import { randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { zstdCompressSync } from "node:zlib";
import { encodeSessionProjectKey } from "./session-log.mjs";

/**
 * @param {string} home
 * @param {string} cwd
 * @param {testSession} session
 */
async function writeSyntheticSession(home, cwd, session) {
  const { id, title, parentSession, createdAt } = session;
  const header = {
    type: "session",
    version: 4,
    id,
    createdAt,
    cwd,
    isSeeded: false,
    delegationDepth: parentSession ? 1 : 0,
    agentPreset: parentSession ? "cordis" : "standard",
    ...(parentSession ? { parentSession, origin: "subagent" } : {}),
  };
  const events = [
    { type: "permission/preset", seq: 0, time: createdAt, data: { preset: "danger-full-access" } },
    { type: "sandbox/mode", seq: 1, time: createdAt, data: { mode: "danger-full-access" } },
    { type: "approval/policy", seq: 2, time: createdAt, data: { policy: "never" } },
    { type: "turn/start", seq: 3, time: createdAt, data: { turn: 1 } },
    { type: "step/start", seq: 4, time: createdAt, data: { turn: 1, step: 1 } },
    {
      type: "user/message",
      seq: 5,
      time: createdAt,
      data: {
        content: [{ type: "text", text: title }],
        source: { kind: "user", rpcId: randomUUID(), clientTimeZone: "Asia/Shanghai" },
        role: "user",
        id: randomUUID(),
      },
      surfaceOp: "append",
    },
    {
      type: "assistant/message",
      seq: 6,
      time: createdAt,
      data: {
        turn: 1,
        step: 1,
        message: {
          role: "assistant",
          content: [{ type: "text", text: "synthetic fixture reply" }],
          source: { kind: "model", provider: "synthetic", model: "synthetic" },
          id: randomUUID(),
        },
        stream: [],
      },
      surfaceOp: "append",
    },
    { type: "step/end", seq: 7, time: createdAt, data: { turn: 1, step: 1 } },
    { type: "turn/end", seq: 8, time: createdAt, data: { turn: 1, reason: { kind: "completed" } } },
    {
      type: "session/title",
      seq: 9,
      time: createdAt,
      // A fallback title must cite an earlier human user/message event.
      data: { title, messageSeqs: [5], source: { kind: "fallback" } },
    },
  ];
  const dir = join(home, "sessions", encodeSessionProjectKey(cwd), id);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const frame0 = Buffer.from(`${JSON.stringify(header)}\n`, "utf8");
  const rest = Buffer.from(`${events.map((event) => JSON.stringify(event)).join("\n")}\n`, "utf8");
  await writeFile(
    join(dir, "session.v4.jsonl.zstd"),
    Buffer.concat([zstdCompressSync(frame0), zstdCompressSync(rest)]),
    { mode: 0o600 },
  );
  await writeFile(join(dir, "session.lock"), "");
}

/**
 * @typedef {{ id: string, title: string, parentSession?: string, createdAt: number }} testSession
 */

/**
 * 在临时 home 的 workspace 中播种父子会话 + 若干带标题的普通会话。
 * @param {string} home
 * @param {string} workspacePath 真实路径（与 workspace.json 中该工作区的 path 一致）
 * @returns {Promise<{ parentSessionId: string, childSessionIds: string[] }>}
 */
export async function seedSessionDeleteCascadeFixture(home, workspacePath) {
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

  const base = Date.now() - 10 * 60 * 1000;
  const parentId = `session-${randomUUID()}`;
  const childIds = [randomUUID(), randomUUID()];
  const fillerIds = [1, 2, 3, 4, 5].map(() => `session-${randomUUID()}`);
  /** @type {testSession[]} */
  const sessions = [
    { id: parentId, title: "sdel fixture parent", createdAt: base },
    ...childIds.map((id, index) => ({
      id,
      title: `sdel fixture child ${index + 1}`,
      parentSession: parentId,
      createdAt: base + 1000 * (index + 1),
    })),
    ...fillerIds.map((id, index) => ({
      id,
      title: `sdel fixture session ${index + 1}`,
      createdAt: base + 1000 * (index + 10),
    })),
  ];
  for (const session of sessions) await writeSyntheticSession(home, workspacePath, session);
  workspace.sessionIds = [...new Set([...(workspace.sessionIds ?? []), parentId, ...fillerIds])];
  workspace.updatedAt = new Date().toISOString();
  await writeFile(storePath, `${JSON.stringify(store, null, 2)}\n`, "utf8");
  return { parentSessionId: parentId, childSessionIds: childIds };
}
