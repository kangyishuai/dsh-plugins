// @ts-check
// 用临时目录跑一遍「脚手架 → 校验」，保证模板本身永远能通过 check。
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { checkRepo } from "../check-plugins.mjs";
import { scaffold } from "../new-plugin.mjs";

const root = mkdtempSync(join(tmpdir(), "dsh-plugins-test-"));
mkdirSync(join(root, "packages"));
after(() => rmSync(root, { recursive: true, force: true }));

test("模板生成的插件能通过全部检查", () => {
  const dir = scaffold({ root, name: "hello-world", description: "Hello" });
  const pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
  assert.equal(pkg.name, "@kangyishuai/dsh-hello-world");
  assert.equal(pkg.repository.directory, "packages/hello-world");
  assert.match(readFileSync(join(dir, "locale/zh.json"), "utf8"), /"helloWorld"/);
  assert.doesNotMatch(readFileSync(join(dir, "lib/client.js"), "utf8"), /__NAME__/);
  // README 的标题/描述占位必须是生成器支持的写法（`__X__` 或 Markdown 粗体 `**X**`——
  // `__NAME__` 在 Markdown 里就是粗体语法，biome 会把它规范化成 `**NAME**`，所以生成器
  // 两种都认）。2026-11-28 复审 N1：旧版只替换 `__X__`，新插件 README 首行会原样留 `**NAME**`。
  for (const readme of ["README.md", "README.zh-CN.md"]) {
    const text = readFileSync(join(dir, readme), "utf8");
    assert.doesNotMatch(
      text,
      /\*\*NAME\*\*|\*\*DESCRIPTION\*\*/,
      `${readme} 不能残留 markdown 粗体占位 **NAME** / **DESCRIPTION**`,
    );
    assert.doesNotMatch(
      text,
      /__(?:NAME|DESCRIPTION|TITLE|CAMEL)__/,
      `${readme} 不能残留 __X__ 占位`,
    );
    assert.match(text, /^# @kangyishuai\/dsh-hello-world$/mu, `${readme} 的 H1 应是生成后的包名`);
    assert.match(text, /^> Hello$/mu, `${readme} 的引用行应是生成后的描述`);
  }
  // 桌面冒烟骨架必须复用共享 CDP helper（第 243 轮把 8 份 connect/ensureReady 收敛到
  // scripts/lib/desktop-cdp.mjs）。模板若还内联一份，新插件一生成就重新引入重复，
  // 而 repo 级守卫只扫生成的 scripts/ 下的成品，模板本身扫不到。
  const templateSource = readFileSync(
    join(
      dirname(fileURLToPath(import.meta.url)),
      "..",
      "..",
      "templates",
      "plugin-desktop-smoke",
      "smoke.js",
    ),
    "utf8",
  );
  for (const [source, label] of [
    [templateSource, "模板"],
    [readFileSync(join(root, "scripts", "smoke-hello-world-desktop.mjs"), "utf8"), "生成产物"],
  ]) {
    assert.match(
      source,
      /from ".\/lib\/desktop-cdp\.mjs"/u,
      `${label}必须 import ./lib/desktop-cdp.mjs`,
    );
    assert.doesNotMatch(source, /async function connect\(/u, `${label}不许内联 CDP connect`);
    assert.match(source, /connectDesktopCdp\(port\)/u, `${label}必须用 connectDesktopCdp(port)`);
  }
  assert.deepEqual(checkRepo(root), []);
});

test("模板产物自带插件身份三件套，不依赖 0.0.0 豁免", () => {
  const repoRoot = mkdtempSync(join(tmpdir(), "dsh-plugins-identity-template-"));
  try {
    mkdirSync(join(repoRoot, "packages"));
    const dir = scaffold({ root: repoRoot, name: "hello-world", description: "Hello" });

    // package.json：顶层 icon、files 白名单、locale 通配导出
    const pkgPath = join(dir, "package.json");
    const pkg = JSON.parse(readFileSync(pkgPath, "utf8"));
    assert.equal(pkg.icon, "icon.svg");
    assert.ok(pkg.files.includes("icon.svg"), "files 必须带上 icon.svg");
    assert.equal(pkg.exports["./locale/*.json"], "./locale/*.json");

    // locale 根 meta：英文是 sentence-case 占位，中文是独立的「待替换」占位。
    // 两种语言分别断言：如果 zh 复用英文，中文界面的「已安装」仍会显示英文描述。
    /** @param {string} lang */
    const locale = (lang) => JSON.parse(readFileSync(join(dir, `locale/${lang}.json`), "utf8"));
    const en = locale("en");
    const zh = locale("zh");
    assert.equal(en.meta.title, "Hello world");
    assert.equal(en.meta.description, "Hello");
    assert.equal(zh.meta.title, "插件标题（待替换）");
    assert.equal(zh.meta.description, "一句话说明这个插件做什么（待替换）");
    assert.notEqual(zh.meta.description, en.meta.description, "zh 不能直接复用英文描述");

    // 图标：宿主可解码的 36×36 SVG，只含 artwork 允许的自包含几何
    const icon = readFileSync(join(dir, "icon.svg"), "utf8");
    assert.match(icon, /<svg[^>]*width="36"[^>]*height="36"[^>]*viewBox="0 0 36 36"/u);
    for (const tag of ["text", "script", "style", "image", "foreignObject"]) {
      assert.doesNotMatch(icon, new RegExp(`<${tag}[\\s/>]`, "u"), `icon 不应含 <${tag}>`);
    }

    // 把版本抬离 0.0.0 并登记索引源，让 identityEnforced 真正生效：
    // 证明模板产物本身就能过强制检查，而不是靠 0.0.0 门闩放行。
    pkg.version = "1.0.0";
    writeFileSync(pkgPath, `${JSON.stringify(pkg, null, 2)}\n`);
    mkdirSync(join(repoRoot, "scripts"), { recursive: true });
    writeFileSync(
      join(repoRoot, "scripts/index-meta.json"),
      JSON.stringify(
        {
          title: { en: "Test index", zh: "测试索引" },
          description: { en: "Test index.", zh: "测试索引。" },
          categories: { tools: { title: { en: "Tools", zh: "工具" } } },
          plugins: {
            "@kangyishuai/dsh-hello-world": {
              category: "tools",
              title: { en: "Hello world", zh: zh.meta.title },
              descriptionZh: zh.meta.description,
            },
          },
        },
        null,
        2,
      ),
    );
    assert.deepEqual(checkRepo(repoRoot), []);

    // 反证：删掉模板的 meta 后同一条强制检查确实报错，证明上面的全绿不是空转。
    delete zh.meta;
    writeFileSync(join(dir, "locale/zh.json"), JSON.stringify(zh, null, 2));
    assert.match(
      checkRepo(repoRoot)
        .filter((issue) => issue.level === "error")
        .map((issue) => issue.message)
        .join("\n"),
      /locale\/zh\.json 缺少非空的 meta\.title/,
    );
  } finally {
    rmSync(repoRoot, { recursive: true, force: true });
  }
});

test("拒绝非法名与 dsh- 前缀", () => {
  assert.throws(() => scaffold({ root, name: "Bad_Name" }), /kebab-case/);
  assert.throws(() => scaffold({ root, name: "dsh-foo" }), /dsh-/);
  assert.throws(() => scaffold({ root, name: "hello-world" }), /已存在/);
});

test("能发现 locale 不一致、宿主依赖和重复 cordis id", () => {
  const dir = scaffold({ root, name: "broken" });
  writeFileSync(join(dir, "locale/en.json"), JSON.stringify({ broken: { other: "x" } }));
  const pkgPath = join(dir, "package.json");
  const pkg = JSON.parse(readFileSync(pkgPath, "utf8"));
  pkg.peerDependencies = { "@deepseek-ai/dsh-core": "*" };
  delete pkg.publishConfig;
  writeFileSync(pkgPath, JSON.stringify(pkg));
  writeFileSync(
    join(dir, "cordis.patch.yml"),
    "- insert:\n    - id: hello-world\n      name: '@kangyishuai/dsh-broken'\n",
  );

  const messages = checkRepo(root)
    .filter((i) => i.level === "error")
    .map((i) => `${i.plugin}: ${i.message}`)
    .join("\n");
  assert.match(messages, /locale\/en\.json 缺少 broken\.title/);
  assert.match(messages, /locale\/zh\.json 缺少 broken\.other/);
  assert.match(messages, /@deepseek-ai\/dsh-core/);
  assert.match(messages, /publishConfig\.access/);
  assert.match(messages, /hello-world: cordis id「hello-world」与 broken 重复/);
});

test("pnpm new 登记标签与 bug 报告，check 拦截无法匹配本插件的标签规则", () => {
  const repoRoot = mkdtempSync(join(tmpdir(), "dsh-plugins-register-"));
  try {
    mkdirSync(join(repoRoot, "packages"));
    mkdirSync(join(repoRoot, ".github", "ISSUE_TEMPLATE"), { recursive: true });
    const labelFile = join(repoRoot, ".github", "labeler.yml");
    writeFileSync(labelFile, '# 示例 "plugin:foo-bar"\n"area:ci":\n  - changed-files: []\n');
    writeFileSync(
      join(repoRoot, ".github", "ISSUE_TEMPLATE", "bug_report.yml"),
      "body:\n  - type: dropdown\n    attributes:\n      options:\n        - other\n",
    );
    scaffold({ root: repoRoot, name: "foo-bar" });
    const labeler = readFileSync(labelFile, "utf8");
    assert.match(
      labeler,
      /"plugin:foo-bar":\n {2}- changed-files:\n {6}- any-glob-to-any-file: "packages\/foo-bar\/\*\*"/,
    );
    const bug = readFileSync(join(repoRoot, ".github", "ISSUE_TEMPLATE", "bug_report.yml"), "utf8");
    assert.match(bug, / {8}- "@kangyishuai\/dsh-foo-bar"\n {8}- other/);
    assert.deepEqual(checkRepo(repoRoot), []);

    for (const broken of [
      "",
      labeler.replace(/^"plugin:foo-bar":/mu, '# "plugin:foo-bar":'),
      labeler.replace("  - changed-files:\n      - any-glob", "  - any-glob"),
      labeler.replace("      - any-glob", "      # - any-glob"),
      labeler.replace("packages/foo-bar/**", "packages/other/**"),
    ]) {
      assert.notEqual(broken, labeler);
      writeFileSync(labelFile, broken);
      assert.ok(
        checkRepo(repoRoot).some(
          (i) => i.level === "error" && i.plugin === "foo-bar" && i.message.includes("labeler.yml"),
        ),
        `未拦截失效的路径规则：\n${broken}`,
      );
    }
    mkdirSync(join(repoRoot, ".github", "workflows"));
    writeFileSync(join(repoRoot, ".github", "workflows", "pr-labeler.yml"), "name: PR labeler\n");
    rmSync(labelFile);
    assert.ok(
      checkRepo(repoRoot).some((i) => i.level === "error" && i.message.includes("labeler.yml")),
    );
  } finally {
    rmSync(repoRoot, { recursive: true, force: true });
  }
});

test("有 client 半却没有桌面端套件时 check 报错", () => {
  const repoRoot = mkdtempSync(join(tmpdir(), "dsh-plugins-desktop-rule-"));
  try {
    mkdirSync(join(repoRoot, "packages"));
    writeFileSync(join(repoRoot, "package.json"), JSON.stringify({ name: "repo", scripts: {} }));
    // 脚手架会同时生成桌面骨架，所以这里先删掉脚本登记与文件，模拟「有人漏做」
    const dir = scaffold({ root: repoRoot, name: "no-desktop", description: "x" });
    rmSync(join(repoRoot, "scripts", "smoke-no-desktop-desktop.mjs"), { force: true });
    const pkgPath = join(repoRoot, "package.json");
    const pkg = JSON.parse(readFileSync(pkgPath, "utf8"));
    delete pkg.scripts["smoke:no-desktop-desktop"];
    writeFileSync(pkgPath, JSON.stringify(pkg));

    const messages = checkRepo(repoRoot)
      .filter((i) => i.level === "error" && i.plugin === "no-desktop")
      .map((i) => i.message)
      .join("\n");
    assert.match(messages, /有 client 半，必须提供桌面端自动化测试/);
    assert.ok(
      readFileSync(join(dir, "package.json"), "utf8").includes('"dsh"'),
      "client 半标记应存在",
    );
  } finally {
    rmSync(repoRoot, { recursive: true, force: true });
  }
});

test("桌面端套件没打印 PASS/SKIP/FAIL 计数行时 check 报错", () => {
  const repoRoot = mkdtempSync(join(tmpdir(), "dsh-plugins-desktop-counts-"));
  try {
    mkdirSync(join(repoRoot, "packages"));
    writeFileSync(join(repoRoot, "package.json"), JSON.stringify({ name: "repo", scripts: {} }));
    scaffold({ root: repoRoot, name: "no-counts", description: "x" });
    // 覆盖成「有 --require、但不打印计数行」的版本：旧门禁会把它当绿
    writeFileSync(
      join(repoRoot, "scripts", "smoke-no-counts-desktop.mjs"),
      "// --require 有，但收尾没有计数行\nconsole.log('全部通过');\n",
    );
    const messages = checkRepo(repoRoot)
      .filter((i) => i.level === "error" && i.plugin === "no-counts")
      .map((i) => i.message)
      .join("\n");
    assert.match(messages, /没有打印 `N PASS \/ M SKIP \/ K FAIL` 计数行/);

    // 补上计数行后这条错误消失（其它规则不受影响）
    writeFileSync(
      join(repoRoot, "scripts", "smoke-no-counts-desktop.mjs"),
      "// --require\nconst checks = [];\nconsole.log(checks.length + ' PASS / 0 SKIP / 0 FAIL');\n",
    );
    const after = checkRepo(repoRoot)
      .filter((i) => i.level === "error" && i.plugin === "no-counts")
      .map((i) => i.message)
      .join("\n");
    assert.doesNotMatch(after, /计数行/);
  } finally {
    rmSync(repoRoot, { recursive: true, force: true });
  }
});

test("缺环境早退的 web 冒烟必须打印计数行（2026-11-28 静态规则，AUD-XCT-05）", () => {
  const repoRoot = mkdtempSync(join(tmpdir(), "dsh-plugins-smoke-early-exit-"));
  try {
    mkdirSync(join(repoRoot, "packages"));
    mkdirSync(join(repoRoot, "scripts"), { recursive: true });
    writeFileSync(join(repoRoot, "package.json"), JSON.stringify({ name: "repo", scripts: {} }));
    // 只有 dsh / ego-browser 早退、且早退分支没打印计数行的脚本：旧静态检查会放行
    writeFileSync(
      join(repoRoot, "scripts", "smoke-early-exit.mjs"),
      `const hasCommand = async (n) => n === "dsh";
const main = async () => {
  if (!(await hasCommand("dsh"))) return console.log("SKIP 未找到 dsh");
  console.log("1 PASS / 0 SKIP / 0 FAIL");
};
await main();
`,
    );
    let messages = checkRepo(repoRoot)
      .filter((i) => i.level === "error")
      .map((i) => i.message)
      .join("\n");
    assert.match(messages, /早退分支没有打印/);

    // 早退分支补上 `0 PASS / N SKIP / 0 FAIL` 后这条错误消失
    writeFileSync(
      join(repoRoot, "scripts", "smoke-early-exit.mjs"),
      `const hasCommand = async (n) => n === "dsh";
const main = async () => {
  if (!(await hasCommand("dsh"))) {
    console.log("SKIP 未找到 dsh");
    console.log("0 PASS / 1 SKIP / 0 FAIL");
    return;
  }
  console.log("1 PASS / 0 SKIP / 0 FAIL");
};
await main();
`,
    );
    messages = checkRepo(repoRoot)
      .filter((i) => i.level === "error")
      .map((i) => i.message)
      .join("\n");
    assert.doesNotMatch(messages, /早退分支没有打印/);
  } finally {
    rmSync(repoRoot, { recursive: true, force: true });
  }
});

test("settings.section 的 order 必须落在 90–96（并列在非 Wave 2 插件间算 error）", () => {
  const repoRoot = mkdtempSync(join(tmpdir(), "dsh-plugins-settings-order-"));
  try {
    mkdirSync(join(repoRoot, "packages"));
    writeFileSync(join(repoRoot, "package.json"), JSON.stringify({ name: "repo", scripts: {} }));
    const outOfRange = scaffold({ root: repoRoot, name: "out-of-range", description: "x" });
    writeFileSync(
      join(outOfRange, "lib", "client.js"),
      `window.__ModuleLoader__.load({ id: "@kangyishuai/dsh-out-of-range", factory: () => ({
  apply(ctx) {
    ctx.slots.inject("settings.section", () => ctx.slots.register({ name: "settings.section", order: 42 }, () => null));
  },
}) });
`,
    );
    const messages = checkRepo(repoRoot)
      .filter((i) => i.level === "error")
      .map((i) => i.message)
      .join("\n");
    assert.match(messages, /order=42 不在约定的 90–96/);
  } finally {
    rmSync(repoRoot, { recursive: true, force: true });
  }
});

test("settings.section 的 order 并列（含原 Wave 2 插件）一律算 error", () => {
  const repoRoot = mkdtempSync(join(tmpdir(), "dsh-plugins-settings-order-dup-"));
  try {
    mkdirSync(join(repoRoot, "packages"));
    writeFileSync(join(repoRoot, "package.json"), JSON.stringify({ name: "repo", scripts: {} }));
    const order = (name) =>
      `window.__ModuleLoader__.load({ id: "@kangyishuai/dsh-${name}", factory: () => ({
  apply(ctx) {
    ctx.slots.inject("settings.section", () => ctx.slots.register({ name: "settings.section", order: 93 }, () => null));
  },
}) });
`;
    for (const name of ["alpha", "beta"]) {
      const dir = scaffold({ root: repoRoot, name, description: "x" });
      writeFileSync(join(dir, "lib", "client.js"), order(name));
    }
    const messages = checkRepo(repoRoot)
      .filter((i) => i.level === "error")
      .map((i) => i.message)
      .join("\n");
    assert.match(messages, /order=93 被 alpha \/ beta 并列使用/);
  } finally {
    rmSync(repoRoot, { recursive: true, force: true });
  }
});

test("桌面端套件缺 --require 时 check 报错", () => {
  const repoRoot = mkdtempSync(join(tmpdir(), "dsh-plugins-desktop-require-"));
  try {
    mkdirSync(join(repoRoot, "packages"));
    writeFileSync(join(repoRoot, "package.json"), JSON.stringify({ name: "repo", scripts: {} }));
    scaffold({ root: repoRoot, name: "no-require", description: "x" });
    // 覆盖成不含 --require 的版本
    writeFileSync(
      join(repoRoot, "scripts", "smoke-no-require-desktop.mjs"),
      "// remote-debugging-port but no gate flag\nconsole.log('x');\n",
    );
    const messages = checkRepo(repoRoot)
      .filter((i) => i.level === "error" && i.plugin === "no-require")
      .map((i) => i.message)
      .join("\n");
    assert.match(messages, /必须支持 --require/);
  } finally {
    rmSync(repoRoot, { recursive: true, force: true });
  }
});
