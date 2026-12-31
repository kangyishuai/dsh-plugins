// @ts-check
// 项目模板的**落盘**（从 service 抽出，纯文件系统行为，可单测）：
//  - `createProjectTemplateSync`：一键建项目模板（AGENTS.md 不写；只按 planTemplate 写 instructions.md）。
//    绑定用户目录时保留旧行为（instructions.md 仍写用户目录）；无目录项目才写插件根。
//  - `applyManagedTemplateSync`：补全受管 AGENTS.md 区块 + instructions.md；此路径的 instructions.md 始终在插件根。
//
// 两条路径都严格区分「绑定用户目录」与「无目录项目的插件私有目录」：
//  - 绑定用户目录：保持历史语义（只 mkdir + writeFileSync / existsSync / readFileSync），
//    绝不 chmod 用户目录，也不把用户目录当私有根校验；
//  - 无目录项目：写进插件私有根 `<dataRoot>/<projectId>/`，全部走 private-storage.js 守卫
//    （目录 0700、文件 0600、wx 独占、符号链接/硬链接 fail-closed）。`applyManagedTemplateSync`
//    的 instructions.md 落在插件根的 `<projectId>/instructions.md`（与读路径 project-files.js 同源）。

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { INSTRUCTIONS_FILE } from "./memory-layout.js";
import {
  assertPrivateReadableSync,
  createPrivateFileExclusiveSync,
  ensurePrivateDirSync,
  readPrivateFileSync,
  writePrivateFileSync,
} from "./private-storage.js";
import { mergeManagedBlock, planTemplate, renderManagedAgentsBlock } from "./template.js";

/**
 * 建项目时的一键模板（规格 §7.7.6）。失败照常抛给调用方（service 会记 template-failed 审计）。
 * @param {{ dataRoot: string, project: { id: string, dirs?: string[] } }} input
 * @returns {{ dir: string, base: string, plan: ReturnType<typeof planTemplate> }}
 */
export function createProjectTemplateSync(input) {
  const root = String(input.dataRoot);
  const project = input.project;
  const dirs = Array.isArray(project?.dirs) ? project.dirs : [];
  const hasDir = dirs.length > 0;
  // 无目录时写到插件数据根的项目内容目录（与 applyManagedTemplateSync 一致）；
  // 绑定目录时保持原语义（用户目录只 mkdir，不改权限）。
  const dir = hasDir ? String(dirs[0]) : join(root, String(project.id));
  if (hasDir) mkdirSync(dir, { recursive: true });
  else ensurePrivateDirSync(root, dir);
  const base = dir.replace(/\/+$/u, "");
  const agentsPath = `${base}/AGENTS.md`;
  const instructionsFile = `${base}/instructions.md`;
  const plan = planTemplate({
    dir,
    exists: {
      dirExists: hasDir ? existsSync(dir) : true,
      agentsMd: hasDir ? existsSync(agentsPath) : assertPrivateReadableSync(root, agentsPath),
      instructionsMd: hasDir
        ? existsSync(instructionsFile)
        : assertPrivateReadableSync(root, instructionsFile),
    },
  });
  for (const mkdir of plan.mkdirs) {
    if (hasDir) mkdirSync(mkdir, { recursive: true });
    else ensurePrivateDirSync(root, mkdir);
  }
  for (const file of plan.files) {
    if (hasDir) {
      mkdirSync(dirname(file.path), { recursive: true });
      writeFileSync(file.path, file.content, { flag: "wx" }); // 用户目录保持原语义
    } else {
      ensurePrivateDirSync(root, dirname(file.path));
      // O_CREAT|O_EXCL|O_NOFOLLOW + 0600：wx 语义，绝不覆盖/跟随已有文件或符号链接。
      createPrivateFileExclusiveSync(root, file.path, file.content);
    }
  }
  return { dir, base, plan };
}

/**
 * F5：补全项目模板——把受管区块合并进 AGENTS.md（幂等），并补齐 instructions.md。
 * 绑定用户目录时 AGENTS.md 保持原语义（用户内容受管块外不动，不 chmod 目录）；
 * 无目录项目 AGENTS.md 在插件私有根内，走守卫写 0600；instructions.md 始终在插件根。
 * @param {{ dataRoot: string, project: { id: string, name?: unknown, dirs?: string[], budget?: any }, instructions: string }} input
 * @returns {{ agentsPath: string, agentsCreated: boolean, agentsReplaced: boolean, instructionsCreated: boolean, block: string }}
 */
export function applyManagedTemplateSync(input) {
  const root = String(input.dataRoot);
  const project = input.project;
  const instructions = String(input.instructions);
  const dirs = Array.isArray(project?.dirs) ? project.dirs : [];
  const hasDir = dirs.length > 0;
  const dir = hasDir ? String(dirs[0]) : "";
  const base = hasDir ? dir.replace(/\/+$/u, "") : join(root, String(project.id));
  if (hasDir) mkdirSync(base, { recursive: true });
  else ensurePrivateDirSync(root, base);
  const agentsPath = join(base, "AGENTS.md");
  const block = renderManagedAgentsBlock({
    name: typeof project.name === "string" ? project.name : "",
    budget: project.budget,
  });
  const existing = hasDir
    ? existsSync(agentsPath)
      ? readFileSync(agentsPath, "utf8")
      : ""
    : (readPrivateFileSync(root, agentsPath) ?? "");
  const merged = mergeManagedBlock(existing, block);
  if (hasDir) writeFileSync(agentsPath, merged.text, { mode: 0o600 });
  else writePrivateFileSync(root, agentsPath, merged.text);
  // instructions.md 的**读路径**固定在数据根（project-files.js）；写进用户仓库等于
  // 模板永远读不到 + 往别人仓库丢未跟踪文件（审查实测）。AGENTS.md 仍写项目目录（受管块）。
  let instructionsCreated = false;
  ensurePrivateDirSync(root, dirname(instructions));
  // 不跟随符号链接：assertPrivateReadableSync 对 symlink/非普通文件 fail-closed。
  if (!assertPrivateReadableSync(root, instructions)) {
    const plan = planTemplate({
      dir: base,
      exists: { dirExists: true, agentsMd: false, instructionsMd: false },
    });
    const template = plan.files.find((file) => String(file.path).endsWith(INSTRUCTIONS_FILE));
    try {
      createPrivateFileExclusiveSync(root, instructions, template?.content ?? "");
      instructionsCreated = true;
    } catch (error) {
      // 只忽略并发创建导致的真实 EEXIST；符号链接/硬链接/其它失败照常抛出。
      if (/** @type {any} */ (error)?.code !== "EEXIST") throw error;
    }
  }
  return {
    agentsPath,
    agentsCreated: merged.created,
    agentsReplaced: merged.replaced,
    instructionsCreated,
    block,
  };
}
