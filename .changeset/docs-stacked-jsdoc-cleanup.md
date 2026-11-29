---
"@kangyishuai/dsh-projects": patch
"@kangyishuai/dsh-casefile": patch
"@kangyishuai/dsh-session-delete": patch
"@kangyishuai/dsh-session-rewind": patch
---

纯注释整理（无行为变化）：清掉 29 处**堆叠 JSDoc**（一段注释结束紧接另一段），
其中多数是方法被搬走后留下的「真孤儿」——文档描述的方法已不在原处，形成「文档说 A、代码是 B」。
处理方式：真孤儿删除、叙事+签名两段式合并、params-only 孤儿删除；另把两条真约束
（`#` 私有方法在 Cordis Proxy 下会抛、`gh` 必须能传 cwd）并入正确的文档位置。
