(function exposeWorkbench(global) {
  const routes = Object.freeze({ overview: ["main"], usage: ["ledger", "trend", "cost", "pricing"], tasks: ["all", "running", "pending", "statistics"], quota: ["credits", "subscription", "official", "forecast"], updates: ["timeline"], settings: ["general", "sources", "diagnostics", "about"] });
  const titleKeys = { overview: "navOverview", usage: "navUsage", tasks: "navTasks", quota: "navQuota", updates: "navUpdates", settings: "settingsTitle" };
  let current = { page: "overview", tab: "main" };
  let options = {}, sources = [], pricing = null, pricingLanguage = null;
  let sourceError = false, statsKey = "", healthKey = "";
  const scrolls = new Map();
  const rememberedTabs = {};
  const get = id => document.getElementById(id);
  function remember(key, value) { try { localStorage.setItem(key, JSON.stringify(value)); } catch {} }
  function restore(key, fallback) { try { return JSON.parse(localStorage.getItem(key)) ?? fallback; } catch { return fallback; } }
  function visible(node) { return Boolean(node && !node.closest("[hidden]")); }

  function localize() {
    const t = options.t;
    if (!t) return;
    get("pageTitle").textContent = t(titleKeys[current.page]);
    for (const item of document.querySelectorAll(".nav-item")) item.title = t(titleKeys[item.dataset.route]);
    get("sourceCount").textContent = t("sourceCount", { count: sources.length });
    drawSources();
    if (pricing && pricingLanguage !== document.documentElement.lang) drawPricing();
  }

  // Replays the staggered entrance only for the page or tab that just appeared.
  function playEntrance(node) {
    if (!node || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    node.classList.remove("is-entering");
    void node.offsetWidth;
    node.classList.add("is-entering");
  }

  function navigate(page, tab, { focus = true, resetScroll = false } = {}) {
    if (!routes[page]) return;
    const selected = routes[page].includes(tab) ? tab : rememberedTabs[page] || routes[page][0];
    const content = get("workspaceContent");
    const changed = current.page !== page || current.tab !== selected;
    scrolls.set(current.page + ":" + current.tab, content.scrollTop);
    if (current.page === "tasks" && current.tab !== "statistics") {
      scrolls.set("queue:" + current.tab, get("activeTaskList").scrollTop);
    }
    current = { page, tab: selected };
    rememberedTabs[page] = selected;
    for (const panel of document.querySelectorAll(".workspace-page[data-page]")) panel.hidden = panel.dataset.page !== page;
    for (const panel of document.querySelectorAll("[data-panel]")) {
      const [owner, view] = panel.dataset.panel.split(":");
      panel.hidden = owner !== page || (view !== selected && view !== "all");
    }
    document.querySelectorAll(".nav-item").forEach(item => {
      const active = item.dataset.route === page;
      item.classList.toggle("is-active", active);
      if (active) item.setAttribute("aria-current", "page"); else item.removeAttribute("aria-current");
    });
    document.querySelectorAll('[role="tab"]').forEach(item => {
      const active = item.dataset.route === page && item.dataset.tab === selected;
      item.classList.toggle("is-active", active);
      item.setAttribute("aria-selected", String(active));
      item.tabIndex = active ? 0 : -1;
    });
    document.body.dataset.page = page;
    document.body.dataset.tab = selected;
    remember("cqm2.navigation", current);
    localize();
    options.onNavigate?.(current);
    content.scrollTop = resetScroll ? 0 : scrolls.get(page + ":" + selected) || 0;
    if (page === "tasks" && selected !== "statistics") {
      get("activeTaskList").scrollTop = resetScroll ? 0 : scrolls.get("queue:" + selected) || 0;
    }
    if (changed) {
      const pageNode = document.querySelector('.workspace-page[data-page="' + page + '"]');
      playEntrance(current.page === page && pageNode.querySelector("[data-panel]:not([hidden])") || pageNode);
    }
    if (focus) get("pageTitle").focus({ preventScroll: true });
  }

  function init(config) {
    options = config;
    document.addEventListener("pointerdown", () => document.documentElement.classList.remove("keyboard-nav"), true);
    document.addEventListener("keydown", event => {
      if (event.key === "Tab" || event.key.startsWith("Arrow")) document.documentElement.classList.add("keyboard-nav");
    }, true);
    get("windowMinimize").addEventListener("click", () => global.codexMonitor.minimize());
    get("windowClose").addEventListener("click", () => global.codexMonitor.close());
    document.addEventListener("click", event => {
      const route = event.target.closest("[data-route]");
      if (!route) return;
      const inspect = Object.hasOwn(route.dataset, "modelQuery");
      if (inspect) global.ModelExplorer.focusModel(route.dataset.modelQuery, route.dataset.modelSource);
      event.preventDefault(); navigate(route.dataset.route, route.dataset.tab, { resetScroll: inspect });
    });
    document.addEventListener("keydown", event => {
      const tab = event.target.closest('[role="tab"]');
      if (!tab || !["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
      const tabs = [...tab.parentElement.querySelectorAll('[role="tab"]')];
      let index = tabs.indexOf(tab) + (event.key === "ArrowRight" ? 1 : -1);
      if (event.key === "Home") index = 0;
      if (event.key === "End") index = tabs.length - 1;
      const next = tabs[(index + tabs.length) % tabs.length];
      event.preventDefault(); navigate(next.dataset.route, next.dataset.tab, { focus: false }); next.focus();
    });
    get("refreshSources").addEventListener("click", loadSources);
    get("diagnoseConnection").addEventListener("click", () => options.onDiagnose?.());
    const saved = restore("cqm2.navigation", current);
    navigate(routes[saved?.page] ? saved.page : "overview", saved?.tab, { focus: false });
    loadSources(); loadPricing();
  }

  async function loadSources() {
    get("refreshSources").disabled = true;
    try { sources = await global.codexMonitor.readSources?.() || []; sourceError = false; }
    catch { sourceError = true; }
    finally { get("refreshSources").disabled = false; }
    localize();
  }

  function drawSources() {
    const list = get("sourcesList");
    list.replaceChildren();
    if (sourceError) { list.textContent = options.t("sourcesUnavailable"); return; }
    if (!sources.length) { list.textContent = options.t("sourcesEmpty"); return; }
    for (const source of sources) {
      const row = document.createElement("article"); row.className = "source-item";
      const title = document.createElement("strong"); title.textContent = source.name;
      const state = document.createElement("span"); state.textContent = options.t(source.sessions > 0 ? "sourceReadable" : "sourceNoSessions", { count: source.sessions });
      row.append(title, state); list.append(row);
    }
  }

  async function loadPricing() {
    try {
      pricing = await global.codexMonitor.readPricing?.();
      if (!Array.isArray(pricing?.models)) throw new Error("NO_CATALOG");
      drawPricing();
    }
    catch { get("pricingCatalogSummary").textContent = options.t("pricingUnavailable"); }
  }

  function drawPricing() {
    pricingLanguage = document.documentElement.lang;
    get("aboutIndex").textContent = options.t("pricingSummary", { date: pricing.date, count: pricing.models.length });
    global.ModelExplorer.catalog(pricing, options.t);
  }

  function element(name, className, text) {
    const el = document.createElement(name);
    el.className = className;
    if (text != null) el.textContent = text;
    return el;
  }

  function labeled(key, scope) {
    const label = element("span", "stat-label", options.t(key));
    if (scope) {
      const help = element("button", "stat-scope-help", "?");
      help.type = "button"; help.dataset.statScope = scope; help.dataset.statLabelKey = key;
      help.title = options.t("statScopeOpen", { metric: options.t(key) });
      help.setAttribute("aria-label", help.title);
      label.append(help);
    }
    return label;
  }

  function metrics(container, items) {
    container.replaceChildren(...items.map(([key, value, scope]) => {
      const row = element("div", "insight-metric");
      row.append(labeled(key, scope), element("strong", "", value));
      return row;
    }));
  }

  function taskSummary(records, currentTasks) {
    const { tokens, usd, percent, t } = options;
    for (const [key, count] of [["all", currentTasks.total], ["running", currentTasks.running], ["pending", currentTasks.pending]]) {
      const tab = get("activeTaskModal").parentElement.querySelector('[role="tab"][data-tab="' + key + '"]');
      let badge = tab.querySelector(".tab-count");
      if (!badge) { badge = element("span", "tab-count"); tab.append(badge); }
      if (badge.textContent !== String(count)) badge.textContent = String(count);
    }
    if (current.page !== "tasks" || current.tab !== "statistics") return;
    const signature = JSON.stringify([document.documentElement.lang, records, currentTasks.rate]);
    if (statsKey === signature) return;
    const target = get("taskOutcomeTotals");
    const facts = element("div", "insight-metrics");
    metrics(facts, [
      ["taskDurationCoverage", tokens(records.timedTaskCount) + " / " + tokens(records.totalTaskCount), "task-duration"],
      ["taskHistoryCost", usd(records.totalEstimatedCostUsd), "task-cost"],
      ["taskAverageSpeedCost", currentTasks.rate, "task-rate"]
    ]);
    const outcomes = [
      ["activeTaskCompletedStatus", records.completedTaskCount],
      ["activeTaskManualInterruptedStatus", records.manualInterruptedTaskCount],
      ["activeTaskAbnormalInterruptedStatus", records.abnormalInterruptedTaskCount],
      ["taskManagedOutcome", records.managedStoppedTaskCount]
    ];
    const unknown = records.totalTaskCount - outcomes.reduce((sum, item) => sum + item[1], 0);
    if (unknown > 0) outcomes.push(["taskIncompleteOutcomes", unknown]);
    const distribution = element("div", "outcome-chart");
    for (const [key, count] of outcomes) {
      const row = element("div", "outcome-row");
      const bar = element("progress", "");
      bar.max = Math.max(1, records.totalTaskCount); bar.value = count;
      bar.setAttribute("aria-label", t(key));
      const ratio = records.totalTaskCount ? percent(count * 100 / records.totalTaskCount) : "—";
      row.append(labeled(key, "task-outcome"), bar, element("strong", "", tokens(count)), element("span", "", ratio));
      distribution.append(row);
    }
    target.replaceChildren(facts, element("h3", "", t("taskOutcomeTitle")), distribution);
    statsKey = signature;
  }

  function syncHealth(snapshot, cost) {
    if (current.page !== "settings" || !["sources", "diagnostics"].includes(current.tab)) return;
    const { t, date, tokens } = options;
    const scan = cost.scanProgress || {};
    const tasks = snapshot?.activeTasks;
    const local = !cost.available ? "noData" : cost.truncated || cost.hasUnverifiedHistory ? "diagnosticLimited" : "diagnosticOK";
    const status = snapshot == null ? "checking" : snapshot.online ? "diagnosticOnline" : "diagnosticOffline";
    const usage = snapshot?.tokenUsage;
    const summary = [
      ["diagnosticRemote", t(status)],
      ["diagnosticLatest", snapshot?.checkedAt ? date(snapshot.checkedAt) : t("waiting")],
      ["clientUpdateCurrentLabel", snapshot?.clientUpdate?.currentVersion || t("noData")],
      ["diagnosticAccount", t(!usage?.available || usage.scope === "local" ? "noData" : usage.cached ? "tokenCached" : "tokenLive")],
      ["activeTasksTitle", t(!tasks?.available ? "activeTaskUnavailable" : tasks.truncated ? "diagnosticLimited" : "diagnosticOK")],
      ["diagnosticHistory", tokens(tasks?.records?.totalTaskCount)],
      ["diagnosticLocal", t(local)]
    ];
    const buckets = new Map();
    for (const row of global.UsageLedgers.sourceRows(cost, options.usageAttribution)) {
      const key = global.ModelExplorer.route(row);
      buckets.set(key, (buckets.get(key) || 0) + row.inputTokens + row.outputTokens);
    }
    const signature = JSON.stringify([document.documentElement.lang, summary, scan, [...buckets]]);
    if (signature === healthKey) return;
    metrics(get("diagnosticSummary"), summary);
    get("diagnosticSummary").dataset.status = status;
    metrics(get("indexMetrics"), [["sourceFiles", tokens(scan.totalFiles)], ["sourceCompressed", tokens(scan.compressedFiles)],
      ["sourcePending", tokens(scan.pendingFiles)], ["sourceRetained", tokens(scan.retainedFiles)]]);
    const container = get("sourceBreakdown");
    container.replaceChildren(element("h3", "", t("sourceUsageTitle")));
    const total = [...buckets.values()].reduce((a, b) => a + b, 0);
    for (const [key, value] of [...buckets].sort((a, b) => b[1] - a[1])) {
      const label = global.ModelExplorer.sourceLabel(key, t);
      const row = element("div", "source-share");
      row.dataset.channel = key;
      const bar = element("progress", "");
      bar.max = total || 1; bar.value = value;
      bar.setAttribute("aria-label", label);
      const name = element("span", "", label);
      name.prepend(global.ModelExplorer.sourceIcon(key));
      row.append(name, bar, element("strong", "", tokens(value) + " Token"));
      container.append(row);
    }
    if (!total) container.append(element("p", "panel-note", t("modelCostEmpty")));
    else container.querySelector("h3").title = t("sourceScope");
    healthKey = signature;
  }

  function sync(snapshot) {
    const cost = snapshot?.tokenCost || {};
    const source = get("quotaSection");
    const signature = source.innerHTML;
    const mirror = get("quotaPageBars");
    if (mirror.dataset.signature !== signature) {
      mirror.replaceChildren(...[...source.children].map(node => {
        const clone = node.cloneNode(true); clone.removeAttribute("id");
        clone.querySelectorAll("[id]").forEach(item => item.removeAttribute("id")); return clone;
      }));
      mirror.dataset.signature = signature;
    }
    get("sourceScanSummary").textContent = options.t("sourceScanSummary", { count: cost.filesScanned || 0,
      state: options.t(!cost.available ? "noData" : cost.truncated || cost.hasUnverifiedHistory ? "tokenLocalPartial" : "tokenLocalComplete") });
    syncHealth(snapshot, cost);
  }

  global.Workbench = { init, navigate, localize, sync, taskSummary, visible, remember, restore, playEntrance, get pricing() { return pricing; }, get current() { return { ...current }; } };
})(window);
