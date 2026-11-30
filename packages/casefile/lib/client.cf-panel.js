// @ts-check
// client 半的**案卷面板**（chunk）：`CasefilePanel`（证据 / 义务 / 自主性三区，1,030 行）。
//
// 为什么独立成文件（ADR 0030 Stage 5g，casefile）：它占 client.js 47%，且依赖只有 props 与
// 模块级纯函数（归一化 / 文案 / 影响面）。方法沿用 Stage 5a：工厂 + 依赖注入。
window.__ModuleLoader__.load({
  id: "@kangyishuai/dsh-casefile/client.cf-panel.js",
  factory() {
    /**
     * @param {Record<string, any>} deps 模块级工具（见 client.js 的调用点）
     * @returns {{ CasefilePanel: Function, CasefileIcon: Function }}
     */
    return function createCasefilePanel(deps) {
      var h = deps.h;
      var call = deps.call;
      var ClaimCard = deps.ClaimCard;
      var EmptyHint = deps.EmptyHint;
      var EvidenceCard = deps.EvidenceCard;
      var formatBytes = deps.formatBytes;
      var hasOverviewFacts = deps.hasOverviewFacts;
      var humanizeError = deps.humanizeError;
      var ObligationCard = deps.ObligationCard;
      var overviewLine = deps.overviewLine;
      var ProjectEmptyGuide = deps.ProjectEmptyGuide;
      var ProjectRow = deps.ProjectRow;
      var StyleOnce = deps.StyleOnce;
      var Tag = deps.Tag;
      var text = deps.text;
      var UnknownRow = deps.UnknownRow;
      var useCallback = deps.useCallback;
      var useEffect = deps.useEffect;
      var useRef = deps.useRef;
      var useState = deps.useState;
      var vocab = deps.vocab;
      /** @param {any} props */
      function CasefilePanel(props) {
        var ctx = props.api.ctx;
        var t = props.t;
        var projectsState = useState([]);
        var projects = projectsState[0];
        var setProjects = projectsState[1];
        var overviewState = useState(null);
        var overview = overviewState[0];
        var setOverview = overviewState[1];
        var detailState = useState(null);
        var detail = detailState[0];
        var setDetail = detailState[1];
        var errorState = useState("");
        var error = errorState[0];
        var setError = errorState[1];
        var loadingState = useState(false);
        var loading = loadingState[0];
        var setLoading = loadingState[1];
        var tabState = useState("evidence");
        var tab = tabState[0];
        var setTab = tabState[1];
        var formState = useState(false);
        var showForm = formState[0];
        var setShowForm = formState[1];
        var titleState = useState("");
        var title = titleState[0];
        var setTitle = titleState[1];
        var targetState = useState("");
        var target = targetState[0];
        var setTarget = targetState[1];
        var kindState = useState("binary");
        var kind = kindState[0];
        var setKind = kindState[1];
        var authState = useState("research");
        var auth = authState[0];
        var setAuth = authState[1];
        var busyState = useState(false);
        var busy = busyState[0];
        var setBusy = busyState[1];
        var showTrashState = useState(false);
        var showTrash = showTrashState[0];
        var setShowTrash = showTrashState[1];
        var trashState = useState(null);
        var trash = trashState[0];
        var setTrash = trashState[1];
        var trashBusyState = useState(false);
        var trashBusy = trashBusyState[0];
        var setTrashBusy = trashBusyState[1];
        var purgePreviewState = useState(null);
        var purgePreview = purgePreviewState[0];
        var setPurgePreview = purgePreviewState[1];
        // 新建表单：必填反馈（失焦或提交过才显示）+ 表单内错误（不顶掉全局错误）
        var titleTouchedState = useState(false);
        var titleTouched = titleTouchedState[0];
        var setTitleTouched = titleTouchedState[1];
        var submitAttemptedState = useState(false);
        var submitAttempted = submitAttemptedState[0];
        var setSubmitAttempted = submitAttemptedState[1];
        var formErrorState = useState("");
        var formError = formErrorState[0];
        var setFormError = formErrorState[1];
        // 危险操作：先 dry-run 拿影响面，再显式确认（ADR 0002）
        var dropPreviewState = useState(null);
        var dropPreview = dropPreviewState[0];
        var setDropPreview = dropPreviewState[1];
        var dropBusyState = useState(false);
        var dropBusy = dropBusyState[0];
        var setDropBusy = dropBusyState[1];
        // 危险操作的焦点契约（复审 A3 / plugin-conventions §7.4.2）：
        // - 展开「危险操作」时焦点进主按钮（入口本身只做 dry-run，不破坏数据）；
        // - 预览卡出现时焦点移到「取消」（安全项）——以前入口按钮被替换掉，焦点直接掉到 body；
        // - 取消收起后焦点还回入口，键盘/屏读用户不用从页面开头重新 Tab。
        var dropEntryRef = useRef(null);
        var dropCancelRef = useRef(null);
        var dropHadPreviewRef = useRef(false);
        useEffect(() => {
          if (dropPreview) {
            dropHadPreviewRef.current = true;
            if (dropCancelRef.current && typeof dropCancelRef.current.focus === "function") {
              dropCancelRef.current.focus();
            }
            return;
          }
          if (dropHadPreviewRef.current) {
            dropHadPreviewRef.current = false;
            if (dropEntryRef.current && typeof dropEntryRef.current.focus === "function") {
              dropEntryRef.current.focus();
            }
          }
        }, [dropPreview]);

        var titleInvalid = (titleTouched || submitAttempted) && title.trim() === "";

        var loadList = useCallback(() => {
          setLoading(true);
          return Promise.all([call(ctx, "listProjects"), call(ctx, "overview").catch(() => null)])
            .then((values) => {
              setProjects(values[0] || []);
              setOverview(values[1] || null);
              setError("");
            })
            .catch((/** @type {any} */ err) => {
              setError(humanizeError(err, t));
            })
            .finally(() => {
              setLoading(false);
            });
        }, [ctx]);

        var openProject = useCallback(
          (/** @type {string} */ id) => {
            setLoading(true);
            return call(ctx, "projectDetail", { projectId: id })
              .then((/** @type {any} */ value) => {
                setDetail(value);
                setDropPreview(null);
                setError("");
              })
              .catch((/** @type {any} */ err) => {
                setError(humanizeError(err, t));
              })
              .finally(() => {
                setLoading(false);
              });
          },
          [ctx],
        );

        useEffect(() => {
          loadList();
        }, [loadList]);

        // ---------- 回收站（ADR 0002：能查看 / 恢复 / 清空） ----------

        var loadTrash = useCallback(() => {
          setLoading(true);
          return call(ctx, "listTrash")
            .then((/** @type {any} */ value) => {
              setTrash(value || []);
              setError("");
            })
            .catch((/** @type {any} */ err) => {
              setError(humanizeError(err, t));
            })
            .finally(() => {
              setLoading(false);
            });
        }, [ctx]);

        var openTrash = () => {
          setShowTrash(true);
          setDetail(null);
          setPurgePreview(null);
          loadTrash();
        };

        var closeTrash = () => {
          setShowTrash(false);
          setPurgePreview(null);
          setTrash(null);
        };

        var restoreEntry = (/** @type {string} */ name) => {
          if (trashBusy) return;
          setTrashBusy(true);
          call(ctx, "restoreTrashEntry", { name: name })
            .then(() => {
              setPurgePreview(null);
              return loadTrash();
            })
            .then(() => loadList())
            .catch((/** @type {any} */ err) => {
              setError(humanizeError(err, t));
            })
            .finally(() => {
              setTrashBusy(false);
            });
        };

        var previewPurge = () => {
          if (trashBusy) return;
          setTrashBusy(true);
          call(ctx, "purgeTrash", { options: { dryRun: true } })
            .then((/** @type {any} */ value) => {
              setPurgePreview(value || null);
              setError("");
            })
            .catch((/** @type {any} */ err) => {
              setError(humanizeError(err, t));
            })
            .finally(() => {
              setTrashBusy(false);
            });
        };

        var confirmPurge = () => {
          if (trashBusy) return;
          setTrashBusy(true);
          call(ctx, "purgeTrash", { options: { confirm: true } })
            .then(() => {
              setPurgePreview(null);
              return loadTrash();
            })
            .catch((/** @type {any} */ err) => {
              setError(humanizeError(err, t));
            })
            .finally(() => {
              setTrashBusy(false);
            });
        };

        var create = () => {
          if (busy) return;
          // 必填校验失败必须有可见反馈（点「创建」不能像没反应）
          if (title.trim() === "") {
            setSubmitAttempted(true);
            return;
          }
          setFormError("");
          setBusy(true);
          call(ctx, "createProject", {
            input: {
              title: title,
              target: { kind: kind, ref: target || title },
              authTier: auth,
            },
          })
            .then((/** @type {any} */ project) => {
              setShowForm(false);
              setTitle("");
              setTarget("");
              setTitleTouched(false);
              setSubmitAttempted(false);
              setFormError("");
              return loadList().then(() => openProject(project.id));
            })
            .catch((/** @type {any} */ err) => {
              setFormError(text(t, "panel.createFailed", { reason: humanizeError(err, t) }));
            })
            .finally(() => {
              setBusy(false);
            });
        };

        var previewDrop = () => {
          if (dropBusy || !detail) return;
          setDropBusy(true);
          call(ctx, "dropProject", { projectId: detail.project.id, options: { dryRun: true } })
            .then((/** @type {any} */ value) => {
              setDropPreview(value || null);
              setError("");
            })
            .catch((/** @type {any} */ err) => {
              setError(humanizeError(err, t));
            })
            .finally(() => {
              setDropBusy(false);
            });
        };

        var confirmDrop = () => {
          if (dropBusy || !detail) return;
          setDropBusy(true);
          call(ctx, "dropProject", { projectId: detail.project.id, options: { confirm: true } })
            .then(() => {
              setDropPreview(null);
              setDetail(null);
              setShowTrash(true);
              setPurgePreview(null);
              return Promise.all([loadList(), loadTrash()]);
            })
            .catch((/** @type {any} */ err) => {
              setError(humanizeError(err, t));
            })
            .finally(() => {
              setDropBusy(false);
            });
        };

        var closeObligation = useCallback(
          (/** @type {string} */ id) => {
            if (!detail) return Promise.resolve();
            return call(ctx, "closeObligation", { projectId: detail.project.id, obligationId: id })
              .then(() => openProject(detail.project.id))
              .catch((/** @type {any} */ err) => {
                setError(humanizeError(err, t));
              });
          },
          [ctx, detail, openProject],
        );

        // 渲染期局部量统一声明在函数根（biome noInnerDeclarations）
        var body;
        var content;
        var stats;
        var claims;
        var evidence;
        var obligations;
        var unknowns;
        var openUnknowns;
        var builds;
        var checks;
        var tabs;
        if (showTrash) {
          body = h(
            "div",
            { className: "cf-body" },
            h(
              "div",
              { className: "cf-detail", "data-casefile-trash-view": "1" },
              h(
                "div",
                { style: { display: "flex", gap: 8, alignItems: "baseline", marginBottom: 8 } },
                h("h3", { style: { fontSize: 14, margin: 0 } }, text(t, "trash.title")),
                h("span", { className: "cf-grow" }),
                h(
                  "button",
                  { className: "cf-btn", "data-casefile-trash-back": "1", onClick: closeTrash },
                  text(t, "trash.back"),
                ),
              ),
              (trash || []).length === 0
                ? h(
                    "div",
                    { className: "cf-empty", "data-casefile-trash-empty": "1" },
                    text(t, "trash.empty"),
                  )
                : h(
                    "div",
                    null,
                    (trash || []).map((/** @type {any} */ entry) =>
                      h(
                        "div",
                        {
                          key: entry.name,
                          className: "cf-card",
                          "data-casefile-trash-row": entry.name,
                        },
                        h(
                          "div",
                          { className: "cf-row-text" },
                          h("div", { className: "cf-card-title" }, entry.title || entry.projectId),
                          h(
                            "div",
                            { className: "cf-row-meta" },
                            text(t, "trash.meta", {
                              id: entry.projectId,
                              files: entry.files,
                              bytes: formatBytes(entry.bytes),
                            }),
                          ),
                        ),
                        h(
                          "button",
                          {
                            className: "cf-btn",
                            "data-casefile-trash-restore": entry.name,
                            disabled: trashBusy,
                            onClick: () => {
                              restoreEntry(entry.name);
                            },
                          },
                          text(t, "trash.restore"),
                        ),
                      ),
                    ),
                    purgePreview
                      ? h(
                          "div",
                          { className: "cf-card", "data-casefile-trash-purge-preview": "1" },
                          h(
                            "div",
                            null,
                            text(t, "trash.purgePreview", {
                              count: purgePreview.count ?? 0,
                              bytes: formatBytes(purgePreview.bytes),
                              skipped: purgePreview.skipped ?? 0,
                            }),
                          ),
                          h(
                            "button",
                            {
                              className: "cf-btn cf-btn-primary",
                              "data-casefile-trash-purge-confirm": "1",
                              disabled: trashBusy,
                              onClick: confirmPurge,
                            },
                            text(t, "trash.purgeConfirm"),
                          ),
                          h(
                            "button",
                            {
                              className: "cf-btn",
                              disabled: trashBusy,
                              onClick: () => {
                                setPurgePreview(null);
                              },
                            },
                            text(t, "trash.cancel"),
                          ),
                        )
                      : h(
                          "button",
                          {
                            className: "cf-btn",
                            "data-casefile-trash-purge": "1",
                            disabled: trashBusy,
                            onClick: previewPurge,
                          },
                          text(t, "trash.purge"),
                        ),
                  ),
            ),
          );
        } else if (detail) {
          stats = detail.stats || {};
          claims = detail.claims || [];
          evidence = detail.evidence || [];
          obligations = detail.obligations || [];
          unknowns = detail.unknowns || [];
          openUnknowns = unknowns.filter((/** @type {any} */ item) => item.status !== "resolved");
          tabs = [
            ["evidence", text(t, "tab.evidence")],
            ["obligation", text(t, "tab.obligation")],
            ["run", text(t, "tab.run")],
          ];
          if (tab === "evidence") {
            content = h(
              "div",
              null,
              h(
                "div",
                { className: "cf-muted", style: { marginBottom: 8 } },
                text(t, "tab.evidence.count", {
                  evidence: evidence.length,
                  claims: claims.length,
                  selected: stats.selectedClaims || 0,
                }),
              ),
              h("h3", { style: { fontSize: 13, margin: "12px 0 8px" } }, text(t, "claims.title")),
              claims.length === 0
                ? h(EmptyHint, {
                    t: t,
                    kind: "claims",
                    human: text(t, "claims.empty"),
                    hint: text(t, "claims.emptyHint"),
                  })
                : claims.map((/** @type {any} */ claim) =>
                    h(ClaimCard, { key: claim.id, t: t, claim: claim }),
                  ),
              h("h3", { style: { fontSize: 13, margin: "16px 0 8px" } }, text(t, "evidence.title")),
              evidence.length === 0
                ? h(EmptyHint, {
                    t: t,
                    kind: "evidence",
                    human: text(t, "evidence.empty"),
                    hint: text(t, "evidence.emptyHint"),
                  })
                : evidence.map((/** @type {any} */ item) =>
                    h(EvidenceCard, { key: item.id, t: t, item: item }),
                  ),
            );
          } else if (tab === "obligation") {
            content = h(
              "div",
              null,
              h(
                "div",
                { className: "cf-muted", style: { marginBottom: 8 } },
                text(t, "tab.obligation.count", {
                  open: stats.openObligations || 0,
                  passed: stats.passedObligations || 0,
                  unknowns: openUnknowns.length,
                }),
              ),
              h(
                "h3",
                { style: { fontSize: 13, margin: "12px 0 8px" } },
                text(t, "obligation.title"),
              ),
              obligations.length === 0
                ? h(EmptyHint, {
                    t: t,
                    kind: "obligations",
                    human: text(t, "obligation.empty"),
                    hint: text(t, "obligation.emptyHint"),
                  })
                : obligations.map((/** @type {any} */ item) =>
                    h(ObligationCard, {
                      key: item.id,
                      t: t,
                      obligation: item,
                      onClose: closeObligation,
                    }),
                  ),
              h(
                "h3",
                { style: { fontSize: 13, margin: "16px 0 8px" } },
                text(t, "obligation.unknown"),
              ),
              openUnknowns.length === 0
                ? h(
                    "div",
                    { className: "cf-muted", "data-casefile-empty": "unknowns" },
                    text(t, "obligation.unknownEmpty"),
                  )
                : openUnknowns.map((/** @type {any} */ item) =>
                    h(UnknownRow, { key: item.id, t: t, unknown: item }),
                  ),
            );
          } else {
            builds = detail.builds || [];
            checks = detail.checks || [];
            content = h(
              "div",
              null,
              builds.length === 0
                ? null
                : h(
                    "div",
                    { className: "cf-muted", style: { marginBottom: 8 } },
                    `${text(t, "run.builds")} · ${builds.length}`,
                  ),
              builds.length === 0
                ? h(EmptyHint, {
                    t: t,
                    kind: "runs",
                    human: text(t, "run.empty"),
                    hint: text(t, "run.emptyHint"),
                  })
                : builds
                    .slice()
                    .sort(
                      (/** @type {any} */ a, /** @type {any} */ b) =>
                        (b.round || 0) - (a.round || 0),
                    )
                    .map((/** @type {any} */ build) =>
                      h(
                        "div",
                        { key: build.id, className: "cf-card", "data-casefile-build": build.id },
                        h(
                          "div",
                          {
                            style: {
                              display: "flex",
                              gap: 8,
                              alignItems: "baseline",
                              flexWrap: "wrap",
                            },
                          },
                          h(
                            Tag,
                            {
                              t: t,
                              tone:
                                build.status === "pass"
                                  ? "ok"
                                  : build.status === "fail"
                                    ? "err"
                                    : "warn",
                            },
                            vocab(t, "checkStatus", build.status),
                          ),
                          h("span", null, text(t, "run.round", { round: build.round })),
                          build.implementationDigest
                            ? h(
                                "span",
                                { className: "cf-muted", style: { fontSize: 11 } },
                                text(t, "run.digest") +
                                  " " +
                                  String(build.implementationDigest).slice(0, 12),
                              )
                            : null,
                        ),
                        h(
                          "div",
                          {
                            className: "cf-muted",
                            style: { fontSize: 11, marginTop: 4, wordBreak: "break-all" },
                          },
                          String(build.command || "").slice(0, 160),
                        ),
                      ),
                    ),
              h("h3", { style: { fontSize: 13, margin: "16px 0 8px" } }, text(t, "run.checks")),
              checks.length === 0
                ? h(
                    "div",
                    { className: "cf-muted", "data-casefile-empty": "checks" },
                    text(t, "run.noChecks"),
                  )
                : checks
                    .slice()
                    .reverse()
                    .map((/** @type {any} */ check) =>
                      h(
                        "div",
                        { key: check.id, className: "cf-kv", "data-casefile-check": check.id },
                        h(
                          Tag,
                          {
                            t: t,
                            tone:
                              check.verdict === "pass"
                                ? "ok"
                                : check.verdict === "fail"
                                  ? "err"
                                  : "warn",
                          },
                          vocab(t, "checkStatus", check.verdict),
                        ),
                        h(
                          "span",
                          null,
                          (check.checker || "?") +
                            " · " +
                            String(check.implementationDigest || "—").slice(0, 12),
                        ),
                      ),
                    ),
            );
          }
          body = h(
            "div",
            { className: "cf-body" },
            h(
              "div",
              { className: "cf-list" },
              h(
                "button",
                {
                  className: "cf-btn",
                  style: { marginBottom: 8 },
                  "data-casefile-back": "1",
                  onClick: () => {
                    setDetail(null);
                  },
                },
                text(t, "panel.back"),
              ),
              projects.map((/** @type {any} */ project) =>
                h(ProjectRow, {
                  key: project.id,
                  t: t,
                  project: project,
                  active: project.id === detail.project.id,
                  onClick: () => {
                    openProject(project.id);
                  },
                }),
              ),
            ),
            h(
              "div",
              { className: "cf-detail" },
              h(
                "div",
                { style: { display: "flex", gap: 8, alignItems: "baseline", marginBottom: 4 } },
                h("h3", { style: { fontSize: 14, margin: 0 } }, detail.project.title),
                h(
                  Tag,
                  { t: t },
                  vocab(t, "kind", detail.project.target ? detail.project.target.kind : "other"),
                ),
                h(Tag, { t: t, tone: "warn" }, text(t, `auth.${detail.project.authTier}`)),
                h(Tag, { t: t }, vocab(t, "scope", detail.project.scope)),
              ),
              h(
                "div",
                {
                  className: "cf-muted",
                  style: { fontSize: 11, marginBottom: 10, wordBreak: "break-all" },
                },
                detail.project.target ? detail.project.target.ref : "",
              ),
              h(
                "div",
                { className: "cf-tabs" },
                tabs.map((/** @type {any[]} */ pair) =>
                  h(
                    "button",
                    {
                      key: pair[0],
                      className: "cf-tab",
                      "data-casefile-tab": pair[0],
                      "data-active": tab === pair[0] ? "true" : "false",
                      onClick: () => {
                        setTab(pair[0]);
                      },
                    },
                    pair[1],
                  ),
                ),
              ),
              content,
              h(
                "details",
                {
                  className: "cf-danger",
                  "data-casefile-danger": "1",
                  onToggle: (/** @type {any} */ event) => {
                    // 展开时把焦点送到主按钮（§7.4.2）；收起不抢焦点。
                    if (event?.currentTarget?.open !== true) return;
                    if (typeof dropEntryRef.current?.focus === "function") {
                      dropEntryRef.current.focus();
                    }
                  },
                },
                h("summary", null, text(t, "danger.title")),
                h(
                  "p",
                  { className: "cf-muted", style: { fontSize: 11, margin: "8px 0 0" } },
                  text(t, "danger.dropHint"),
                ),
                dropPreview
                  ? h(
                      "div",
                      {
                        className: "cf-card",
                        "data-casefile-drop-preview": "1",
                        // 影响面是安全信息：出现即播报（以前没有任何 live region，屏读用户听不到）。
                        role: "alert",
                        "aria-live": "polite",
                        style: { marginTop: 8 },
                      },
                      h(
                        "div",
                        null,
                        text(t, "danger.dropPreview", {
                          id: detail.project.id,
                          files: dropPreview.files ?? 0,
                          bytes: formatBytes(dropPreview.bytes),
                        }),
                      ),
                      h(
                        "div",
                        { className: "cf-danger-row" },
                        h(
                          "button",
                          {
                            className: "cf-btn cf-btn-primary",
                            "data-casefile-drop-confirm": "1",
                            disabled: dropBusy,
                            onClick: confirmDrop,
                          },
                          dropBusy ? text(t, "danger.dropBusy") : text(t, "danger.dropConfirm"),
                        ),
                        h(
                          "button",
                          {
                            className: "cf-btn",
                            "data-casefile-drop-cancel": "1",
                            ref: dropCancelRef,
                            disabled: dropBusy,
                            onClick: () => {
                              setDropPreview(null);
                            },
                          },
                          text(t, "danger.dropCancel"),
                        ),
                      ),
                    )
                  : h(
                      "div",
                      { className: "cf-danger-row" },
                      h(
                        "button",
                        {
                          className: "cf-btn",
                          "data-casefile-drop": "1",
                          ref: dropEntryRef,
                          disabled: dropBusy,
                          onClick: previewDrop,
                        },
                        text(t, "danger.drop"),
                      ),
                    ),
              ),
            ),
          );
        } else {
          body = h(
            "div",
            { className: "cf-body" },
            h(
              "div",
              { className: "cf-detail" },
              hasOverviewFacts(overview)
                ? h(
                    "div",
                    {
                      className: "cf-card",
                      "data-casefile-overview": "1",
                      style: { display: "flex", gap: 8, alignItems: "baseline", flexWrap: "wrap" },
                    },
                    // A5：不渲染服务端的中文 summary；用结构化字段 + vocab 本地化。
                    h("span", null, overviewLine(t, overview)),
                    Object.entries(overview.byKind || {})
                      .sort((a, b) => b[1] - a[1])
                      .map((entry) =>
                        h(
                          "span",
                          { key: entry[0], className: "cf-tag" },
                          `${vocab(t, "kind", entry[0])} × ${entry[1]}`,
                        ),
                      ),
                  )
                : null,
              projects.length === 0
                ? h(ProjectEmptyGuide, { t: t })
                : h(
                    "div",
                    null,
                    projects.map((/** @type {any} */ project) =>
                      h(ProjectRow, {
                        key: project.id,
                        t: t,
                        project: project,
                        active: false,
                        onClick: () => {
                          openProject(project.id);
                        },
                      }),
                    ),
                  ),
            ),
          );
        }

        return h(
          "div",
          { className: "cf-root", "data-casefile-page": "1" },
          h(StyleOnce, null),
          h(
            "div",
            { className: "cf-head" },
            h("h2", null, text(t, "panel.title")),
            h("span", { className: "cf-sub" }, text(t, "panel.subtitle")),
            h("span", { className: "cf-grow" }),
            h(
              "span",
              {
                className: "cf-muted",
                "data-casefile-autonomy": detail?.autonomy?.level || "L2",
                title: `${text(t, "autonomy.hint")}\n${text(t, "autonomy.scale")}`,
                style: { marginRight: 8 },
              },
              `${text(t, "autonomy.label")} ${detail?.autonomy?.level || "L2"}`,
            ),
            h(
              "button",
              {
                className: "cf-btn",
                "data-casefile-refresh": "1",
                onClick: loadList,
                disabled: loading,
              },
              text(t, "panel.refresh"),
            ),
            h(
              "button",
              {
                className: "cf-btn",
                "data-casefile-trash-toggle": "1",
                "data-active": showTrash ? "true" : "false",
                onClick: showTrash ? closeTrash : openTrash,
              },
              text(t, "trash.toggle"),
            ),
            h(
              "button",
              {
                className: "cf-btn cf-btn-primary",
                "data-casefile-new": "1",
                onClick: () => {
                  setShowForm(!showForm);
                },
              },
              text(t, "panel.new"),
            ),
          ),
          showForm
            ? h(
                "div",
                { className: "cf-form", "data-casefile-create": "1" },
                h(
                  "label",
                  { className: "cf-field", "data-casefile-field": "title" },
                  h("span", { className: "cf-field-label" }, text(t, "panel.createTitleLabel")),
                  h("input", {
                    className: "cf-input",
                    "data-casefile-field-input": "title",
                    "data-invalid": titleInvalid ? "true" : "false",
                    "aria-label": text(t, "panel.createTitle"),
                    "aria-required": "true",
                    required: true,
                    disabled: busy,
                    placeholder: text(t, "panel.titlePlaceholder"),
                    value: title,
                    onInput: (/** @type {any} */ event) => {
                      setTitle(event.target.value);
                    },
                    onBlur: () => {
                      setTitleTouched(true);
                    },
                  }),
                ),
                h(
                  "label",
                  { className: "cf-field", "data-casefile-field": "target" },
                  h("span", { className: "cf-field-label" }, text(t, "panel.createTarget")),
                  h("input", {
                    className: "cf-input",
                    "data-casefile-field-input": "target",
                    "aria-label": text(t, "panel.createTarget"),
                    disabled: busy,
                    placeholder: text(t, "panel.targetPlaceholder"),
                    value: target,
                    onInput: (/** @type {any} */ event) => {
                      setTarget(event.target.value);
                    },
                  }),
                ),
                h(
                  "label",
                  { className: "cf-field", "data-casefile-field": "kind" },
                  h("span", { className: "cf-field-label" }, text(t, "panel.createKind")),
                  h(
                    "select",
                    {
                      className: "cf-select",
                      "data-casefile-field-input": "kind",
                      "aria-label": text(t, "panel.createKind"),
                      disabled: busy,
                      value: kind,
                      onChange: (/** @type {any} */ event) => {
                        setKind(event.target.value);
                      },
                    },
                    ["binary", "web", "app", "game", "artifact", "other"].map((item) =>
                      h("option", { key: item, value: item }, vocab(t, "kind", item)),
                    ),
                  ),
                ),
                h(
                  "label",
                  { className: "cf-field", "data-casefile-field": "auth" },
                  h("span", { className: "cf-field-label" }, text(t, "panel.createAuth")),
                  h(
                    "select",
                    {
                      className: "cf-select",
                      "data-casefile-field-input": "auth",
                      "aria-label": text(t, "panel.createAuth"),
                      disabled: busy,
                      value: auth,
                      onChange: (/** @type {any} */ event) => {
                        setAuth(event.target.value);
                      },
                    },
                    ["owned", "authorized", "research"].map((item) =>
                      h("option", { key: item, value: item }, text(t, `authOption.${item}`)),
                    ),
                  ),
                ),
                formError !== "" || titleInvalid
                  ? h(
                      "div",
                      {
                        className: "cf-form-error",
                        role: "alert",
                        "data-casefile-create-error": "1",
                      },
                      formError !== "" ? formError : text(t, "panel.titleRequired"),
                    )
                  : null,
                h(
                  "button",
                  {
                    className: "cf-btn cf-btn-primary",
                    "data-casefile-submit": "1",
                    disabled: busy,
                    onClick: create,
                  },
                  busy ? text(t, "panel.creating") : text(t, "panel.create"),
                ),
                h(
                  "button",
                  {
                    className: "cf-btn",
                    "data-casefile-cancel": "1",
                    disabled: busy,
                    onClick: () => {
                      setShowForm(false);
                    },
                  },
                  text(t, "panel.cancel"),
                ),
              )
            : null,
          error !== ""
            ? h("div", { className: "cf-error", "data-casefile-error": "1" }, error)
            : null,
          body,
        );
      }

      // ---------- 侧栏入口 ----------

      function CasefileIcon() {
        return h(
          "svg",
          { width: 16, height: 16, viewBox: "0 0 16 16", "aria-hidden": "true", role: "img" },
          h("path", {
            d: "M3 2.5h7l3 3v8H3z",
            fill: "none",
            stroke: "currentColor",
            strokeWidth: 1.2,
            strokeLinejoin: "round",
          }),
          h("path", { d: "M10 2.5v3h3", fill: "none", stroke: "currentColor", strokeWidth: 1.2 }),
          h("path", {
            d: "M5 9h6M5 11h4",
            stroke: "currentColor",
            strokeWidth: 1.2,
            strokeLinecap: "round",
          }),
        );
      }

      // ---------- 设置分节 ----------

      /**
       * @param {{ api: any, t: any }} props
       */
      return { CasefilePanel, CasefileIcon };
    };
  },
});
