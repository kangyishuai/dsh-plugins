// @ts-check
import assert from "node:assert/strict";
import { test } from "node:test";
import { buildRefs, removeAllRefs } from "../lib/refs.js";

test("removeAllRefs：先 detach 宿主内存再删投影缓存，宿主回写不会把缓存复活", async () => {
  const sessionId = "session-projcache-detach-race";
  const liveEntries = new Map([[sessionId, { id: sessionId }]]);
  const cacheRecords = new Map([[sessionId, { identity: {}, rows: {} }]]);
  /** @type {string[]} */
  const events = [];
  let chain = Promise.resolve();

  /** 模拟 storageDomain.table("sessions") 的 FIFO 写入队列。 */
  const table = {
    get: (/** @type {string} */ id) => cacheRecords.get(id),
    put: (/** @type {string} */ id, /** @type {any} */ value) => {
      events.push("put");
      const result = chain.then(() => {
        cacheRecords.set(id, value);
      });
      chain = result.then(
        () => {},
        () => {},
      );
      return result;
    },
    delete: (/** @type {string} */ id) => {
      events.push("delete");
      const result = chain.then(() => cacheRecords.delete(id));
      chain = result.then(
        () => {},
        () => {},
      );
      return result;
    },
  };

  const caps = {
    checks: {
      "workspace.unarchive": false,
      "workspace.pin": false,
      "workspace.list": false,
      "storage.domain": true,
      "sessions.detach": true,
    },
    services: {
      workspace: undefined,
      storageDomain: {
        get: (/** @type {string} */ name) =>
          name === "session_projcache"
            ? {
                table: (/** @type {string} */ tableName) =>
                  tableName === "sessions" ? table : undefined,
              }
            : undefined,
      },
      sessions: {
        store: liveEntries,
        get: (/** @type {string} */ id) => liveEntries.get(id),
        detachEntered: (/** @type {{ id: string }} */ entry) => {
          events.push("detach");
          liveEntries.delete(entry.id);
          // 宿主的 session/disposed 监听（dsh-session-projection-cache）在 detach 内同步启动
          // flushSoft → table.put()，把刚删掉的会话缓存重新入队；这里要在同步路径中模拟。
          void table.put(entry.id, { identity: {}, rows: {} }).catch(() => {});
        },
      },
      agents: { store: new Map() },
    },
  };

  const refs = buildRefs(/** @type {any} */ (caps), { warn() {} }, {});
  const removed = await removeAllRefs(refs, sessionId, {});
  await chain;

  const byId = Object.fromEntries(removed.map((item) => [item.id, item]));
  assert.equal(byId["host-memory"].status, "ok");
  assert.equal(byId["projection-cache"].status, "ok");
  assert.equal(liveEntries.has(sessionId), false);
  assert.equal(
    cacheRecords.has(sessionId),
    false,
    `投影缓存在 detach 回写后仍存在；写入顺序：${events.join(" → ")}`,
  );
  assert.ok(
    events.indexOf("put") < events.lastIndexOf("delete"),
    `回写必须先于清理进入 FIFO 队列；实际顺序：${events.join(" → ")}`,
  );
});
