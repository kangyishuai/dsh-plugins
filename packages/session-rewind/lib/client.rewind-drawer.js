// @ts-check
// client 半的**回溯抽屉数据层**（chunk）：抽屉/回收站/救援点/审计/prefs/健康检查的加载与动作
// （openDrawer / refreshDrawer / loadGhost / loadAudit / loadRescues / 三个确认动作 /
//  previewTrashClear / loadSettingsHealth / loadHealth / updatePrefs / retryPrefs …，601 行）。
//
// 为什么独立成文件（ADR 0030 Stage 6c，session-rewind 第三轮）：这些是 `apply()` 里成套的
// 「按 RPC 取数据 + patch 状态」逻辑，client 侧只通过 destructure 使用（**不需要转发包装**）。
// 方法：`createRewindDrawer(env)` → 返回函数表；env 在 apply 里组装一次。
window.__ModuleLoader__.load({
  id: "@kangyishuai/dsh-session-rewind/client.rewind-drawer.js",
  factory() {
    /**
     * 不依赖模块级工具（全部通过 env 注入），所以工厂不带 deps。
     * @returns {(env: Record<string, any>) => Record<string, Function>}
     */
    return function createRewindDrawer() {
      /**
       * @param {Record<string, any>} env apply() 里的局部量与回调
       * @returns {Record<string, Function>}
       */
      function buildRewindDrawer(env) {
        var bindingOf = env.bindingOf;
        var call = env.call;
        var createDrawerState = env.createDrawerState;
        var ctx = env.ctx;
        var EMPTY_ASYNC_STATUS = env.EMPTY_ASYNC_STATUS;
        var errorStateOf = env.errorStateOf;
        var fillComposer = env.fillComposer;
        var formatBytes = env.formatBytes;
        var ghostSearchTimer = env.ghostSearchTimer;
        var imageFileName = env.imageFileName;
        var lastPrefsPatch = env.lastPrefsPatch;
        var mediaExtensionOf = env.mediaExtensionOf;
        var mergeGhostCuts = env.mergeGhostCuts;
        var normalizeAuditEntries = env.normalizeAuditEntries;
        var normalizeGhost = env.normalizeGhost;
        var normalizeHealth = env.normalizeHealth;
        var normalizeRescueResult = env.normalizeRescueResult;
        var normalizeRescues = env.normalizeRescues;
        var normalizeTab = env.normalizeTab;
        var normalizeTrashImpact = env.normalizeTrashImpact;
        var normalizeTrashOps = env.normalizeTrashOps;
        var normalizeTrashResult = env.normalizeTrashResult;
        var openList = env.openList;
        var patch = env.patch;
        var patchDrawer = env.patchDrawer;
        var prefs = env.prefs;
        var prefsSavedTimer = env.prefsSavedTimer;
        var prefsStore = env.prefsStore;
        var safeGet = env.safeGet;
        var sanitizePrefs = env.sanitizePrefs;
        var seedCuts = env.seedCuts;
        var sessionSnapshotOf = env.sessionSnapshotOf;
        var SETTINGS_SAVE_TIMING = env.SETTINGS_SAVE_TIMING;
        var settingsHealthStore = env.settingsHealthStore;
        var settingsSaveStore = env.settingsSaveStore;
        var settingsSaveTimer = env.settingsSaveTimer;
        var showToastKey = env.showToastKey;
        var store = env.store;
        var trashPartialOf = env.trashPartialOf;
        var writePrefs = env.writePrefs;
        function openDrawer(/** @type {any} */ sessionId, /** @type {any} */ tab) {
          if (!sessionId) return;
          const nextTab = normalizeTab(tab);
          patch((/** @type {any} */ state) => {
            const current = state.drawer;
            const reuse =
              current && current.open === true && current.sessionId === sessionId ? current : null;
            const base = reuse || createDrawerState();
            return {
              mode: null,
              origin: null,
              drawer: Object.assign({}, base, {
                open: true,
                sessionId: sessionId,
                tab: nextTab,
              }),
            };
          });
          // 面板打开时宿主会话一定已就绪：顺手再种一次 cuts，修复冷启动时的可见性。
          seedCuts(sessionId);
          loadDrawerTab(sessionId, nextTab, false);
        }

        /** 面板里「选择消息回退」：关闭抽屉并打开候选列表（USIM-U2-10：抽屉会盖住行内 ↶）。 */
        function pickMessageFromDrawer() {
          const sessionId = store.getSnapshot().drawer?.sessionId;
          closeDrawer();
          if (typeof sessionId === "string" && sessionId !== "") openList(sessionId);
        }

        function closeDrawer() {
          patchDrawer(null, { open: false, sessionId: null });
          patchDrawer("rescues", {
            pendingId: null,
            executingId: null,
            trashPendingId: null,
            trashExecutingId: null,
            trashClearId: null,
            trashClearImpact: null,
            trashClearExecuting: false,
          });
        }

        function setDrawerTab(/** @type {any} */ tab) {
          const state = store.getSnapshot();
          const drawer = state.drawer;
          if (!drawer?.sessionId) return;
          const nextTab = normalizeTab(tab);
          patchDrawer(null, { tab: nextTab });
          loadDrawerTab(drawer.sessionId, nextTab, false);
        }

        function refreshDrawer() {
          const drawer = store.getSnapshot().drawer;
          if (!drawer?.open || !drawer.sessionId) return;
          loadDrawerTab(drawer.sessionId, drawer.tab, true);
        }

        /** 回溯成功后，抽屉正开着就刷新当前 tab。 */
        function refreshOpenDrawer(/** @type {any} */ sessionId) {
          const drawer = store.getSnapshot().drawer;
          if (drawer?.open !== true || drawer.sessionId !== sessionId) return;
          loadDrawerTab(sessionId, drawer.tab, true);
        }

        /** 按 tab 加载数据（force=false 时已有数据就只静默刷新）。 */
        function loadDrawerTab(
          /** @type {any} */ sessionId,
          /** @type {any} */ tab,
          /** @type {any} */ force,
        ) {
          if (tab === "ghost") loadGhost(sessionId, { reset: true, force: force });
          else if (tab === "audit") loadAudit(sessionId);
          else if (tab === "rescues") loadRescues(sessionId);
          else loadHealth(sessionId);
        }

        /** 已撤回内容（宿主 ghost RPC；q 交给宿主做包含匹配）。 */
        function loadGhost(/** @type {any} */ sessionId, /** @type {any} */ options) {
          const reset = options?.reset !== false;
          const drawer = store.getSnapshot().drawer;
          const previous = drawer?.ghost ? drawer.ghost : { q: "", nextCursor: null };
          const query = options && typeof options.q === "string" ? options.q : previous.q;
          const cursor = reset ? null : previous.nextCursor;
          if (!reset && (cursor === null || cursor === undefined)) return;
          patchDrawer(
            "ghost",
            reset ? { loading: true, loadingOlder: false } : { loadingOlder: true },
          );
          /** @type {any} */
          const request = { sessionId: sessionId, limit: 200 };
          if (typeof cursor === "number") request.cursor = cursor;
          if (query) request.q = query;
          call("ghost", request)
            .then((/** @type {any} */ value) => {
              const page = normalizeGhost(value);
              patchDrawer("ghost", (/** @type {any} */ state) => ({
                loading: false,
                loadingOlder: false,
                errorKey: null,
                errorParams: null,
                cuts: reset ? page.cuts : mergeGhostCuts(state.cuts, page.cuts),
                nextCursor: page.nextCursor,
                q: query,
              }));
            })
            .catch((/** @type {any} */ error) => {
              const failure = errorStateOf(error);
              patchDrawer(
                "ghost",
                Object.assign({}, failure, { loading: false, loadingOlder: false }),
              );
            });
        }

        /** 已撤回搜索框：防抖后按 q 重新拉第一页。 */
        function searchGhost(/** @type {any} */ value) {
          const sessionId = store.getSnapshot().drawer?.sessionId;
          const query = typeof value === "string" ? value : "";
          patchDrawer("ghost", { q: query });
          if (ghostSearchTimer !== null) clearTimeout(ghostSearchTimer);
          ghostSearchTimer = setTimeout(() => {
            ghostSearchTimer = null;
            if (sessionId) loadGhost(sessionId, { reset: true, q: query });
          }, 300);
        }

        function loadOlderGhost() {
          const drawer = store.getSnapshot().drawer;
          if (!drawer?.sessionId || !drawer.ghost) return;
          if (drawer.ghost.loading || drawer.ghost.loadingOlder) return;
          if (drawer.ghost.nextCursor === null || drawer.ghost.nextCursor === undefined) return;
          loadGhost(drawer.sessionId, { reset: false, q: drawer.ghost.q });
        }

        /** 回溯记录（audit RPC，倒序）。 */
        function loadAudit(/** @type {any} */ sessionId) {
          patchDrawer("audit", { loading: true });
          call("audit", { sessionId: sessionId, limit: 50 })
            .then((/** @type {any} */ value) => {
              patchDrawer("audit", {
                ...EMPTY_ASYNC_STATUS,
                entries: normalizeAuditEntries(value),
              });
            })
            .catch((/** @type {any} */ error) => {
              patchDrawer("audit", Object.assign({}, errorStateOf(error), { loading: false }));
            });
        }

        /** 展开/收起一条审计记录的路径清单。 */
        function toggleAuditPaths(/** @type {any} */ id) {
          patchDrawer("audit", (/** @type {any} */ state) => {
            /** @type {any} */
            const expanded = Object.assign({}, state.expanded);
            if (expanded[id] === true) delete expanded[id];
            else expanded[id] = true;
            return { expanded: expanded };
          });
        }

        /** 恢复点 tab 数据：救援点 + 回收站（AUD-REW-08）。 */
        function loadRescues(/** @type {any} */ sessionId) {
          patchDrawer("rescues", { loading: true });
          patchDrawer("rescues", (/** @type {any} */ state) => ({
            trash: Object.assign({}, state.trash, { loading: true }),
          }));
          call("rescues", { sessionId: sessionId })
            .then((/** @type {any} */ value) => {
              patchDrawer("rescues", {
                ...EMPTY_ASYNC_STATUS,
                list: normalizeRescues(value),
              });
            })
            .catch((/** @type {any} */ error) => {
              patchDrawer("rescues", Object.assign({}, errorStateOf(error), { loading: false }));
            });
          call("trash", { sessionId: sessionId })
            .then((/** @type {any} */ value) => {
              patchDrawer("rescues", () => ({
                trash: {
                  ...EMPTY_ASYNC_STATUS,
                  list: normalizeTrashOps(value),
                },
              }));
            })
            .catch((/** @type {any} */ error) => {
              const failure = errorStateOf(error);
              patchDrawer("rescues", (/** @type {any} */ state) => ({
                trash: Object.assign({}, state.trash, failure, { loading: false }),
              }));
            });
        }

        function setPendingRescue(/** @type {any} */ id) {
          patchDrawer("rescues", { pendingId: typeof id === "string" ? id : null });
        }

        function cancelRescue() {
          patchDrawer("rescues", { pendingId: null });
        }

        /** 二次确认后恢复救援点（安全由宿主负责：先另存新救援点再写回）。 */
        function confirmRescue() {
          const drawer = store.getSnapshot().drawer;
          const sessionId = drawer?.sessionId;
          const rescueId = drawer?.rescues?.pendingId ?? null;
          if (!sessionId || !rescueId) return;
          patchDrawer("rescues", { executingId: rescueId });
          call("restoreRescue", { sessionId: sessionId, rescueId: rescueId })
            .then((/** @type {any} */ value) => {
              const result = normalizeRescueResult(value);
              patchDrawer("rescues", { pendingId: null, executingId: null });
              if (result.failed.length > 0) {
                // 契约兜底：宿主若改成「部分失败也返回结果」，这里同样按真实数量提示。
                // 生产里 service 部分失败是抛 files-failed（见下面的 catch），走 catch 分支。
                showToastKey("toast.rescuePartial", {
                  restored: result.restored.length,
                  failed: result.failed.length,
                });
              } else {
                showToastKey("toast.rescueDone", { restored: result.restored.length });
              }
              loadRescues(sessionId);
              loadAudit(sessionId);
            })
            .catch((/** @type {any} */ error) => {
              const partial = trashPartialOf(error);
              if (partial !== null) {
                // 部分成功（复审 N3）：service 在部分文件恢复失败时抛 files-failed，完整结果放在
                // `error.details.files`（B1 修好后 details 已平铺可达）。与 confirmTrashRestore 同款：
                // 收起确认行、按真实数量提示、刷新救援点与审计列表，不要用通用错误盖掉「已恢复了几个」。
                patchDrawer("rescues", { pendingId: null, executingId: null });
                showToastKey("toast.rescuePartial", partial);
                loadRescues(sessionId);
                loadAudit(sessionId);
                return;
              }
              patchDrawer("rescues", { executingId: null });
              const failure = errorStateOf(error);
              showToastKey(failure.errorKey, failure.errorParams);
            });
        }

        /** 回收站：进入「恢复这一批」的二次确认。 */
        function setPendingTrashRestore(/** @type {any} */ id) {
          patchDrawer("rescues", {
            trashPendingId: typeof id === "string" ? id : null,
            trashClearId: null,
            trashClearImpact: null,
          });
        }

        function cancelTrashRestore() {
          patchDrawer("rescues", { trashPendingId: null });
        }

        /** 从回收站恢复（宿主先建 rescue-of-rescue，再写回）。 */
        function confirmTrashRestore() {
          const drawer = store.getSnapshot().drawer;
          const sessionId = drawer?.sessionId;
          const auditId = drawer?.rescues?.trashPendingId ?? null;
          if (!sessionId || !auditId) return;
          patchDrawer("rescues", { trashExecutingId: auditId });
          call("restoreTrash", { sessionId: sessionId, auditId: auditId })
            .then((/** @type {any} */ value) => {
              const result = normalizeTrashResult(value);
              patchDrawer("rescues", { trashPendingId: null, trashExecutingId: null });
              if (result.failed.length > 0) {
                showToastKey("toast.trashPartial", {
                  restored: result.restored.length,
                  failed: result.failed.length,
                });
              } else {
                showToastKey("toast.trashRestored", { restored: result.restored.length });
              }
              loadRescues(sessionId);
              loadAudit(sessionId);
            })
            .catch((/** @type {any} */ error) => {
              const partial = trashPartialOf(error);
              if (partial !== null) {
                // 部分成功：服务端已经把 restored/failed 放进 details；按真实数量提示并刷新，
                // 不要用通用错误盖掉「已恢复了几个」。
                patchDrawer("rescues", { trashPendingId: null, trashExecutingId: null });
                showToastKey("toast.trashPartial", partial);
                loadRescues(sessionId);
                loadAudit(sessionId);
                return;
              }
              patchDrawer("rescues", { trashExecutingId: null });
              const failure = errorStateOf(error);
              showToastKey(failure.errorKey, failure.errorParams);
            });
        }

        /** 清空回收站第一步：dry-run 拿影响面（ADR 0002：数量/字节/能否恢复）。 */
        function previewTrashClear(/** @type {any} */ id) {
          const sessionId = store.getSnapshot().drawer?.sessionId;
          if (!sessionId || typeof id !== "string") return;
          patchDrawer("rescues", {
            trashClearId: id,
            trashClearImpact: null,
            trashPendingId: null,
            trashClearExecuting: false,
          });
          call("clearTrash", { sessionId: sessionId, auditId: id, dryRun: true })
            .then((/** @type {any} */ value) => {
              const impact = normalizeTrashImpact(value);
              patchDrawer("rescues", (/** @type {any} */ state) =>
                state.trashClearId === id ? { trashClearImpact: impact } : {},
              );
            })
            .catch((/** @type {any} */ error) => {
              patchDrawer("rescues", {
                trashClearId: null,
                trashClearImpact: null,
                trashClearExecuting: false,
              });
              const failure = errorStateOf(error);
              showToastKey(failure.errorKey, failure.errorParams);
            });
        }

        function cancelTrashClear() {
          patchDrawer("rescues", {
            trashClearId: null,
            trashClearImpact: null,
            trashClearExecuting: false,
          });
        }

        /** 清空回收站第二步：确认后永久删除（审计由宿主写 `trash-clear`）。 */
        function confirmTrashClear() {
          const drawer = store.getSnapshot().drawer;
          const sessionId = drawer?.sessionId;
          const auditId = drawer?.rescues?.trashClearId ?? null;
          const impact = drawer?.rescues?.trashClearImpact ?? null;
          if (!sessionId || !auditId || !impact) return;
          patchDrawer("rescues", { trashClearExecuting: true });
          call("clearTrash", { sessionId: sessionId, auditId: auditId, dryRun: false })
            .then((/** @type {any} */ value) => {
              const cleared = normalizeTrashImpact(value);
              patchDrawer("rescues", {
                trashClearId: null,
                trashClearImpact: null,
                trashClearExecuting: false,
              });
              showToastKey("trash.clearDone", {
                n: cleared.files,
                bytes: formatBytes(cleared.bytes),
              });
              loadRescues(sessionId);
              loadAudit(sessionId);
            })
            .catch((/** @type {any} */ error) => {
              patchDrawer("rescues", { trashClearExecuting: false });
              const failure = errorStateOf(error);
              showToastKey(failure.errorKey, failure.errorParams);
              loadRescues(sessionId);
            });
        }

        /** 诊断（health RPC）。 */
        /** 设置分节里的诊断：不带 sessionId 走全局体检，结果写进 settingsHealthStore。 */
        function loadSettingsHealth() {
          settingsHealthStore.set({ loading: true, errorKey: null, errorParams: null, data: null });
          call("health", {})
            .then((/** @type {any} */ value) => {
              settingsHealthStore.set({
                ...EMPTY_ASYNC_STATUS,
                data: normalizeHealth(value),
              });
            })
            .catch((/** @type {any} */ error) => {
              const failure = errorStateOf(error);
              settingsHealthStore.set({
                loading: false,
                errorKey: failure.errorKey,
                errorParams: failure.errorParams,
                data: null,
              });
            });
        }

        function loadHealth(/** @type {any} */ sessionId) {
          const target = sessionId || store.getSnapshot().drawer?.sessionId;
          patchDrawer("settings", {
            health: { loading: true, errorKey: null, errorParams: null, data: null },
          });
          call("health", target ? { sessionId: target } : {})
            .then((/** @type {any} */ value) => {
              patchDrawer("settings", {
                health: {
                  ...EMPTY_ASYNC_STATUS,
                  data: normalizeHealth(value),
                },
              });
            })
            .catch((/** @type {any} */ error) => {
              const failure = errorStateOf(error);
              patchDrawer("settings", {
                health: {
                  loading: false,
                  errorKey: failure.errorKey,
                  errorParams: failure.errorParams,
                  data: null,
                },
              });
            });
        }

        /**
         * 设置分节保存状态：成功 → 短暂 saved 再回落 clean；失败 → error + 可重试。
         * @param {boolean} persisted
         */
        function markPrefsSaveResult(persisted) {
          if (settingsSaveTimer !== null) {
            clearTimeout(settingsSaveTimer);
            settingsSaveTimer = null;
          }
          if (persisted) {
            settingsSaveStore.set({ state: "saved", errorKey: null, retryable: false });
            settingsSaveTimer = setTimeout(() => {
              settingsSaveTimer = null;
              settingsSaveStore.set({ state: "clean", errorKey: null, retryable: false });
            }, SETTINGS_SAVE_TIMING.resetMs);
            return;
          }
          settingsSaveStore.set({
            state: "error",
            errorKey: "settings.saveFailedStorage",
            retryable: true,
          });
        }

        /** 设置项：写入 localStorage 并立刻生效。 */
        function updatePrefs(/** @type {any} */ partial) {
          lastPrefsPatch = partial;
          prefs = sanitizePrefs(Object.assign({}, prefs, partial));
          const persisted = writePrefs(prefs);
          prefsStore.set(prefs);
          patchDrawer("settings", { prefs: prefs, saved: true });
          if (prefsSavedTimer !== null) clearTimeout(prefsSavedTimer);
          prefsSavedTimer = setTimeout(() => {
            prefsSavedTimer = null;
            patchDrawer("settings", { saved: false });
          }, 2000);
          markPrefsSaveResult(persisted);
        }

        /** 重试最后一次没落盘的偏好改动（存储恢复后可用）。 */
        function retryPrefs() {
          if (lastPrefsPatch === null) return;
          updatePrefs(lastPrefsPatch);
        }

        /** 复制文本到剪贴板（best-effort）。 */
        function copyText(/** @type {any} */ text) {
          const value = typeof text === "string" ? text : "";
          let clipboard;
          try {
            clipboard = typeof navigator !== "undefined" ? navigator.clipboard : undefined;
          } catch (_error) {
            clipboard = undefined;
          }
          if (clipboard && typeof clipboard.writeText === "function") {
            Promise.resolve(clipboard.writeText(value))
              .then(() => showToastKey("toast.copied"))
              .catch(() => showToastKey("toast.copyFailed"));
            return;
          }
          showToastKey("toast.copyFailed");
        }

        /** 复制一条审计记录的 JSON。 */
        function copyJson(/** @type {any} */ entry) {
          let text;
          try {
            text = JSON.stringify(entry, null, 2);
          } catch (_error) {
            showToastKey("toast.copyFailed");
            return;
          }
          copyText(text);
        }

        /** 把一条已撤回的用户消息放回输入框（不恢复上下文）。 */
        function refillGhostItem(/** @type {any} */ item) {
          const sessionId = store.getSnapshot().drawer?.sessionId;
          if (!sessionId || !item || item.kind !== "user") return;
          const outcome = fillComposer(sessionId, item.text || "");
          if (outcome === "draft") showToastKey("toast.refillDraft");
          else if (outcome === "none") showToastKey("toast.refillNoComposer");
          else showToastKey("toast.refilled");
        }

        /**
         * 图片回填：把 rewind 响应 target.images 里的持久附件放回 composer。
         * best-effort：任何一步失败只跳过图片，绝不影响已经完成的回溯。
         * @param {any} sessionId 会话 id
         * @param {any} images normalizeImages 的产物
         */
        function restoreImages(/** @type {any} */ sessionId, /** @type {any} */ images) {
          const refs = Array.isArray(images) ? images : [];
          if (refs.length === 0) return Promise.resolve(undefined);
          const conversation = safeGet(ctx, "conversation");
          const binding = bindingOf(sessionId);
          const session = binding?.session;
          let scope;
          try {
            scope =
              ctx.sessions && typeof ctx.sessions.scope === "function"
                ? ctx.sessions.scope(sessionId)
                : undefined;
          } catch (_error) {
            scope = undefined;
          }
          if (
            !session ||
            typeof session.readAttachment !== "function" ||
            !conversation ||
            !conversation.input ||
            typeof conversation.input.for !== "function" ||
            typeof conversation.createDrafts !== "function" ||
            scope === undefined
          ) {
            return Promise.resolve(undefined);
          }
          /** @type {File[]} */
          const files = [];
          let chain = Promise.resolve();
          for (let index = 0; index < refs.length; index += 1) {
            const ref = refs[index];
            chain = chain.then(() => {
              if (!mediaExtensionOf(ref.mediaType)) return undefined;
              if (!(ref.bytes > 0) || !(ref.width > 0) || !(ref.height > 0)) {
                return undefined;
              }
              /** @type {any} */
              const request = {
                attachmentId: ref.attachmentId,
                mediaType: ref.mediaType,
                bytes: ref.bytes,
                width: ref.width,
                height: ref.height,
              };
              if (ref.name) request.name = ref.name;
              return Promise.resolve(session.readAttachment(request))
                .then((/** @type {any} */ result) => {
                  if (result?.ok !== true || !result?.value?.data) {
                    return undefined;
                  }
                  try {
                    files.push(
                      new File([result.value.data], imageFileName(ref, index), {
                        type: ref.mediaType,
                      }),
                    );
                  } catch (_error) {
                    /* 单张图片失败不影响其它 */
                  }
                  return undefined;
                })
                .catch(() => undefined);
            });
          }
          return chain
            .then(() => {
              if (files.length === 0) return undefined;
              try {
                const snapshot = sessionSnapshotOf(sessionId);
                const uploadImages =
                  !snapshot || snapshot.subagent === null || snapshot.subagent === undefined;
                const drafts = conversation.createDrafts(sessionId, files, uploadImages);
                const facade = conversation.input.for(scope);
                const admitted =
                  typeof facade.addAttachments === "function"
                    ? facade.addAttachments(drafts.map((/** @type {any} */ draft) => draft.id))
                    : false;
                if (
                  admitted === false &&
                  typeof conversation.releaseDraftAttachments === "function"
                ) {
                  conversation.releaseDraftAttachments(drafts);
                }
              } catch (_error) {
                /* 图片回填失败只影响图片 */
              }
              return undefined;
            })
            .catch(() => undefined);
        }

        /** 拉一次宿主 cuts 作为可见性兜底（静默失败）。 */
        /**
         * 把「这个会话刚回溯过」广播给同源其它视图（多标签/多窗口一致性）。
         * localStorage 的 storage 事件只在**其它** document 触发，不会回环到自己。
         * @param {any} sessionId
         * @param {any} summary
         */
        return {
          openDrawer,
          pickMessageFromDrawer,
          closeDrawer,
          setDrawerTab,
          refreshDrawer,
          refreshOpenDrawer,
          loadDrawerTab,
          loadGhost,
          searchGhost,
          loadOlderGhost,
          loadAudit,
          toggleAuditPaths,
          loadRescues,
          setPendingRescue,
          cancelRescue,
          confirmRescue,
          setPendingTrashRestore,
          cancelTrashRestore,
          confirmTrashRestore,
          previewTrashClear,
          cancelTrashClear,
          confirmTrashClear,
          loadSettingsHealth,
          loadHealth,
          markPrefsSaveResult,
          updatePrefs,
          retryPrefs,
          copyText,
          copyJson,
          refillGhostItem,
          restoreImages,
        };
      }

      return buildRewindDrawer;
    };
  },
});
