#!/usr/bin/env node
// @ts-check
// 用法：
//   node scripts/client-chunk-extract.mjs --plugin advisor --from asString --to AdvisorToast --plan
//   node scripts/client-chunk-extract.mjs --plugin advisor --names normalizeCandidates,clampInt --plan
//   node scripts/client-chunk-extract.mjs --plugin advisor --from asString --to AdvisorToast \
//     --chunk client.advisor-model.js --factory createAdvisorModel --deps ADVICE_SEVERITIES
//
// 作用：**只读**地给出一次 chunk 提取计划 —— 哪些函数可以搬、哪些因为副作用必须留、
// 一共多少行、以及 client 侧应该替换成什么样的「运行时解析函数表」。
//
// 为什么只读：真正的文件改写要以 `node --check` + tsc 迭代为闭环（见 ADR 0030「新增一个 chunk 的
// 标准动作」）。把搜索与判定做成可测的函数（scripts/lib/client-chunk-extract.mjs），
// 把改写留给人和 PR diff —— 避免一个命令静默改半个仓库。
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { planExtraction, readSource, renderClientFacade } from "./lib/client-chunk-extract.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

/**
 * @param {string[]} argv
 * @param {string} name
 * @returns {string | undefined}
 */
const flag = (argv, name) => {
  const index = argv.indexOf(`--${name}`);
  return index >= 0 ? argv[index + 1] : undefined;
};

const argv = process.argv.slice(2);
const plugin = flag(argv, "plugin");
if (!plugin) {
  console.error("必须给 --plugin <包名>（packages/<包名>/lib/client.js）");
  process.exit(2);
}
/** consumer indent：apply() 内层是 6，模块级是 4。 */
const indent = Number(flag(argv, "indent") ?? 4);
const from = flag(argv, "from");
const to = flag(argv, "to");
const namesFlag = flag(argv, "names");
const chunkFile = flag(argv, "chunk");
const factoryName = flag(argv, "factory");
const depsFlag = flag(argv, "deps");

const clientPath = join(ROOT, "packages", plugin, "lib", "client.js");
const source = readSource(clientPath);

const plan = planExtraction({
  source,
  indent,
  names: namesFlag ? namesFlag.split(",").map((name) => name.trim()) : undefined,
  from,
  to,
});

if (plan.error !== null) {
  console.error(`计划失败：${plan.error}`);
  process.exit(2);
}

console.log(`# ${plugin} / client.js（缩进 ${indent}）${from ? `区间 ${from} → ${to}` : ""}`);
console.log(`# 可搬 ${plan.move.length} 个函数，共 ${plan.totalLines} 行`);
for (const item of plan.move) console.log(`  搬 ${item.name}（${item.lines} 行）`);
if (plan.skip.length > 0) {
  console.log(`# 必须留下 ${plan.skip.length} 个函数（命中副作用）：`);
  for (const item of plan.skip) console.log(`  留 ${item.name}（${item.sideEffects.join(", ")}）`);
}

if (chunkFile && factoryName) {
  console.log(`\n# chunk：lib/${chunkFile}`);
  console.log(`# factory：${factoryName}()`);
  console.log(
    `# 建议 deps：${depsFlag ? depsFlag.split(",").join(", ") : "（用 tsc 报错驱动：先不声明，让 Cannot find name 列出来）"}`,
  );
  console.log("\n# client 侧接线（运行时解析，避免 apply 时 destructure 固化 stub）：");
  console.log(
    renderClientFacade(
      plan.move.map((item) => item.name),
      `ensure${factoryName.replace(/^create/u, "")}`,
      indent + 2,
    ),
  );
  console.log("\n# 之后的自检闭环：");
  console.log("  1) node --check packages/" + plugin + "/lib/" + chunkFile);
  console.log(
    "  2) pnpm typecheck（用 scripts/lib/client-chunk-extract.mjs 的 splitTscDiagnostics 分类修复）",
  );
  console.log("  3) node --test packages/" + plugin + "/test/*.test.js");
  console.log("  4) pnpm probe:client-chunk --plugin " + plugin);
  console.log("  5) 真机：pnpm smoke:" + plugin, "（或 gate:" + plugin + "）");
}
