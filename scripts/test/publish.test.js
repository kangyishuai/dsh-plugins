// @ts-check
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { REPO_ROOT } from "../lib/repo.mjs";
import { listPublishable, selectUnpublished } from "../publish.mjs";

const root = mkdtempSync(join(tmpdir(), "publish-test-"));
after(() => rmSync(root, { recursive: true, force: true }));

/** @param {string} dir @param {object} pkg */
function pkg(dir, pkg) {
  mkdirSync(join(root, "packages", dir), { recursive: true });
  writeFileSync(join(root, "packages", dir, "package.json"), JSON.stringify(pkg));
}

test("只挑出非 private、且 registry 上还没有的版本", async () => {
  pkg("a", { name: "@kangyishuai/dsh-a", version: "1.0.0" });
  pkg("b", { name: "@kangyishuai/dsh-b", version: "0.2.0" });
  pkg("c", { name: "@kangyishuai/dsh-c", version: "0.1.0", private: true });
  const targets = listPublishable(root);
  assert.deepEqual(
    targets.map((t) => t.name),
    ["@kangyishuai/dsh-a", "@kangyishuai/dsh-b"],
  );
  const onRegistry = new Set(["@kangyishuai/dsh-a@1.0.0"]);
  const pending = await selectUnpublished(targets, (n, v) => onRegistry.has(`${n}@${v}`));
  assert.deepEqual(pending, [{ dir: "b", name: "@kangyishuai/dsh-b", version: "0.2.0" }]);
});

/**
 * 跑真实 CLI 入口，模拟所有版本都已发布。子进程不继承凭据，PATH 中没有 npm 或 pnpm。
 * @param {{ output?: string, dryRun?: boolean, status?: number }} options
 */
function runPublish({ output, dryRun = false, status = 200 }) {
  const versions = Object.fromEntries(
    listPublishable(REPO_ROOT).map(({ version }) => [version, {}]),
  );
  const stub = `globalThis.fetch = async () => Response.json(${JSON.stringify({ versions })}, { status: ${status} });`;
  const args = [
    `--import=data:text/javascript,${encodeURIComponent(stub)}`,
    join(REPO_ROOT, "scripts", "publish.mjs"),
  ];
  if (dryRun) args.push("--dry-run");
  return spawnSync(process.execPath, args, {
    cwd: root,
    env: { PATH: root, GITHUB_ACTIONS: "true", CHANGESETS_OUTPUT: output },
    encoding: "utf8",
  });
}

test("没有待发布包时为 Changesets 创建空事件文件，已有记录原样保留", () => {
  const output = join(root, "changesets.ndjson");
  const first = runPublish({ output });
  assert.equal(first.status, 0, first.stderr);
  assert.equal(readFileSync(output, "utf8"), "");

  const event = '{"type":"git-tag","packageName":"example","tag":"example@1.0.0"}\n';
  writeFileSync(output, event);
  const again = runPublish({ output });
  assert.equal(again.status, 0, again.stderr);
  assert.equal(readFileSync(output, "utf8"), event);
});

test("预演不写输出，未指定 CHANGESETS_OUTPUT 也能正常退出", () => {
  const output = join(root, "dry-run.ndjson");
  const preview = runPublish({ output, dryRun: true });
  assert.equal(preview.status, 0, preview.stderr);
  assert.equal(existsSync(output), false);
  const standalone = runPublish({});
  assert.equal(standalone.status, 0, standalone.stderr);
});

test("registry 查询失败或输出无法写入时不能误报为正常空发布", () => {
  const output = join(root, "failed.ndjson");
  const failed = runPublish({ output, status: 503 });
  assert.equal(failed.status, 1);
  assert.match(failed.stderr, /HTTP 503/u);
  assert.equal(existsSync(output), false);
  const unwritable = runPublish({ output: root });
  assert.equal(unwritable.status, 1);
  assert.doesNotMatch(unwritable.stdout, /没有需要发布的包/u);
});
