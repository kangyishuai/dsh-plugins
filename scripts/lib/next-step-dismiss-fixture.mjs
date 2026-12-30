// @ts-check
// next-step 网页冒烟的确定性会话夹具：在临时 DSH_HOME 里自建一个合法的 v4 会话，
// 日志里带一条能让投影渲染出可交互卡的 `plugin:next-step/card` 记录。
//
// 为什么需要：真实模型的最后一轮不一定再出可交互卡，而 `点 ✕ 的写路径 / 刷新后 dismissed
// 来自投影` 两条断言不能因此 SKIP。合成会话不复制 live 会话和真实输入历史；多帧 zstd，
// 第一帧只装 header（宿主校验 header 帧），后续帧装事件。
import { randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { zstdCompressSync } from "node:zlib";
import { encodeSessionProjectKey } from "./session-log.mjs";

/** 合成会话 id（固定值，方便断言与排障；只存在于本次运行的临时 home）。 */
export const NEXT_STEP_DISMISS_SESSION_ID = "session-9f1c2d3e-4a5b-4c6d-8e7f-0a1b2c3d4e5f";
/** 合成会话里唯一的卡片所在回合与标题（测试数据，不是真实会话）。 */
const NEXT_STEP_DISMISS_CARD_TURN = 1;
const NEXT_STEP_DISMISS_TITLE = "next-step 关闭写路径夹具";

/**
 * @param {string} home
 * @param {string} cwd
 * @param {string} id
 * @param {number} createdAt
 */
async function writeSyntheticNextStepSession(home, cwd, id, createdAt) {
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
  add("turn/start", { turn: NEXT_STEP_DISMISS_CARD_TURN });
  add("step/start", { turn: NEXT_STEP_DISMISS_CARD_TURN, step: 1 });
  add(
    "user/message",
    {
      content: [{ type: "text", text: "（合成夹具）请给出一条可验证的下一步建议。" }],
      source: { kind: "user", rpcId: randomUUID(), clientTimeZone: "Asia/Shanghai" },
      role: "user",
      id: randomUUID(),
    },
    { surfaceOp: "append" },
  );
  add(
    "assistant/message",
    {
      turn: NEXT_STEP_DISMISS_CARD_TURN,
      step: 1,
      message: {
        role: "assistant",
        content: [{ type: "text", text: "（合成夹具）这是用于验证关闭写路径的固定回答。" }],
        source: { kind: "model", provider: "synthetic", model: "synthetic" },
        id: randomUUID(),
      },
      stream: [],
    },
    { surfaceOp: "append" },
  );
  add("step/end", { turn: NEXT_STEP_DISMISS_CARD_TURN, step: 1 });
  add("turn/end", { turn: NEXT_STEP_DISMISS_CARD_TURN, reason: { kind: "completed" } });
  // 第一条人类消息的 seq 是 5；title 必须引用早于它的真实人类消息。
  add("session/title", {
    title: NEXT_STEP_DISMISS_TITLE,
    messageSeqs: [5],
    source: { kind: "fallback" },
  });
  // 宿主 appendPluginRecord(session, "plugin:next-step/card", data) 的落盘形状：
  // 事件本身带 `ignorable: true`，`pluginRecordOf(event)` 只认这种事件。
  add(
    "plugin:next-step/card",
    {
      turn: NEXT_STEP_DISMISS_CARD_TURN,
      seq: 8,
      summary: "合成会话：用于确定性验证关闭卡片的写路径，不来自真实模型。",
      question: "要在这张确定性合成卡上验证关闭写路径吗？",
      options: [
        { stance: "continue", label: "继续验证" },
        { stance: "stop", label: "先跳过" },
      ],
      nextPrompt: "继续验证关闭卡片的写路径",
      value: "must",
      shown: true,
      tier: "could",
      promptVersion: 4,
      model: "synthetic-fixture",
      createdAt: createdAt + 2000,
    },
    { ignorable: true },
  );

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
 * 在临时 home 的工作区里播种一个带可交互卡的合成会话，并把 id 加进工作区的 sessionIds。
 * @param {string} home
 * @param {string} workspacePath 真实路径（与 workspace.json 中该工作区的 path 一致）
 * @returns {Promise<{ sessionId: string, turn: number }>}
 */
export async function seedNextStepDismissFixture(home, workspacePath) {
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
  await writeSyntheticNextStepSession(
    home,
    workspacePath,
    NEXT_STEP_DISMISS_SESSION_ID,
    Date.now() - 60 * 1000,
  );
  workspace.sessionIds = [
    ...new Set([...(workspace.sessionIds ?? []), NEXT_STEP_DISMISS_SESSION_ID]),
  ];
  workspace.updatedAt = new Date().toISOString();
  await writeFile(storePath, `${JSON.stringify(store, null, 2)}\n`, "utf8");
  return { sessionId: NEXT_STEP_DISMISS_SESSION_ID, turn: NEXT_STEP_DISMISS_CARD_TURN };
}
