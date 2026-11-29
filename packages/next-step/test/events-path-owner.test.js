// @ts-check
// 契约：**事件文件的路径与滚动知识只住在 `lib/events.js`**。
//
// 为什么：滚动（`events.jsonl` → `events.jsonl.1`）是 events.js 的业务，但 `service.report()`
// 曾经自己 `join(dir, "events.jsonl.1")` 去拼历史文件路径——改名规则一变，report 就会静默少读
// 一段历史（报表数字变小，且不报错）。这条测试把「路径拼装只许出现在 events.js」钉住。
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { eventsPathOf, eventsRolledPathOf, readAllEventsText } from "../lib/events.js";

const here = dirname(fileURLToPath(import.meta.url));
const libDir = join(here, "..", "lib");

test("events.js 拥有滚动路径（eventsPathOf + '.1'）", () => {
  assert.equal(eventsRolledPathOf("/data"), `${eventsPathOf("/data")}.1`);
});

test("readAllEventsText 把「历史 + 当前」都读进来（缺失文件按空串跳过）", async () => {
  const files = new Map([
    ["/data/next-step/events.jsonl.1", "old\n"],
    ["/data/next-step/events.jsonl", "new\n"],
  ]);
  const text = await readAllEventsText("/data", {
    readFile: async (path) => {
      const found = files.get(path);
      if (found === undefined) throw new Error("ENOENT");
      return found;
    },
  });
  assert.equal(text, "old\n\nnew\n");
  // 一个文件都不存在时不该抛（首次运行）
  assert.equal(
    await readAllEventsText("/empty", {
      readFile: async () => {
        throw new Error("ENOENT");
      },
    }),
    "",
  );
});

test("其它模块不许自己拼 events.jsonl.1", () => {
  const offenders = [];
  for (const name of readdirSync(libDir)) {
    if (!name.endsWith(".js") || name === "events.js" || name === "client.js") continue;
    const source = readFileSync(join(libDir, name), "utf8");
    if (/"events\.jsonl\.1"/u.test(source) || /(EVENTS_FILE\s*\+\s*"\.1")/u.test(source)) {
      offenders.push(name);
    }
  }
  assert.deepEqual(
    offenders,
    [],
    "滚动路径请用 events.js 的 eventsRolledPathOf / readAllEventsText",
  );
});
