/**
 * DSH client 半（浏览器 classic script）的最小类型声明，手写。
 * 依据：DSH 桌面版 0.2.1-rc.5，见 docs/runtime/0.2.1-rc.5.md
 */
declare namespace DSH {
  /**
   * factory 收到的 `require`。
   *
   * `async(spec)` 是**包内动态 chunk** 的入口（`require.async("./client.<name>.js")`）：
   * 2026-11-30 在 0.2.2-rc.5 上真机验证过（btw / projects 各一次，见 runtime §24、ADR 0030）。
   * 其余成员（asset 等）未在本仓库运行期验证，先不声明。
   */
  interface ClientRequire {
    (id: string): any;
    async?: (spec: string) => Promise<any>;
  }

  interface SlotRegistration {
    id: string;
    order?: number;
    [key: string]: unknown;
  }

  interface ClientContext {
    slots: {
      inject(slot: string, factory: () => unknown): void;
      register(entry: SlotRegistration): unknown;
    };
    locale?: unknown;
    connection?: unknown;
    [service: string]: unknown;
  }

  /**
   * 注册面模块：主 client 半（`apply`/`inject`）与 chunk（任意导出对象）都走这个 load。
   * 所以工厂返回值放宽成 `unknown`——chunk 可以返回 `{ helper }` 这样的普通对象。
   */
  interface ClientModule {
    inject?: string[];
    apply?: (ctx: ClientContext) => void;
    [key: string]: unknown;
  }

  interface ModuleLoader {
    load(definition: { id: string; factory: (require: ClientRequire) => unknown }): void;
  }
}

interface Window {
  __ModuleLoader__: DSH.ModuleLoader;
  /** 诊断用：各 chunk 的装载结果（`{ interaction: true }` / 失败原因字符串）。见 ADR 0030。 */
  __dshClientChunks?: Record<string, unknown>;
}
