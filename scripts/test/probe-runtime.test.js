// @ts-check
// 探针的「宿主面」抽象与清单接线（2026-11-28 新增，AUD-XCT-01/02）。
//
// 关键防线：同一份清单必须能在两种宿主面上跑——本机 app.asar（开发用）与 CI 里从 npm
// 装出来的 node_modules（`--surface`）。这里用合成目录锁住目录面的读取/虚拟路径映射，
// 并断言「缺的东西一定 FAIL、种进去的东西一定 PASS」，避免清单写错却全绿。
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

import { openDirectorySurface, readGuestVersion, runProbe } from "../probe-runtime.mjs";

/** @param {string} root @param {string} rel @param {string} body */
function seed(root, rel, body = "") {
  const file = join(root, rel);
  mkdirSync(join(file, ".."), { recursive: true });
  writeFileSync(file, body);
}

/** 0.4.0-rc.1 中 workspace/session-stop 的四个真实监听包及其合法监听形状。 */
const WORKSPACE_STOP_LISTENERS = {
  "dsh-agent":
    'class A { constructor(ctx) { super(ctx, "agents"); } }\n' +
    'ctx.on("workspace/session-stop", ({ sessionIds }) => { for (const id of sessionIds) stop(id); });',
  "dsh-jobs":
    'ctx.on("workspace/session-stop", ({ sessionIds }) => { for (const id of sessionIds) kill(id); });',
  "dsh-schedule":
    'ctx.on("workspace/session-stop", async ({ sessionIds }) => { await stopTasks(sessionIds); });',
  "dsh-subagent":
    'ctx.on("workspace/session-stop", async ({ sessionIds }) => { await dispose(sessionIds); });',
};

const WORKSPACE_STOP_CHECK_PREFIXES = [
  "contract 派发 workspace/session-stop",
  "contract 监听 dsh-agent workspace/session-stop",
  "contract 监听 dsh-jobs workspace/session-stop",
  "contract 监听 dsh-schedule workspace/session-stop",
  "contract 监听 dsh-subagent workspace/session-stop",
];

/** 建一个最小宿主面：只种探针清单里会被断言的那几条。 */
function makeSurface() {
  const root = mkdtempSync(join(tmpdir(), "dsh-probe-test-"));
  // @deepseek-ai/dsh 的 package.json 提供版本（asar 里是 desktop-runtime，npm 里是 dsh CLI）。
  seed(
    root,
    "@deepseek-ai/dsh/package.json",
    JSON.stringify({ name: "@deepseek-ai/dsh", version: "0.2.2-rc.5" }),
  );
  // 服务注册点（dsh-agent 的 `super(ctx, "agents")`）与四个 session-stop 真实监听包。
  for (const [pkg, body] of Object.entries(WORKSPACE_STOP_LISTENERS)) {
    seed(root, `@deepseek-ai/${pkg}/lib/index.js`, body);
  }
  // workspace/session-stop 的 0.4 载荷：派发方两处（归档停止 + 永久删除）都使用 sessionIds。
  seed(
    root,
    "@deepseek-ai/dsh-workspace/lib/index.js",
    'ctx.parallel("workspace/session-stop", { sessionIds });\n' +
      'ctx.parallel("workspace/session-stop", { sessionIds: [sessionId] });',
  );
  // client 服务用 `provide(...)`。
  seed(
    root,
    "@deepseek-ai/dsh-client-ui-sidebar-right/lib/client.js",
    "ctx.reflect.provide(`sidebarRight`, controller);",
  );
  // slot：client bundle 里以反引号出现（rc.2 起就是这种形态）。
  seed(
    root,
    "@deepseek-ai/dsh-client-ui-chat/lib/client.js",
    "slots.register({ name: `conversation.chat.turnTail` }); slots.register({ name: `main` });",
  );
  return root;
}

const surfaceRoot = makeSurface();
after(() => rmSync(surfaceRoot, { recursive: true, force: true }));

test("openDirectorySurface：虚拟路径映射到 /dsh/node_modules，且接受父目录", async () => {
  // 传「安装前缀」而不是 node_modules 本身：探针要能自动找到 node_modules/@deepseek-ai。
  const prefix = mkdtempSync(join(tmpdir(), "dsh-probe-prefix-"));
  try {
    mkdirSync(join(prefix, "node_modules"), { recursive: true });
    const real = join(prefix, "node_modules", "@deepseek-ai", "dsh-client-ui-chat", "lib");
    mkdirSync(real, { recursive: true });
    writeFileSync(join(real, "client.js"), "x");
    const surface = await openDirectorySurface(prefix);
    assert.equal(surface.kind, "npm");
    assert.equal(surface.path, join(prefix, "node_modules"));
    assert.ok(
      surface.files.has("/dsh/node_modules/@deepseek-ai/dsh-client-ui-chat/lib/client.js"),
      "文件应映射到与 asar 相同的虚拟路径",
    );
    const buffer = await surface.read(
      "/dsh/node_modules/@deepseek-ai/dsh-client-ui-chat/lib/client.js",
    );
    assert.equal(buffer?.toString("utf8"), "x");
    assert.equal(
      await surface.read("/dsh/node_modules/@deepseek-ai/does-not-exist/lib/index.js"),
      undefined,
      "不存在的虚拟路径返回 undefined 而不是抛错",
    );
    await surface.close();
  } finally {
    rmSync(prefix, { recursive: true, force: true });
  }
});

test("readGuestVersion：npm surface 退到 @deepseek-ai/dsh 的版本", async () => {
  const surface = await openDirectorySurface(surfaceRoot);
  assert.equal(await readGuestVersion(surface), "0.2.2-rc.5");
  await surface.close();
});

test("runProbe：种进去的服务/槽 PASS，缺的必需包 FAIL", async () => {
  const surface = await openDirectorySurface(surfaceRoot);
  const { version, results } = await runProbe(surface);
  await surface.close();
  assert.equal(version, "0.2.2-rc.5");

  const byName = new Map(results.map((item) => [item.name, item]));
  const nameOf = (/** @type {string} */ prefix) =>
    [...byName.keys()].find((name) => name.startsWith(prefix));

  // 宿主包缺失必须 FAIL：这是探针的底线，不能因为「文件读不到」就静默跳过。
  assert.equal(byName.get("宿主包 dsh-session-persistence")?.kind, "FAIL");
  // 种进去的服务注册点必须 PASS。
  assert.equal(byName.get("service agents")?.kind, "PASS");
  assert.equal(byName.get("service sidebarRight")?.kind, "PASS");
  // slot 扫描要认反引号形式（rc.5 的 bundle 就是这种）。
  const turnTail = nameOf("slot conversation.chat.turnTail");
  assert.ok(turnTail !== undefined, "turnTail 槽应出现在清单里");
  assert.equal(byName.get(turnTail)?.kind, "PASS");
  // main 这类短名字必须命中 `name:` 上下文；只出现裸反引号不算。
  const mainSlot = nameOf("slot main");
  assert.ok(mainSlot !== undefined);
  assert.equal(byName.get(mainSlot)?.kind, "PASS");

  // 清单完整性哨兵：删掉两个没人用的槽之后，这两个名字不应再出现。
  assert.ok(![...byName.keys()].some((name) => name.startsWith("slot conversation.input.dock")));
  assert.ok(![...byName.keys()].some((name) => name.startsWith("slot conversation.composer")));
  // 4 插件的宿主面必须都在清单里（AUD-XCT-01 的核心：旧探针对它们零覆盖）。
  for (const service of [
    "subagents",
    "tokenMeter",
    "webServer",
    "sessionController",
    "subprocess",
  ]) {
    assert.ok(byName.has(`service ${service}`), `清单应包含 service ${service}`);
  }
  // workspace/session-stop 的 0.4 契约：夹具里种入 sessionIds 形状后必须 PASS。
  for (const name of WORKSPACE_STOP_CHECK_PREFIXES) {
    const matched = nameOf(name);
    assert.ok(matched !== undefined, `${name} 应出现在清单里`);
    assert.equal(byName.get(matched)?.kind, "PASS", name);
  }
});

test("清单里没有重复的检查名（重复会让接线一致性问题被掩盖）", async () => {
  const surface = await openDirectorySurface(surfaceRoot);
  const { results } = await runProbe(surface);
  await surface.close();
  const names = results.map((item) => item.name);
  assert.equal(new Set(names).size, names.length);
});

/** @param {string} dir */
async function probeOutcomes(dir) {
  const surface = await openDirectorySurface(dir);
  try {
    const { results } = await runProbe(surface);
    return (/** @type {string} */ prefix) =>
      results.find((row) => row.name.startsWith(prefix))?.kind;
  } finally {
    await surface.close();
  }
}

test("0.3.0 拆包后检查实际导出与服务，缺少导出时不能依赖同名内部函数", async () => {
  const dir = makeSurface();
  try {
    const definitions = "export { isAppendSurfaceEvent, deriveEventMessage };";
    const store =
      'class Store { constructor(ctx){super(ctx, "sessions")} detachEntered(entry){} snapshotEvents(){} deriveMessages(){} append(type, data){} }';
    const records = "export { pluginRecordOf, appendPluginRecord };";
    const pkg = "@deepseek-ai/dsh-session-store/";
    seed(dir, "@deepseek-ai/dsh-session/lib/index.js", definitions);
    seed(dir, `${pkg}package.json`, "{}");
    seed(dir, `${pkg}lib/index.js`, store + records);
    seed(
      dir,
      "@deepseek-ai/dsh-api-settings-controller/lib/index.js",
      'class Model { constructor(ctx){super(ctx,"modelController")} catalog(){} }',
    );
    seed(
      dir,
      "@deepseek-ai/dsh-client-ui-primitives/lib/client.js",
      'element.querySelector("[data-modal-autofocus]")',
    );
    let outcome = await probeOutcomes(dir);
    for (const name of [
      "service sessions",
      "session.snapshotEvents",
      "session.deriveMessages",
      "session.append",
      "dsh-session 根入口",
      "seam appendPluginRecord",
      "seam sessions.detachEntered",
      "seam Modal",
      "projects 模型目录",
    ])
      assert.equal(outcome(name), "PASS", name);
    seed(
      dir,
      `${pkg}lib/index.js`,
      `${store}function pluginRecordOf(){} function appendPluginRecord(){}`,
    );
    seed(dir, "@deepseek-ai/dsh-session/lib/index.js", "export { isAppendSurfaceEvent };");
    seed(
      dir,
      "@deepseek-ai/dsh-api-settings-controller/lib/index.js",
      "class Model { catalog(){} }",
    );
    seed(dir, "@deepseek-ai/dsh-client-ui-primitives/lib/client.js", '"data-modal-autofocus":true');
    outcome = await probeOutcomes(dir);
    for (const name of [
      "dsh-session 根入口",
      "seam appendPluginRecord",
      "seam Modal",
      "projects 模型目录",
    ])
      assert.equal(outcome(name), "FAIL", name);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("旧宿主的会话、模型目录、Modal 和工具管线保持可探测", async () => {
  const dir = makeSurface();
  try {
    seed(
      dir,
      "@deepseek-ai/dsh-session/lib/index.js",
      'class Store { constructor(ctx) {super(ctx,"sessions")} } export { appendPluginRecord, pluginRecordOf };',
    );
    seed(
      dir,
      "@deepseek-ai/dsh-api-session-controller/lib/index.js",
      'class Controller { constructor(ctx){super(ctx,"sessionController")} modelCatalog(){} }',
    );
    seed(
      dir,
      "@deepseek-ai/dsh-web-frontend/dist/assets/index-sha1234.js",
      'element.querySelector("[data-modal-autofocus]")',
    );
    seed(
      dir,
      "@deepseek-ai/dsh-tools/lib/pipeline.js",
      '"tools/execute","tools/result","tools/post-execute"',
    );
    const outcome = await probeOutcomes(dir);
    for (const name of [
      "service sessions",
      "seam appendPluginRecord",
      "projects 模型目录",
      "seam Modal",
      "tools/execute",
    ])
      assert.equal(outcome(name), "PASS", name);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("工具钩子只查入口引用的共享文件，顺序可变，缺少任意一项即失败", async () => {
  const dir = makeSurface();
  try {
    const lib = "@deepseek-ai/dsh-tools/lib/";
    seed(
      dir,
      `${lib}pipeline.js`,
      'import { t as ToolExecutionPipeline } from "./shared-aZ_3-K.js";',
    );
    const events = ['"tools/result"', '"tools/execute"', '"tools/post-execute"'];
    seed(dir, `${lib}shared-obsolete.js`, events.join(","));
    seed(dir, `${lib}shared-aZ_3-K.js`, events.join(","));
    assert.equal((await probeOutcomes(dir))("tools/execute"), "PASS");
    for (const missing of events) {
      seed(dir, `${lib}shared-aZ_3-K.js`, events.filter((x) => x !== missing).join(","));
      assert.equal((await probeOutcomes(dir))("tools/execute"), "FAIL");
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("0.4.0 客户端包拆分后 check 命中新路径，commandUi/inputTriggers 服务仍可探测", async () => {
  const dir = makeSurface();
  try {
    seed(
      dir,
      "@deepseek-ai/dsh-client-commands/lib/client.js",
      "class CommandUi { constructor(ctx) { super(ctx, `commandUi`); } decorate(decoration) {} }",
    );
    seed(
      dir,
      "@deepseek-ai/dsh-client-input-trigger/lib/client.js",
      "class InputTriggerService { constructor(ctx) { super(ctx, `inputTriggers`); } }",
    );
    seed(
      dir,
      "@deepseek-ai/dsh-client-ui-commands/lib/client.js",
      "function apply(ctx) { const command = new CommandUiRuntime(ctx); return command; }",
    );
    const outcome = await probeOutcomes(dir);
    for (const name of [
      "service commandUi",
      "service inputTriggers",
      "commandUi.decorate（/rewind",
      "seam commandUi.decorate(decoration)",
    ])
      assert.equal(outcome(name), "PASS", name);

    // 旧位置不再承载服务定义：只保留旧文件时必须 FAIL，防止探针退回旧路径。
    const old = makeSurface();
    try {
      seed(
        old,
        "@deepseek-ai/dsh-client-ui-commands/lib/client.js",
        "class CommandUi { constructor(ctx) { super(ctx, `commandUi`); } decorate(decoration) {} }",
      );
      const oldOutcome = await probeOutcomes(old);
      assert.equal(oldOutcome("service commandUi"), "FAIL");
      assert.equal(oldOutcome("commandUi.decorate（/rewind"), "FAIL");
    } finally {
      rmSync(old, { recursive: true, force: true });
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("workspace/session-stop 契约只认 sessionIds，旧单数载荷或缺少字段都必须 FAIL", async () => {
  const dir = makeSurface();
  const workspaceFile = "@deepseek-ai/dsh-workspace/lib/index.js";
  try {
    let outcome = await probeOutcomes(dir);
    for (const name of WORKSPACE_STOP_CHECK_PREFIXES) assert.equal(outcome(name), "PASS", name);

    // 0.3 的旧单数载荷：事件名还在也不能算通过（两处派发 + 四个监听器）。
    seed(
      dir,
      workspaceFile,
      'ctx.parallel("workspace/session-stop", { sessionId });\n' +
        'ctx.parallel("workspace/session-stop", { sessionId });',
    );
    for (const pkg of Object.keys(WORKSPACE_STOP_LISTENERS)) {
      seed(
        dir,
        `@deepseek-ai/${pkg}/lib/index.js`,
        'ctx.on("workspace/session-stop", ({ sessionId }) => stop(sessionId));',
      );
    }
    outcome = await probeOutcomes(dir);
    for (const name of WORKSPACE_STOP_CHECK_PREFIXES) {
      assert.equal(outcome(name), "FAIL", `${name}（旧单数载荷）`);
    }

    // 事件名还在但对象里没有 sessionIds / 监听器不读取它，也必须 FAIL。
    seed(
      dir,
      workspaceFile,
      'ctx.parallel("workspace/session-stop", { id: sessionId });\n' +
        'ctx.parallel("workspace/session-stop", { id: sessionId });',
    );
    for (const pkg of Object.keys(WORKSPACE_STOP_LISTENERS)) {
      seed(dir, `@deepseek-ai/${pkg}/lib/index.js`, 'ctx.on("workspace/session-stop", () => {});');
    }
    outcome = await probeOutcomes(dir);
    for (const name of WORKSPACE_STOP_CHECK_PREFIXES) {
      assert.equal(outcome(name), "FAIL", `${name}（缺 sessionIds）`);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("workspace/session-stop 全部派发点都要 sessionIds：混合新旧载荷或少一处派发都必须 FAIL", async () => {
  const dir = makeSurface();
  const workspaceFile = "@deepseek-ai/dsh-workspace/lib/index.js";
  const dispatch = "contract 派发 workspace/session-stop";
  try {
    assert.equal((await probeOutcomes(dir))(dispatch), "PASS");
    // 一处新、一处旧：不能因为 RegExp.test 命中第一处就放行。
    seed(
      dir,
      workspaceFile,
      'ctx.parallel("workspace/session-stop", { sessionIds });\n' +
        'ctx.parallel("workspace/session-stop", { sessionId });',
    );
    assert.equal((await probeOutcomes(dir))(dispatch), "FAIL", "混合新旧派发载荷");
    // 只有一处派发（少于 0.4 的归档停止 + 永久删除两处）。
    seed(dir, workspaceFile, 'ctx.parallel("workspace/session-stop", { sessionIds });');
    assert.equal((await probeOutcomes(dir))(dispatch), "FAIL", "派发点不足两处");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("workspace/session-stop 每个监听包缺失或回退单数时各自 FAIL", async () => {
  const dir = makeSurface();
  try {
    for (const [pkg, body] of Object.entries(WORKSPACE_STOP_LISTENERS)) {
      const file = `@deepseek-ai/${pkg}/lib/index.js`;
      const target = `contract 监听 ${pkg} workspace/session-stop`;
      // 回退为 0.3 的单数 sessionId：只有该包 FAIL，其他监听包保持 PASS。
      seed(dir, file, 'ctx.on("workspace/session-stop", ({ sessionId }) => stop(sessionId));');
      let outcome = await probeOutcomes(dir);
      assert.equal(outcome(target), "FAIL", `${pkg} 回退 sessionId`);
      for (const other of Object.keys(WORKSPACE_STOP_LISTENERS)) {
        if (other !== pkg) {
          assert.equal(
            outcome(`contract 监听 ${other} workspace/session-stop`),
            "PASS",
            `${pkg} 回退不应影响 ${other}`,
          );
        }
      }
      // 监听文件缺失也必须 FAIL（不能把缺文件当跳过）。
      rmSync(join(dir, file), { force: true });
      outcome = await probeOutcomes(dir);
      assert.equal(outcome(target), "FAIL", `${pkg} 监听文件缺失`);
      seed(dir, file, body);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
