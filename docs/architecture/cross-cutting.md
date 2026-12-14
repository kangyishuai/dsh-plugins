# 跨包横切概念：唯一规格

> 这份文档是**跨包公共概念的唯一权威来源**（Single Source of Truth）。

每个插件包都是独立发布的 npm 包，运行时零第三方依赖，因此同一段基础设施必须在每个包里各留一份。
这本来最容易漂：同一概念被抄成 N 份，各自「修一下」，语义就分叉了
（实测：数据根解析曾有 **8 份实现、4 种语义**，其中两种会返回相对路径）。

解决办法是**规范化副本 + 机器锁**：

1. 概念的行为规格和实现文本只写在这份文档里；
2. 每个包留一份**逐字节相同**的副本，用标记圈起来；
3. `scripts/check-architecture.mjs` 把副本和本文档的代码块逐字节比对；
4. 不一致就让 `pnpm verify` 失败，并列出所有需要更新的文件。

要改某个概念：**先改本文档的代码块，再一次性更新所有副本**。
不要在单个包里直接改副本——那正是分叉的起点。

被机器锁定的概念列在 [README](README.md#3-机器可执行的架构规则) 的规则表里。往这份文档加新概念时：

- 代码块用 `<!-- canonical:start <id> -->` / `<!-- canonical:end <id> -->` 包住；
  - 代码块必须**自包含**：host 半的块只依赖 `node:` 内置模块；client 半的块只依赖经典脚本合约
    （全局 `window` 与 factory 参数 `require`）；两者都不 import 任何模块；
- 代码块里不放包名、不放插件专属路径——那属于包自己的代码，放在标记块外面。

---

## data-root：数据根解析

所有插件的数据目录都从同一个数据根推导，优先级固定：

1. 插件配置 `dataRoot`（字符串，trim 后非空）；
2. 环境变量 `DSH_HOME`（trim 后非空）；
3. `~/.dsh`（用 `os.homedir()`，它比 `process.env.HOME` 更能兜住 Windows / 无 HOME 的进程）。

不变量：

- **永远返回绝对路径**（`resolve()`）。配置或环境变量给相对路径时按进程 CWD 解析，绝不原样返回——
  原样返回会让上层 `join()` 写出相对路径，文件落到进程当前目录（服务进程里表现为「设置好像没保存」）。
- **不创建目录**。创建由调用方负责，解析函数保持纯、可直接单测。
- **不读插件配置以外的东西**：不读宿主的 profile、不推导插件名。需要「插件自己的目录」的包，
  在标记块**外面**写 `join(resolveDataRoot(config), "<包名>")`，那是包自己的布局，不在本概念的锁定范围。
- 三处输入都可注入（`env` / `home`），单测不许碰真实 HOME。

副本位置：每个包的 `lib/paths.js`。**包内其他文件不允许再出现 `DSH_HOME` 或 `.dsh` 字面量**
（宿主的 profile 文件路径如 `~/.dsh/cordis.patch.yml` 属于「宿主目录」概念，不是数据根，见下文宿主目录一节）。

副本所在文件（每个包的 `lib/paths.js`）必须有这两个 import，锁定块只依赖它们：

```js
import { homedir } from "node:os";
import { resolve } from "node:path";
```

锁定块本身（下一个代码块，逐字节比对）：

<!-- canonical:start data-root -->

```js
/**
 * 数据根：config.dataRoot → $DSH_HOME → ~/.dsh。永远返回绝对路径，不创建目录。
 * @param {{ dataRoot?: unknown } | Record<string, unknown> | undefined} [config] 插件配置。
 * @param {NodeJS.ProcessEnv} [env] 环境变量（测试可注入）。
 * @param {string} [home] 用户主目录（测试可注入）。
 * @returns {string} 绝对路径。
 */
export function resolveDataRoot(config, env = process.env, home = homedir()) {
  const configured =
    config && typeof config === "object" && "dataRoot" in config ? config.dataRoot : undefined;
  if (typeof configured === "string" && configured.trim() !== "") return resolve(configured.trim());
  const fromEnv = typeof env?.DSH_HOME === "string" ? env.DSH_HOME.trim() : "";
  if (fromEnv !== "") return resolve(fromEnv);
  return resolve(home, ".dsh");
}
```

<!-- canonical:end data-root -->

**配置契约（ADR 0034）**：`dataRoot` 一律表示数据根，插件目录是 `<dataRoot>/<plugin>`；要直接指定插件目录用 `pluginDataDir`。`casefile` 的旧语义（`dataRoot` = 插件目录）**已立即移除**（不做检测/告警）：显式配置过的用户把值挪到 `pluginDataDir`。

## atomic-write：原子写文件

同一个文件被并发写时，最常见的两个 bug 都在这一层：**「读全文再覆盖」会丢数据**、
**固定 .tmp 名会互相截断**。历史上这条逻辑有 8 份实现、4 种策略，三个包在三次独立审计里
各自修了一遍同名的 bug（artifacts AUD-ARTIFACTS-02、btw AUD-BTW-05、casefile AUD-CASEFILE-07），
所以它符合 [ADR 0025](../adr/0025-shared-code-boundary.md) 的锁定门槛。

不变量：

- 临时文件与目标**同目录**（跨文件系统的 rename 不是原子的），名字带 pid + 进程内自增序号 + 随机后缀。
- 失败要清理临时文件，并且**不掩盖原始错误**。
- 目标文件只会是「旧内容」或「新内容」，不会有半截。
- 落盘前自动建父目录（调用方不必重复 mkdir）。
- 小 JSON 文件用 `writeJsonAtomic`（两空格缩进 + 结尾换行）；**大文件自己 `JSON.stringify`**
  后走 `writeFileAtomic`——缩进会把 2 MB 的文件放大 57%（projects 实测）。
- 同步版只给已有的同步写路径用（casefile 的 store、projects 的 save）；新代码不要引入同步 IO。
- **读-改-写**（设置、偏好、计数器）必须把「读 → 合并 → 写」整段放进 `serializeByPath(path, task)`：
  两个写者交错就会丢更新。单纯整份替换不需要排队——`writeFileAtomic` 本身是原子的。

副本位置：每个包的 `lib/fs-atomic.js`。**包内其他文件不允许出现 `.tmp` 字面量**（ARCH010）——
临时名的知识只属于这个模块；识别残留用 `isTempSibling()`，它会同时认历史命名的残骸。

<!-- canonical:start atomic-write -->

```js
/** 临时文件序号：同一进程内自增，保证同毫秒/同文件的两次写不会撞名。 */
let tempCounter = 0;

/** 每个路径的写队列尾巴（值总是已 settle 的 promise，不会把失败传给下一个）。 */
/** @type {Map<string, Promise<void>>} */
const TAILS = new Map();

/**
 * 同一个 path 上的任务按提交顺序串行执行（进程内 single-flight）。
 * 需要它的场景只有一种：**读-改-写**——先读旧值再写新值时，两个写者交错就会丢更新
 * （设置、偏好、计数器）。单纯整份替换不需要排队（`writeFileAtomic` 本身是原子的）。
 * 前一个任务失败不会阻塞后一个；失败照常传回各自的调用方。
 * @template T
 * @param {string} path
 * @param {() => Promise<T>} task
 * @returns {Promise<T>}
 */
export function serializeByPath(path, task) {
  const previous = TAILS.get(path) ?? Promise.resolve();
  const run = previous.then(task, task);
  /** @type {Promise<void>} */
  const tail = run.then(
    () => {},
    () => {},
  );
  TAILS.set(path, tail);
  void tail.then(() => {
    if (TAILS.get(path) === tail) TAILS.delete(path);
  });
  return run;
}

/**
 * 同目录唯一临时文件路径：`<file>.<pid>-<n>-<hex>.tmp`。
 * 必须与目标同目录——`rename` 只有同文件系统内才原子。对外不导出：临时名的知识只属于本模块，
 * 识别残留用 `isTempSibling()`。
 * @param {string} file
 * @returns {string}
 */
function tempSiblingPath(file) {
  tempCounter += 1;
  return `${file}.${process.pid}-${tempCounter}-${randomBytes(4).toString("hex")}.tmp`;
}

/**
 * 这个文件名是不是原子写留下的临时文件（崩溃在 rename 之前）。
 * 同时认历史命名的残骸（`<file>.tmp` 与 `<file>.tmp-<…>`），升级后老的也能被体检列出来。
 * @param {string} name
 * @returns {boolean}
 */
export function isTempSibling(name) {
  return name.endsWith(".tmp") || name.includes(".tmp-");
}

/**
 * 原子替换整份文件：先写同目录唯一临时文件，再 `rename`。
 * 崩溃最多留下一个临时文件；目标文件要么是旧内容、要么是新内容，不会有半截。
 * @param {string} file
 * @param {string | Uint8Array} data
 * @param {{ mode?: number, fs?: typeof nodeFs }} [options] `mode` 在 rename 前应用；
 *   `fs` 可注入（测试用，必须是 `node:fs/promises` 的形状）
 * @returns {Promise<void>}
 */
export async function writeFileAtomic(file, data, options = {}) {
  const io = options.fs ?? nodeFs;
  const temp = tempSiblingPath(file);
  await io.mkdir(dirname(file), { recursive: true });
  try {
    await io.writeFile(temp, data);
    if (typeof options.mode === "number") await io.chmod(temp, options.mode);
    await io.rename(temp, file);
  } catch (error) {
    // 清理失败不该掩盖原始错误；残留的临时文件可被 isTempSibling 识别。
    await io.rm(temp, { force: true }).catch(() => {});
    throw error;
  }
}

/**
 * `writeFileAtomic` 的同步版本（只给已有的同步写路径用，新代码不要引入同步 IO）。
 * @param {string} file
 * @param {string | Uint8Array} data
 * @param {{ mode?: number }} [options]
 * @returns {void}
 */
export function writeFileAtomicSync(file, data, options = {}) {
  const temp = tempSiblingPath(file);
  mkdirSync(dirname(file), { recursive: true });
  try {
    writeFileSync(temp, data);
    if (typeof options.mode === "number") chmodSync(temp, options.mode);
    renameSync(temp, file);
  } catch (error) {
    try {
      rmSync(temp, { force: true });
    } catch {
      // 同 async 版：清理失败不掩盖原始错误
    }
    throw error;
  }
}

/**
 * 原子写一份「整份替换」的小 JSON（设置、元数据、manifest）：两空格缩进 + 结尾换行。
 * 大文件（>100 KB 量级）自己 `JSON.stringify` 后走 `writeFileAtomic`——缩进会显著放大体积。
 * @param {string} file
 * @param {unknown} value
 * @param {{ mode?: number, fs?: typeof nodeFs }} [options]
 * @returns {Promise<void>}
 */
export function writeJsonAtomic(file, value, options = {}) {
  return writeFileAtomic(file, `${JSON.stringify(value, null, 2)}\n`, options);
}

/**
 * @param {string} file
 * @param {unknown} value
 * @param {{ mode?: number }} [options]
 * @returns {void}
 */
export function writeJsonAtomicSync(file, value, options = {}) {
  writeFileAtomicSync(file, `${JSON.stringify(value, null, 2)}\n`, options);
}
```

<!-- canonical:end atomic-write -->

## host-profile-dir：宿主配置目录

读宿主自己的文件（例如 `cordis.patch.yml`）时用 `join(homedir(), ".dsh")` 推导，
**不要**经过 `resolveDataRoot`：数据根可被用户改到别处，而宿主配置永远在它自己的目录下。
这类读取必须容错（文件不存在 = 没有该配置，不是错误）。

## local-date-key：本地日键

「一天」的业务口径是**本地时区**的自然日，不是 UTC 日。这个区别在 UTC+8 下每天 0–8 点会显形：
用 `toISOString().slice(0, 10)`（UTC）做日桶，当地凌晨的花费/用量会被算到前一天，
「每日限额」在早上八点才重置。

不变量：

- 输出**恰好** `YYYY-MM-DD`（月/日补零），取自本地时区的年/月/日。
- **不要**用 `toISOString()` 或其切片：那是 UTC。历史数据里已有 UTC 桶键的地方，
  另写一个「只用于读旧数据」的 `utcDateKey`，并在注释里写明它不参与新写入。
- 输入可传 `Date` 或时间戳；不传则取当前时间。非法输入由调用方决定怎么兜底
  （本函数不抛，`new Date(NaN)` 会得到 `NaN-NaN-NaN`，需要健壮性的调用方自己校验）。

副本位置：`packages/advisor/lib/day.js`、`packages/projects/lib/store.js`。

<!-- canonical:start local-date-key -->

```js
/**
 * 本地时区的 `YYYY-MM-DD` 日键（**唯一权威**：日桶、日限、周起点都按本地日算）。
 * 不要用 `toISOString().slice(0, 10)`——那是 UTC，UTC+8 下每天 0–8 点会被算到前一天。
 * @param {Date | number} [value]
 * @returns {string}
 */
export function localDateKey(value = Date.now()) {
  const date = value instanceof Date ? value : new Date(value);
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${date.getFullYear()}-${month}-${day}`;
}
```

<!-- canonical:end local-date-key -->

## locale-flatten：把嵌套文案表拍平成点号键

i18n 文案表在 JSON 里是嵌套的（`{"settings": {"budget": {"hint": "…"}}}`），而注册与查找都用点号键
（`settings.budget.hint`）。拍平规则必须完全一致，否则「某个键查不到、界面显示原始 key」。

不变量：

- 只收**字符串叶子**；`null` / 数字 / 布尔**丢弃**（文案表里出现非字符串是数据错误，不是值透传）；
- 对象递归下钻，路径用 `.` 连接；空 key 也照拼（不去重、不特殊处理）；
- 输入不是对象时返回空表（不抛）。

副本位置：`packages/advisor/lib/messages.js`、`packages/btw/lib/messages.js`。

<!-- canonical:start locale-flatten -->

```js
export function flattenMessages(table, prefix = "") {
  /** @type {Record<string, string>} */
  const out = {};
  if (table === null || typeof table !== "object") return out;
  for (const [key, value] of Object.entries(table)) {
    const path = prefix === "" ? key : `${prefix}.${key}`;
    if (typeof value === "string") out[path] = value;
    else if (value !== null && typeof value === "object") {
      Object.assign(out, flattenMessages(value, path));
    }
  }
  return out;
}
```

<!-- canonical:end locale-flatten -->

## message-text：取一条消息里的纯文本

同一条 `message` 里可能混着 text / reasoning / image / file 等块，而提示词、转写、阈值判断
都只要**文本块拼起来的纯文本**。这条规则一旦两处不一致，就会出现「同一个回答，面板显示 300 字、
阈值判断算成 0 字」。

不变量：

- 只收 `type === "text"` 且 `text` 是字符串的块；其它块一律忽略（不报错）；
- 拼接后 `trim()`（首尾空白不进提示词，也不参与长度阈值）；
- 输入没有 `content` 数组时返回空串。

副本位置：`packages/advisor/lib/transcript.js`、`packages/next-step/lib/prompt.js`。

<!-- canonical:start message-text -->

```js
export function textOf(message) {
  if (!message || !Array.isArray(message.content)) return "";
  let out = "";
  for (const block of message.content) {
    if (block && block.type === "text" && typeof block.text === "string") out += block.text;
  }
  return out.trim();
}
```

<!-- canonical:end message-text -->

## host-service-lookup：从宿主上下文取服务

插件拿宿主服务的方式有两种：`ctx.get(name)`（新写法）与 `ctx.<name>`（老写法/兼容属性）。
直接写 `ctx.llm` 会在宿主换实现时静默 `undefined`，而 `ctx.get()` 在旧宿主上不存在——
所以取服务必须**两条路都试**，且任何一侧抛错都退化成 `undefined`（让调用方走「服务不可用」分支，
而不是把异常抛到渲染路径上）。

不变量：

- 优先 `ctx.get(name)`（宿主正式 API）；
- 回落 `ctx[name]`（兼容属性）；
- **两侧都 try/catch**：宿主 getter 可能抛错（懒加载服务、权限校验），取不到就是 `undefined`；
- 不缓存、不做类型断言——服务可用性是宿主的事。

副本位置：`packages/advisor/lib/service.js`、`packages/next-step/lib/service.js`、
`packages/session-rewind/lib/service.js`。

<!-- canonical:start host-service-lookup -->

```js
function serviceOf(ctx, name) {
  try {
    if (typeof ctx?.get === "function") return ctx.get(name);
  } catch (_error) {
    return undefined;
  }
  try {
    return ctx?.[name];
  } catch (_error) {
    return undefined;
  }
}
```

<!-- canonical:end host-service-lookup -->

## session-records：会话插件记录的读写入口

advisor 与 next-step 都要读写会话记录。0.2.2 从会话包根导出读写函数，0.3.0 将它们移到会话存储包。
两个函数须来自同一模块。仅当根入口缺少完整能力时才加载存储包，旧宿主无需安装新包，加载异常原样上报。
模块导入由各包的 `service.js` 提供，投影复用同一个读取函数。

<!-- canonical:start session-records -->
```js
/**
 * @param {any} sessionApi
 * @param {() => Promise<any>} loadStore
 */
async function resolveSessionRecords(sessionApi, loadStore) {
  const complete = (/** @type {any} */ api) =>
    typeof api.appendPluginRecord === "function" && typeof api.pluginRecordOf === "function";
  if (complete(sessionApi)) return sessionApi;
  const store = await loadStore();
  if (!complete(store)) throw new Error("DSH session record API unavailable");
  return store;
}
```
<!-- canonical:end session-records -->

## 子会话识别（`subagent-session`）

宿主用**会话 header** 表达「这是一次子代理（subagent）会话」，而不是给一个布尔字段。两个插件都要判断它
（`next-step`：子会话不该出卡片/不该算进主对话；`session-rewind`：子会话的回退由父会话驱动），
判断依据是同一组宿主事实，因此锁成规范副本。

判据（任一成立即为子会话）：`header.origin === "subagent"`，或 `header.delegationDepth > 0`。
读不到 header 时一律当**普通会话**——宁可多算一次主对话，也不要因为形状变化把用户的主会话当成子会话。

<!-- canonical:start subagent-session -->

```js
function isSubagentSession(session) {
  const header = session?.header;
  if (!header || typeof header !== "object") return false;
  return (
    header.origin === "subagent" ||
    (typeof header.delegationDepth === "number" && header.delegationDepth > 0)
  );
}
```

<!-- canonical:end subagent-session -->

## client-chunk-loader：client 半的可选 chunk 装载

八个包的 client 半都按 [ADR 0030](../adr/0030-client-half-chunk-split.md) 把「首帧之外」的 UI / 纯函数
拆进 `lib/client.<name>.js`，由 `client.js` 用 `require.async` 按需取。这段装载协议以前每片 chunk 内联一份
（projects 里一度有 19 份、合计 495 行），失败语义已经漂移：有的包同步 catch 会**整份覆盖**
`window.__dshClientChunks`、有的包根本不记同步失败、`markChunkReady()` 的调用数量也不一致。
而真机 probe（`pnpm probe:client-chunk`）与 ADR 0030 都依赖 `window.__dshClientChunks` 的形状，
所以协议必须只有一份规格。client 半是 classic script、不能跨包 import，因此仍走「规范副本 + 机器锁」。

不变量：

- 每个 `client.js` 只有**一处** `require.async(`，就在本块里；新增 chunk 必须走 `loadClientChunk`，
  spec 必须是字面量（probe 用 `"./client.<name>.js"` 字面量判定「是否被请求过」）。
- 宿主不支持 `require.async` 时**静默降级**：不抛错、不写诊断——那是宿主版本差异，不是装载失败；
  装载块里的同步抛错（宿主 API 形状意外）才记为失败。
- 成功顺序固定：`onLoad(mod)`（存模块 / 惰性建实例）→ `__dshClientChunks[key] = true`。
  有就绪机制的包（advisor / projects / session-rewind）在 `onLoad` **末尾**调 `markChunkReady()`，
  保证「数据先就绪、再触发重渲染」；其余包的组件在用户打开时才渲染，不需要这个通知。
- 失败（then 拒绝或同步抛错）一律记 `String(error?.message || error).slice(0, 200)`，并**合并写**
  到 `window.__dshClientChunks`——不能整份替换，否则一个 chunk 失败会把其它 chunk 的装载状态抹掉。
- key 与真机 probe、`chunk-inventory.test.js` 使用同名判据；key 与文件名不一致时（`artifacts` 的
  `client.library.js` → `artifactsLibrary`，历史命名且 probe / 文档都在用）必须在守卫里显式登记。
- 本块跑在 factory 作用域内（4 空格缩进），而 Markdown 代码块会被格式化到 0 缩进：副本保留 4 空格，
  ARCH008 比对时按 `canonicalNesting` 登记值剥掉这层（副本乱重缩进会明确报错，不会静默放行）。

副本位置：8 个发布包的 `packages/<pkg>/lib/client.js`（`advisor` / `artifacts` / `btw` / `casefile` /
`next-step` / `projects` / `session-delete` / `session-rewind`），全部由 ARCH008 逐字节锁定。

<!-- canonical:start client-chunk-loader -->

```js
/**
 * 装载可选 client chunk（ADR 0030）：规格见 cross-cutting.md「client-chunk-loader」。
 * 成功 → onLoad → 记 `window.__dshClientChunks[key] = true`；失败合并写截断错误。
 * @param {string} key
 * @param {string} spec
 * @param {(mod: any) => void} [onLoad]
 * @returns {void}
 */
function loadClientChunk(key, spec, onLoad) {
  /** @param {boolean | string} value */
  const record = (value) => {
    /** @type {any} */ (window).__dshClientChunks = Object.assign(
      /** @type {any} */ (window).__dshClientChunks || {},
      { [key]: value },
    );
  };
  try {
    if (typeof require.async === "function") {
      require.async(spec).then(
        (mod) => {
          if (onLoad) onLoad(mod);
          record(true);
        },
        (error) => record(String(/** @type {any} */ (error)?.message || error).slice(0, 200)),
      );
    }
  } catch (error) {
    record(String(/** @type {any} */ (error)?.message || error).slice(0, 200));
  }
}
```

<!-- canonical:end client-chunk-loader -->


## client-chunk-ready：chunk 到达后的重渲染通知

ADR 0030 的 chunk 是**异步到货**的：包装组件在 chunk 未就绪时渲染 `null`（或安全兜底），
而 React 不会因为一个外部变量变化自己重渲染——装载成功后必须**主动通知一次**，否则界面会
永远停在 null。这条机制被真机咬过两次（设置分节 / 回溯抽屉空白，见 #453 / #469），
advisor / projects / session-rewind 三处各有一份实现，因此锁成规范副本。

不变量：

- 版本号 + 订阅者集合是**模块级**（factory 作用域）；有就绪机制的包在 `loadClientChunk` 的
  `onLoad` **末尾**调用一次 `markChunkReady()`（数据先就绪、再触发重渲染，见上一节）。
- `markChunkReady()` 只做两件事：版本号 +1、同步通知全部订阅者（不排队、不防抖、不异步）。
- `useChunkReady()` 必须是**包装组件渲染函数的第一行**（保证 hooks 顺序稳定）；内部用
  `React.useSyncExternalStore(subscribe, getSnapshot)`，订阅回调不得被 memo 缓存。
- 不用它的包不复制本块：只有「惰性包装在 chunk 未就绪时渲染 null」的包才需要 ready 通知。

副本位置：`packages/advisor/lib/client.js`、`packages/projects/lib/client.js`、
`packages/session-rewind/lib/client.js`（ARCH008 显式映射）。

<!-- canonical:start client-chunk-ready -->

```js
// chunk 就绪通知（规格见 cross-cutting.md「client-chunk-ready」）：chunk 到达后必须主动重渲染。
let chunkReadyVersion = 0;
const chunkReadyListeners = /** @type {Set<() => void>} */ (new Set());

function markChunkReady() {
  chunkReadyVersion += 1;
  for (const listener of chunkReadyListeners) listener();
}

/** 包装组件第一行调用：订阅「chunk 已就绪」，到达后触发重渲染。 */
function useChunkReady() {
  React.useSyncExternalStore(
    (/** @type {() => void} */ onChange) => {
      chunkReadyListeners.add(onChange);
      return () => chunkReadyListeners.delete(onChange);
    },
    () => chunkReadyVersion,
  );
}
```

<!-- canonical:end client-chunk-ready -->

## declare-remote：Typert Remote 声明写法

宿主网关只 claim **被导出类自身原型**上的 `declareRemote` 元数据（`docs/runtime/0.2.2-rc.5.md` §12.5/§12.6）：
漏一条 → 只有那个端点 404；包一层子类 → 全部 404。所以 8 个 `service.js` 各留一份**逐字节副本**，
由 ARCH008 锁定。改这里要先把 runtime 文档的结论同步，再改本块、最后同步 8 个副本
（`node scripts/check-architecture.mjs` 会列出未同步的文件）。

<!-- canonical:start declare-remote -->

```js
/**
 * 手工登记 Remote 方法；背景与 8 包逐字节副本见 cross-cutting.md「declare-remote」。
 * 由 ARCH008 锁定：网关只认导出类自身原型上的声明，漏一条该端点 404、包子类全部 404。
 */
function declareRemote(/** @type {Function} */ Proto, /** @type {string} */ method) {
  /** @type {Function[]} */
  const initializers = [];
  Remote(method)(void 0, {
    name: method,
    static: false,
    private: false,
    addInitializer(/** @type {Function} */ initializer) {
      initializers.push(initializer);
    },
  });
  if (initializers.length !== 1) {
    throw new Error(`cannot declare Remote method ${method} on ${Proto.name}`);
  }
  initializers[0].call(Object.create(Proto.prototype));
}
```

<!-- canonical:end declare-remote -->

## 待规范化（已知缺口）

2026-11-29 审计的结论（三个包 + rewind 的 trash/audit/原子写逐项对比）：

- **值得锁的原语**（纯函数、无状态，逐字节副本安全）：原子写（已完成，见上）、
  本地日键（已完成，见上）、审计记录字段规格、设置 schema 与迁移、进程内写串行化。
- **不值得锁的状态机**：trash 的「回收单位 / 身份键 / 恢复目标 / 崩溃模型 / 保留策略」在三个包里
  语义确实不同（会话目录 vs 工件目录 vs 文件集合；journal+refs vs 无 vs manifest+rescue；
  无保留策略 vs 无 vs 20 op / 30 天 / 1 GiB）。统一状态机会过拟合，且与 ARCH001（包隔离）冲突。
  trash 只**对齐不变量**：命名、entry meta schema、目标已存在时拒绝覆盖、未知条目保留并告警、
  purge 必须给影响面 + `dryRun`。
  > 2026-11-29 核实：`session-delete` 的 dry-run **不叫 `dryRun`，而是 `plan()` + 一次性 token**
  > （ADR 0002 的两步确认）。本轮补了「`plan()` 是只读预演：不动回收站/journal，也不改宿主状态」的
  > 断言（`test/operations.test.js`）。所以「缺 dryRun」是命名口径，不是能力缺口。
- 原子写落地后顺带修掉的缺陷：固定 `.tmp` 名并发互踩（session-delete 的 journal / receipts /
  preferences、next-step settings、projects store 的时间戳命名、advisor settings）、
  session-delete 回收站 meta 裸写留下的「有 data 无 meta」条目、只写不读的 `.history`。

| 概念           | 现状（已核实）                                                                                                                                                                                     | 要锁什么                                                                                                             | 顺序              |
| -------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- | ----------------- |
| 原子写文件     | 8 份实现 / 4 种策略 → **已收敛为 `atomic-write` 规范副本**（ARCH008 + ARCH010 防回流）                                                                                                             | 完成                                                                                                                 | C-2 ✅            |
| 进程内写串行化 | 4 套 → **已并入 `atomic-write` 规范块**（`serializeByPath`）；4 处「读-改-写」已串行化（advisor 设置、btw 设置、next-step 设置、session-delete 偏好）                                              | 完成；artifacts 的 per-id 锁与 casefile 的 `withLock` 是**键级**锁定（一个 JSON 聚合内多条记录），语义不同，暂不合并 | C-2b ✅           |
| 审计记录       | 3 种形状、3 种持久性（持久 JSONL / 仅 `ctx.logger` / 无上限无队列）。**先定「落盘还是 logger」**（产品决策 B-5）                                                                                   | 字段规格 + 脱敏 + 追加原子性                                                                                         | C-4（阻塞于 B-5） |
| 回收站         | 3 套语义不同（见上）；共享的只有 rename、拒绝覆盖、未知条目保留                                                                                                                                    | 只锁不变量清单，不锁实现                                                                                             | C-3               |
| 设置持久化     | **已完成**：`schemaVersion` 成为契约（每个「设置文件模块」必须声明版本，`scripts/test/settings-schema.test.js` 守），写串行化已并入 `atomic-write`                                                 | 完成                                                                                                                 | C-5 ✅            |
| 目录布局       | 数据根已锁（data-root）；本地日键已锁（local-date-key）。**插件目录名已全部单源**：6 个有私有目录的包都在 paths.js 导出 PLUGIN_DIR；scripts/test/test-conventions.test.js 禁止其它模块手拼该目录名 | 每包 paths.js 拥有自己的目录名（纯布局，不跨包锁）；已完成，见第 254 轮                                              | C-6 ✅            |

## 显示格式：字节数与 token 数（B-8，ADR 0032）

同一语义在 5 个包里各有一份副本（client 半是 classic script，不能跨包 import），但**行为只有一份规格**：
参考实现 `scripts/lib/format-canonical.mjs`，机器对账 `scripts/test/format-canonical.test.js`。

| 类型     | 规则                                                                                                                      | 示例                              |
| -------- | ------------------------------------------------------------------------------------------------------------------------- | --------------------------------- |
| 字节数   | 1024 进制，进档 `B / KB / MB / GB / TB`；<1024 取整；缩放后 <10 保留 1 位并去 `.0`、≥10 取整；999.5 进位；非法/≤0 → `0 B` | `1536 → 1.5 KB`、`1048576 → 1 MB` |
| token 数 | 1000 进制，进档 `K / M / B / T`；<1000 整数；缩放后 <100 保留 1 位并去 `.0`、≥100 取整；999.5 进位；负数/NaN → `0`        | `1234 → 1.2K`、`999999 → 1M`      |

改规格的步骤：改参考实现与样本表 → 同步所有副本（`format-canonical.test.js` 的 `COPIES` 表）→ 更新
[ADR 0032](../adr/0032-display-format-unification.md) 的示例。任何副本偏离都会让 `pnpm verify` 红。
