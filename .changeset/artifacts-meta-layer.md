---
"@kangyishuai/dsh-artifacts": patch
---

内部整理（无行为变化）：工件元数据的**纯函数层**（类型/扩展名/MIME 判定、meta 规整、字节统计、
归属、筛选、写入载荷解码，共 19 个函数）从 `store.js` 搬进 `lib/artifact-meta.js`，
只依赖零依赖内核 `artifact-types.js`。`store.js` 1,068 → 647 行，只留有状态部分（写队列、版本抢占、
原子发布、回收站）；对外导出面不变，调用方零改动。
