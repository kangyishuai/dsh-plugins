---
"@kangyishuai/dsh-advisor": patch
---

收紧 advisor 的私有存储权限：在 POSIX 上，插件激活/构造时会创建或收紧 `<dataRoot>/advisor` 为 `0700`，并把已知数据文件（`usage.jsonl`、`usage.jsonl.1`、`advice.jsonl`、`decisions.jsonl`、`decisions.jsonl.1`、`budget.json`）及可识别的原子写临时残留收紧为 `0600`；`<dataRoot>/advisor.settings.json` 及其可识别临时残留收紧为 `0600`。迁移只改权限、不改内容；公共 `<dataRoot>` 本身绝不 chmod（仅缺失时按默认权限创建），未知顶层/`advisor/` 内未知条目（含未知符号链接）与硬链接不迁移，已知路径的符号链接/非目录/非普通文件 fail-closed 并只 warn、不阻断启动。每次私有读写都经过异步守卫：目录逐段 lstat 拒绝符号链接/非目录/越界并以 `0700` 创建缺失段，文件读写使用 `O_NOFOLLOW` 并按 fd 复查类型，写入/追加/原子写拒绝符号链接、非普通文件与 `nlink > 1` 硬链接；读取不安全路径抛稳定的 `AdvisorStorageError`（调用方按既有语义告警降级），缺失返回空。`appendPrivateJsonLine` 保留滚动语义（超过阈值 rename 到 `.1`，旋转失败继续往旧文件追加）并让滚动目标同样受守卫，滚动后的 `.1` 也为 `0600`。设置、账本、建议、预算池、决策日志与 `AdvisorService` 激活路径全部接入；`dataRoot` 由配置决定，`pluginDataDir` 不适用，必须使用专用数据根。这些模式保证只在 POSIX 上成立（Windows 跳过整组权限测试）。
