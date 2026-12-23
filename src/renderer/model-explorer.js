(function exposeModelExplorer(global) {
  const get = id => document.getElementById(id);
  const node = (tag, cls, text) => {
    const el = document.createElement(tag);
    if (cls) el.className = cls;
    if (text != null) el.textContent = text;
    return el;
  };
  const rate = new Intl.NumberFormat("en-US", { maximumFractionDigits: 6 });
  const price = value => Number.isFinite(value) ? "$" + rate.format(value) : "—";
  const searchKey = text => String(text).normalize("NFKC").toLowerCase().replace(/[\s_./:-]+/g, "");
  const locale = () => document.documentElement.lang;
  const vendorOrder = ["OpenAI", "Anthropic", "Google", "DeepSeek", "MiniMax", "Z.AI", "Kimi", "Qwen", "xAI"];
  const sourceNames = { ...global.UsageLedgers.GATEWAYS, azure: "Azure OpenAI",
    anthropic: "Anthropic", google: "Google", deepseek: "DeepSeek", minimax: "MiniMax", qwen: "Qwen" };
  const sourceKeys = { subscription: "sourceSubscription", openai: "sourceOpenAI", api: "sourceApi",
    custom: "sourceCustom", unconfirmed: "sourceUnconfirmed", local: "sourceLocal" };
  const route = model => {
    const value = global.UsageLedgers.routeOf(model);
    return value === "legacy" ? "unknown" : value;
  };
  const sourceLabel = (key, t) => Object.hasOwn(sourceKeys, key) ? t(sourceKeys[key]) :
    Object.hasOwn(sourceNames, key) ? sourceNames[key] : t("sourceUnknown");

  function command(label, run, cls = "text-button") {
    const button = node("button", cls, label);
    button.type = "button";
    button.addEventListener("click", run);
    return button;
  }

  // Keep existing details attached through live refreshes, including a
  // reorder. Detaching them would finish an in-flight transition instantly.
  function syncRows(list, rows) {
    const keep = new Set(rows);
    for (const row of [...list.children]) if (!keep.has(row)) row.remove();
    rows.forEach((row, index) => {
      const before = list.children[index] || null;
      if (row === before) return;
      if (row.parentNode === list) list.moveBefore(row, before);
      else list.insertBefore(row, before);
    });
  }

  function search(label, value, changed) {
    const input = node("input");
    input.type = "search"; input.placeholder = label;
    input.setAttribute("aria-label", label);
    input.value = value;
    input.addEventListener("input", () => changed(input.value));
    return input;
  }

  function select(label, entries, value, changed) {
    const input = node("select");
    input.setAttribute("aria-label", label);
    for (const [id, name] of entries) input.add(new Option(name, id));
    input.value = value;
    input.addEventListener("change", () => changed(input.value));
    return input;
  }

  function empty(t, reset) {
    const message = node("div", "explorer-empty");
    message.append(node("span", "", t("noModelMatches")), command(t("clearFilters"), reset));
    return message;
  }

  const catalogState = { query: "", vendor: "", filter: "" };
  const brandRoot = new URL("./assets/brands/", document.currentScript.src);
  const brands = new Map(Object.entries({
    openai: "openai", anthropic: "anthropic", google: "google", deepseek: "deepseek", minimax: "minimax",
    zai: "zai", kimi: "kimi", qwen: "qwen", xai: "xai", mistral: "mistral",
    stepfun: "stepfun", ai21: "ai21", cohere: "cohere", perplexity: "perplexity", meta: "meta",
    amazon: "aws", inclusionai: "ling", upstage: "upstage", xiaomi: "xiaomimimo", tencent: "tencent",
    baidu: "baidu", liquidai: "liquid", nvidia: "nvidia", aionlabs: "aionlabs", sakanaai: "sakana",
    ibm: "ibm", bytedance: "bytedance", reka: "reka", relace: "relace", morph: "morph",
    microsoft: "microsoft", fireworksai: "fireworks", reflection: "reflection", perceptron: "perceptron", openrouter: "openrouter",
    azureopenai: "azure",
    moonshot: "kimi", moonshotai: "kimi", chatgpt: "openai", subscription: "openai", api: "openai",
    azure: "azure"
  }));
  function brandIcon(label) {
    const slug = brands.get(searchKey(label)) || "route";
    const image = node("img", "brand-icon");
    image.src = new URL(slug + ".svg", brandRoot).href;
    image.alt = ""; image.draggable = false;
    return image;
  }

  // Number only the relays present in this profile. Filtering and live volume
  // changes must not change an existing relay's mark during the session.
  const relayNumbers = new Map();
  function relayNumber(key) {
    if (!relayNumbers.has(key)) relayNumbers.set(key, relayNumbers.size + 1);
    return relayNumbers.get(key);
  }
  function sourceIcon(key) {
    if (!Object.hasOwn(global.UsageLedgers.GATEWAYS, key)) return brandIcon(key);
    const mark = node("span", "relay-icon");
    mark.setAttribute("aria-hidden", "true");
    mark.style.setProperty("--ordinal", relayNumber(key));
    mark.append(brandIcon("route"));
    return mark;
  }

  const aliases = {
    Google: "谷歌", Anthropic: "克劳德", Kimi: "Moonshot 月之暗面", "Z.AI": "智谱", Qwen: "通义千问 阿里",
    MiniMax: "稀宇", DeepSeek: "深度求索", StepFun: "阶跃星辰", ByteDance: "字节跳动 豆包",
    Tencent: "腾讯 混元", Xiaomi: "小米", Baidu: "百度 文心", NVIDIA: "英伟达", Microsoft: "微软",
    "gemini-helium": "氦 谷歌氦 gemini-4-helium Gemini氦",
    "gemini-4-carbon": "碳", "gemini-4-neon": "氖", "gemini-4-hydrogen": "氢",
    "kimi-k3.2-flash": "Kimi K3.2F K3.2 Flash"
  };
  function matchesModel(row, term) {
    const model = row.model.split("/").at(-1).toLowerCase();
    const cyber = model.includes("-cyber") ? "GPT Cyber" : "";
    return [row.vendor, row.vendor + row.model, row.model, aliases[row.vendor], aliases[model], cyber]
      .some(value => typeof value === "string" && searchKey(value).includes(term));
  }
  function queryKey(query) {
    const canonical = global.OfficialPricing.canonicalModelName(query);
    return searchKey(canonical !== "unknown" && global.OfficialPricing.getModelPricing(canonical) ? canonical : query);
  }
  const threshold = row => row.contextThreshold ?? (row.longContext ? 272000 : null);
  const rateFilters = {
    allPrices: () => true,
    priceListed: row => !row.pending,
    pricePending: row => row.pending,
    priceHasCache: row => Number.isFinite(row.cachedInput),
    priceHasWrites: row => Number.isFinite(row.cacheWriteLong),
    priceTiered: row => threshold(row) !== null,
    priceIncomplete: row => !row.pending && (!Number.isFinite(row.cachedInput) || !Number.isFinite(row.cacheWrite))
  };

  function priceTable(rows, t, ttl) {
    const scroll = node("div", "table-scroll");
    const table = node("table", "pricing-table");
    table.setAttribute("aria-labelledby", "vendorTitle");
    if (ttl) table.setAttribute("aria-description", t("writeTtl", { ttl: ttl.join(" / ") }));
    const header = table.createTHead().insertRow();
    for (const key of ["pricingModel", "priceInput", "priceRead", "priceShort", "priceLong", "modelCostOutput", "pricingSource"]) {
      const title = node("th", "", t(key)); title.scope = "col"; header.append(title);
      const duration = key === "priceShort" ? ttl?.[0] : key === "priceLong" ? ttl?.[1] : null;
      if (duration) title.append(" ", node("small", "vendor-ttl", duration));
    }
    const body = table.createTBody();
    for (const row of rows) {
      const tr = body.insertRow();
      const name = tr.insertCell();
      name.append(node("strong", "", row.model));
      const limit = threshold(row);
      if (row.pending) name.append(node("small", "tier-rule", t("pricePending")));
      if (row.contextTiers?.length) {
        for (const tier of row.contextTiers) name.append(node("small", "tier-rule", t("priceTierValues", {
          limit: rate.format(tier.over), input: price(tier.input), output: price(tier.output)
        })));
      } else if (row.shortOnly) {
        name.append(node("small", "tier-rule", t("priceShortOnly", { limit: rate.format(limit) })));
      } else if (limit != null) {
        name.append(node("small", "tier-rule", t("priceTier", {
          input: row.contextInputMultiplier ?? 2, output: row.contextOutputMultiplier ?? 1.5,
          limit: (row.contextInclusive ? "≥" : ">") + rate.format(limit)
        })));
      }
      for (const value of [row.input, row.cachedInput, row.cacheWrite, row.cacheWriteLong, row.output]) {
        const cell = tr.insertCell(); cell.textContent = price(value);
        if (!Number.isFinite(value)) cell.className = "no-rate";
      }
      const link = tr.insertCell();
      if (row.source) {
        const source = command(t("priceVerify"), () => global.codexMonitor.openPricingSource(row.source));
        source.setAttribute("aria-label", row.model + ": " + t("pricingSource"));
        link.append(source);
      } else link.textContent = "—";
    }
    scroll.append(table);
    return scroll;
  }

  // Minimize the number of pages first. Among equal page counts, balance
  // their measured heights so a short tail doesn't leave a mostly empty page.
  function pricePages(heights, limit) {
    const n = heights.length;
    const best = new Array(n + 1);
    best[n] = { count: 0, cost: 0 };
    for (let start = n - 1; start >= 0; start--) {
      let height = 0;
      for (let end = start + 1; end <= n; end++) {
        height += heights[end - 1];
        if (height > limit && end > start + 1) break;
        const count = 1 + best[end].count;
        const cost = height * height + best[end].cost;
        if (!best[start] || count < best[start].count ||
            (count === best[start].count && cost <= best[start].cost)) {
          best[start] = { count, cost, start, end, height };
        }
      }
    }
    const pages = [];
    for (let i = 0; i < n; i = best[i].end) pages.push(best[i]);
    return pages;
  }

  function paginatePrices(scroll, t) {
    const table = scroll.querySelector("table");
    const rows = [...table.tBodies[0].rows];
    const nav = node("div", "vendor-pagination");
    const status = node("output");
    let pages, index = 0;
    function go(page) {
      index = page;
      const { start, end } = pages[page];
      rows.forEach((row, i) => { row.hidden = i < start || i >= end; });
      status.textContent = (page + 1) + " / " + pages.length;
      prev.disabled = page === 0; next.disabled = page === pages.length - 1;
      scroll.scrollTop = 0;
    }
    function arrow(key, delta) {
      const button = command("", () => go(index + delta), "glass-button icon-button");
      const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
      svg.setAttribute("aria-hidden", "true"); svg.setAttribute("viewBox", "0 0 24 24");
      const use = document.createElementNS(svg.namespaceURI, "use");
      use.setAttribute("href", "#icon-chevron"); svg.append(use); button.append(svg);
      button.title = t(key); button.setAttribute("aria-label", t(key));
      return button;
    }
    const prev = arrow("pricePrev", -1), next = arrow("priceNext", 1);
    nav.append(prev, status, next);
    function fit() {
      const anchor = pages?.[index]?.start ?? 0;
      nav.remove();
      scroll.style.height = "";
      table.style.height = "";
      rows.forEach(row => { row.hidden = false; });
      pages = null;
      if (rows.length < 2 || scroll.scrollHeight <= scroll.clientHeight) return;
      // Measure only once the modal is visible, including the real header,
      // pager, scrollbar and any wrapped tier explanations.
      scroll.after(nav);
      const head = table.tHead.getBoundingClientRect().height;
      const bar = scroll.offsetHeight - scroll.clientHeight;
      const heights = rows.map(row => row.getBoundingClientRect().height);
      pages = pricePages(heights, scroll.clientHeight - head - 1);
      const tallest = Math.max(...pages.map(page => page.height));
      scroll.style.height = Math.ceil(head + tallest + bar) + "px";
      table.style.height = "100%";
      go(pages.findIndex(page => page.end > anchor));
    }
    fit();
    return fit;
  }

  function anthropicStamp(t) {
    const lines = [t("antStampOdd"), "Misanthropic！", t("antStampWarrior"),
      "Your account has been suspended！", t("antStampCult")];
    const stamp = node("span", "vendor-stamp", lines[0]);
    stamp.setAttribute("aria-hidden", "true");
    let index = 0;
    stamp.addEventListener("animationiteration", () => {
      index = (index + 1) % lines.length;
      stamp.textContent = lines[index];
    });
    return stamp;
  }

  let openVendor, closeVendor;
  function initVendorDialog(open, close) {
    const modal = get("vendorModal");
    const dialog = modal.querySelector(".vendor-dialog");
    const dismiss = get("vendorClose");
    const prices = get("vendorPrices");
    let source, refit, motion = [];

    function reveal() {
      if (matchMedia("(prefers-reduced-motion: reduce)").matches || !source.isConnected) return;
      const from = source.getBoundingClientRect();
      const to = dialog.getBoundingClientRect();
      if (!from.width || !to.width) return;
      // Keep the table, scrollbars and sticky header at their final size.
      // Only the visible outline and its origin travel between the two boxes.
      const x = from.left - to.left, y = from.top - to.top;
      const right = to.width - from.width, bottom = to.height - from.height;
      const timing = { duration: 380, easing: "cubic-bezier(.36,0,.18,1)", fill: "both" };
      const preview = node("div", "vendor-preview");
      preview.setAttribute("aria-hidden", "true");
      preview.style.width = from.width + "px";
      preview.style.height = from.height + "px";
      for (const child of source.children) preview.append(child.cloneNode(true));
      dialog.append(preview);
      source.classList.add("is-origin");
      motion = [
        dialog.animate([
          { clipPath: `inset(0px ${right}px ${bottom}px 0px round 12px)`, transform: `translate(${x}px,${y}px)` },
          { clipPath: "inset(0px 0px 0px 0px round 18px)", transform: "translate(0,0)" }
        ], timing),
        modal.querySelector(".vendor-shade").animate([{ opacity: 0 }, { opacity: 1 }], timing),
        preview.animate([{ opacity: 1 }, { opacity: 0, offset: .32 }, { opacity: 0 }], timing),
        dialog.querySelector(".vendor-heading").animate([{ opacity: 0 }, { opacity: 1, offset: .4 }, { opacity: 1 }], timing),
        prices.animate([{ opacity: 0 }, { opacity: 0, offset: .35 }, { opacity: 1 }], timing)
      ];
    }

    openVendor = (card, name, rows, t) => {
      if (!modal.hidden) return;
      source = card;
      get("vendorTitle").replaceChildren(brandIcon(name), name);
      get("vendorTotal").textContent = t("modelResults", { count: rows.length });
      const ttl = name === "OpenAI" ? ["30 min", "12 h"] : ["Anthropic", "Kimi"].includes(name) ? ["5 min", "1 h"] : null;
      const scroll = priceTable(rows, t, rows.some(row => Number.isFinite(row.cacheWriteLong)) ? ttl : null);
      prices.replaceChildren(scroll);
      open(modal, dismiss, () => {
        refit = paginatePrices(scroll, t);
        global.addEventListener("resize", refit);
        reveal();
      });
    };
    closeVendor = () => close(modal, source, {
      onExit(finish) {
        if (!motion.length || !source.isConnected || matchMedia("(prefers-reduced-motion: reduce)").matches) {
          finish();
          return;
        }
        // Reversing the same timeline also handles Escape halfway through opening.
        for (const animation of motion) animation.reverse();
        motion[0].finished.then(finish, finish);
      },
      onHidden() {
        global.removeEventListener("resize", refit);
        refit = null;
        for (const animation of motion) animation.cancel();
        motion = [];
        dialog.querySelector(".vendor-preview")?.remove();
        source.classList.remove("is-origin");
        source = null;
        prices.replaceChildren();
      }
    });
    dismiss.addEventListener("click", closeVendor);
    modal.addEventListener("click", event => { if (event.target === modal) closeVendor(); });
  }

  function catalog(data, t) {
    const root = get("pricingCatalogSummary");
    const state = catalogState;
    const groups = new Map();
    const order = key => vendorOrder.includes(key) ? vendorOrder.indexOf(key) : vendorOrder.length;
    for (const row of data.models) {
      const vendor = row.vendor || t("sourceUnknown");
      if (!groups.has(vendor)) groups.set(vendor, []);
      groups.get(vendor).push(row);
    }
    const vendors = [...groups.keys()].sort((a, b) => order(a) - order(b) || a.localeCompare(b));
    const collator = new Intl.Collator("en", { numeric: true });
    // Bring numbered releases ahead of special aliases in merged catalogs.
    const version = name => name.match(/^(?:gpt-|glm-|minimax-m)(\d+(?:\.\d+)?)/)?.[1] || "";
    for (const name of ["OpenAI", "Z.AI", "MiniMax"]) {
      groups.get(name)?.sort((a, b) => collator.compare(version(b.model), version(a.model)) ||
        collator.compare(a.model, b.model));
    }
    const controls = node("div", "explorer-controls");
    const query = search(t("pricingSearch"), state.query, value => { state.query = value; draw(); });
    const vendor = select(t("modelPricingVendorLabel"), [["", t("allVendors")], ...vendors.map(name => [name, name])],
      state.vendor, value => { state.vendor = value; draw(); });
    const filter = select(t("priceFilter"), Object.keys(rateFilters).map(key => [key, t(key)]),
      state.filter || "allPrices", value => { state.filter = value; draw(); });
    const clear = () => {
      vendor.value = state.vendor = ""; filter.value = state.filter = "allPrices";
      query.value = state.query = ""; draw(); query.focus();
    };
    const reset = command(t("clearFilters"), clear);
    controls.append(query, vendor, filter, reset);
    const summary = node("div", "explorer-summary");
    const count = node("span");
    count.setAttribute("role", "status");
    const list = node("div", "vendor-list");
    const unit = node("span", "price-unit", t("priceUnit"));
    unit.title = t("pricingSummary", { count: data.models.length, date: data.date });
    const rules = root.parentElement.querySelector(".scope-disclosure");
    summary.append(count, unit);
    if (rules) summary.append(rules);
    root.replaceChildren(controls, summary, list);
    function draw() {
      list.replaceChildren();
      const term = queryKey(state.query);
      const filtering = Boolean(term || state.vendor || filter.value !== "allPrices");
      reset.disabled = !filtering && !state.query;
      let total = 0, priced = 0;
      for (const name of vendors) {
        if (state.vendor && state.vendor !== name) continue;
        const rows = groups.get(name).filter(row => rateFilters[filter.value](row) &&
          (!term || matchesModel(row, term)));
        if (!rows.length) continue;
        total += rows.length;
        const available = rows.filter(row => !row.pending).length;
        priced += available;
        const card = command("", () => openVendor(card, name, rows, t), "vendor-group");
        card.setAttribute("aria-haspopup", "dialog");
        card.setAttribute("aria-controls", "vendorModal");
        card.setAttribute("aria-label", name + ", " + t("modelResults", { count: rows.length }));
        const preview = rows.find(row => !row.pending)?.model || rows[0].model;
        const mark = brandIcon(name);
        const counts = node("span", "vendor-count", String(rows.length));
        counts.title = t("catalogPriced", { count: available });
        card.append(mark, node("strong", "", name), counts);
        const sample = node("small", "vendor-sample", preview);
        const pending = !available && node("small", "vendor-pending", t("pricePending"));
        if (name === "Anthropic") {
          const line = node("span", "vendor-byline");
          const label = node("span", "vendor-example");
          label.append(sample);
          if (pending) label.append(pending);
          line.append(label, anthropicStamp(t));
          card.append(line);
        } else {
          card.append(sample);
          if (pending) card.append(pending);
        }
        list.append(card);
      }
      count.textContent = t("catalogCount", { count: total, vendors: list.childElementCount, priced });
      if (!total) list.append(empty(t, clear));
    }
    draw();
  }

  const usageState = { query: "", source: "", signature: "", filters: "", expanded: new Set() };
  // A three-route model can be twice the height of its neighbor. Reserve only
  // measured grid tracks, including when a rate disclosure changes height.
  function sizeCards(items) {
    const sizes = items.map(card => card.offsetHeight);
    items.forEach((card, index) => {
      if (sizes[index] > 0) card.style.gridRowEnd = "span " + (sizes[index] + 14);
    });
  }
  const cardObserver = new ResizeObserver(entries => sizeCards(entries.map(entry => entry.target)));

  function usageGroups(models) {
    const groups = new Map();
    for (const row of models) {
      const key = global.UsageLedgers.nameKey(row.model);
      if (!key || key === "unknown") continue;
      if (!groups.has(key)) groups.set(key, { key, model: row.model, rows: [], weight: 0 });
      const group = groups.get(key);
      const tokens = row.inputTokens + row.outputTokens;
      group.weight += tokens;
      group.rows.push({ ...row, channel: route(row), tokens });
    }
    return [...groups.values()].sort((a, b) => b.weight - a.weight || a.model.localeCompare(b.model));
  }

  function amount(row, { t, usd }) {
    if (Number.isFinite(row.estimatedCostUsd)) {
      return (row.partial || row.pricingPartial ? "≥" : "≈") + usd(row.estimatedCostUsd);
    }
    return t(row.pricingPending ? "modelCostPricingPending" : row.missingPriceComponents?.length ? "modelCostRateUnavailable" : "pricePending");
  }

  function providerTable(provider, format) {
    const { t, tokens } = format;
    const scroll = node("div", "table-scroll");
    const table = node("table", "data-table provider-table");
    table.setAttribute("aria-label", sourceLabel(provider.route, t));
    const header = table.createTHead().insertRow();
    for (const key of ["pricingModel", "providerCalls", "priceInput", "priceRead", "modelCostOutput", "reasoningSubset", "providerAmount"]) {
      const th = node("th", key === "pricingModel" ? "" : "num", t(key));
      th.scope = "col";
      header.append(th);
    }
    const body = table.createTBody();
    for (const entry of provider.models) {
      const tr = body.insertRow();
      const identity = tr.insertCell();
      const link = node("button", "provider-model", entry.model);
      link.type = "button";
      Object.assign(link.dataset, { route: "usage", tab: "cost", modelQuery: entry.model, modelSource: provider.route });
      link.title = t("openCostDetails");
      const total = node("small", "", tokens(entry.totalTokens) + " Token");
      if (entry.allocated) total.append(node("span", "split-label", t("sourceAllocated")));
      identity.append(link, total);
      for (const value of [entry.requestCount, entry.inputTokens, entry.cachedInputTokens, entry.outputTokens, entry.reasoningOutputTokens]) {
        tr.append(node("td", "num", Number.isFinite(value) ? tokens(value) : "—"));
      }
      tr.append(node("td", entry.partial ? "num is-unpriced" : "num", amount(entry, format)));
    }
    scroll.append(table);
    return scroll;
  }

  function updateProviderToggle() {
    const allOpen = !get("providerList").querySelector("details:not([open])");
    const toggle = get("providerToggle");
    toggle.setAttribute("aria-expanded", String(allOpen));
    toggle.textContent = allOpen ? toggle.dataset.collapse : toggle.dataset.expand;
  }

  function toggleProviders() {
    const open = get("providerToggle").getAttribute("aria-expanded") !== "true";
    for (const group of get("providerList").children) group.open = open;
    updateProviderToggle();
  }

  function providers({ providers, combined }, format) {
    const { t, tokens } = format;
    providers.map(provider => provider.route).sort().forEach(relayNumber);
    const list = get("providerList");
    const toggle = get("providerToggle");
    get("providerCount").textContent = t("providerCount", { providers: providers.length, models: combined.thirdParty.count });
    get("providerEmpty").hidden = providers.length > 0;
    toggle.hidden = !providers.length;
    toggle.dataset.expand = t("expandAll");
    toggle.dataset.collapse = t("collapseAll");
    const old = new Map([...list.children].map(item => [item.dataset.channel, item]));
    const offsets = new Map([...old].map(([id, item]) => [id, item.querySelector(".table-scroll").scrollLeft]));
    const focus = document.activeElement;
    const rows = [];
    let refocus;
    for (const provider of providers) {
      const previous = old.get(provider.route);
      const group = previous || node("details", "provider-group");
      const focused = previous?.contains(focus);
      if (!previous) {
        group.dataset.channel = provider.route;
        group.open = true;
        group.addEventListener("toggle", updateProviderToggle);
      }
      const header = previous?.firstElementChild || node("summary");
      const name = node("span", "provider-name");
      name.append(node("strong", "", sourceLabel(provider.route, t)), node("small", "", t("modelResults", { count: provider.models.length })));
      header.replaceChildren(sourceIcon(provider.route), name, node("span", "provider-volume", tokens(provider.totalTokens) + " Token"),
        node("strong", "provider-cost", amount(provider, format)));
      if (previous) group.lastElementChild.replaceWith(providerTable(provider, format));
      else group.append(header, providerTable(provider, format));
      if (focused && focus !== header) {
        refocus = [...group.querySelectorAll("button")].find(button => button.dataset.modelQuery === focus.dataset.modelQuery) || header;
      }
      rows.push(group);
    }
    syncRows(list, rows);
    for (const group of list.children) {
      if (offsets.get(group.dataset.channel)) group.querySelector(".table-scroll").scrollLeft = offsets.get(group.dataset.channel);
    }
    updateProviderToggle();
    refocus?.focus({ preventScroll: true });
  }


  function rateDetails(rates, t) {
    const list = node("dl", "route-details");
    for (const [key, value] of [["priceInput", rates.input], ["priceRead", rates.cachedInput],
      ["modelCostOutput", rates.output], ["priceShort", rates.cacheWrite], ["priceLong", rates.cacheWriteLong]]) {
      const pair = node("div");
      pair.append(node("dt", "", t(key)), node("dd", "", price(value)));
      list.append(pair);
    }
    return list;
  }

  function rateHistory(model, rows, t, usd) {
    const calendar = global.OfficialPricing.pricingCalendar(model);
    if (!calendar) return [];
    const current = global.OfficialPricing.getModelPricing(model).ratePeriod;
    const used = new Set(rows.flatMap(row => row.ratePeriods || []));
    const previous = calendar.windows.filter(window => used.has(window.id) && current !== window.id);
    const scheduled = calendar.windows.find(window => window.id === "scheduled");
    if (current === "scheduled" && used.has("standard")) previous.push({ id: "standard", until: scheduled.from, rates: calendar.base });
    if (!previous.length) return [];
    const heading = (label, id) => {
      const title = node("h4", "", label);
      const charges = rows.map(row => row.rateCosts?.[id]).filter(Number.isFinite);
      if (charges.length) title.append(node("span", "", usd(charges.reduce((a, b) => a + b, 0))));
      return title;
    };
    const currentLabel = calendar.base.note === "peak" ? "ratePeak" : used.has(current) ? "rateStandard" : "rateCurrent";
    const history = previous.flatMap(({ id, from, until, rates }) => {
      const format = date => date?.replace("T", " ").replace(":00Z", " UTC");
      const start = format(from);
      const end = until && (from ? new Date(Date.parse(until) - 1).toISOString().slice(0, until.includes("T") ? 16 : 10)
        .replace("T", " ") + (until.includes("T") ? " UTC" : "") : format(until));
      let label = id === "offpeak" ? t("rateOffPeak") :
        t(start && end ? "rateBand" : start ? "rateSince" : "rateBefore", { start, end });
      if (id.startsWith("summer-")) label += " " + t(id.endsWith("offpeak") ? "rateOffPeak" : "ratePeak");
      return [heading(label, id), rateDetails({ ...calendar.base, ...rates }, t)];
    });
    return [heading(t(currentLabel), current), rateDetails(global.OfficialPricing.getModelPricing(model), t), ...history];
  }

  function usageCard(group, rows, { t, tokens, usd, percent }, previous) {
    const item = previous || node("article", "model-cost-item");
    item.dataset.modelKey = group.key;
    const heading = node("div", "model-cost-heading");
    heading.append(node("strong", "", group.model));
    const pricing = rows.find(row => row.pricing)?.pricing;
    const maker = pricing?.vendor || global.Workbench.pricing?.models?.find(row =>
      row.model === group.model.toLowerCase().split("/").at(-1))?.vendor;
    if (maker) {
      heading.prepend(brandIcon(maker));
      heading.append(node("small", "maker-label", maker));
    }
    const scope = node("button", "stat-scope-help", "?");
    scope.type = "button"; scope.dataset.statScope = "token-cost";
    scope.dataset.statLabelKey = "usageCostTab"; scope.setAttribute("aria-label", t("pricingScope"));
    heading.append(scope);
    const body = node("div", "source-rows");
    for (const row of rows) {
      const section = node("section", "route-block");
      section.dataset.channel = row.channel;
      const channel = node("div", "route-title");
      const tags = [];
      if (row.pricingPartial || row.partial && row.priced) tags.push(t("ledgerPartial"));
      if (row.allocated) tags.push(t("sourceAllocated"));
      if (row.accountCalibrated) tags.push(t("sourceCalibrated"));
      const provider = node("strong", "", sourceLabel(row.channel, t));
      provider.prepend(sourceIcon(row.channel));
      channel.append(provider);
      if (row.channel === "openai") provider.title = t("subscriptionUnverified");
      for (const tag of tags) channel.append(node("small", "", tag));
      channel.append(node("strong", "route-amount", amount(row, { t, usd })));
      const totals = node("div", "route-sum");
      totals.append(node("strong", "", (row.allocated ? "≈" : "") + tokens(row.tokens)), node("span", "", t("ledgerTokens")));
      const hit = row.inputTokens ? percent(row.cachedInputTokens * 100 / row.inputTokens) : "—";
      totals.append(node("small", "", t("modelCostHitRate") + " " + hit));
      const metrics = node("dl", "route-details");
      for (const [key, value] of [["priceInput", row.inputTokens], ["modelCostOutput", row.outputTokens],
        ["priceRead", row.cachedInputTokens], ["reasoningSubset", row.reasoningOutputTokens]]) {
        const stat = node("div");
        stat.append(node("dt", "", t(key)), node("dd", "", Number.isFinite(value) ? tokens(value) : "—"));
        metrics.append(stat);
      }
      section.append(channel, totals, metrics);
      body.append(section);
    }
    if (previous) {
      item.firstElementChild.replaceWith(heading);
      item.children[1].replaceWith(body);
    } else item.append(heading, body);

    const existing = item.querySelector(".model-cost-rate");
    if (pricing) {
      const details = existing || node("details", "model-cost-rate");
      const history = rateHistory(group.model, rows, t, usd);
      const summary = node("summary", "", history.length ? t("rateHistory") + " (" + t("priceUnit") + ")" : t("priceUnit"));
      details.replaceChildren(summary);
      if (history.length) details.append(...history);
      else details.append(rateDetails(pricing, t));
      if (!existing) {
        details.open = usageState.expanded.has(group.key);
        details.addEventListener("toggle", () => {
          if (details.isConnected) details.open ? usageState.expanded.add(group.key) : usageState.expanded.delete(group.key);
        });
        item.append(details);
      }
    } else existing?.remove();
    return item;
  }

  function usage({ models }, format) {
    const { t } = format;
    const state = usageState;
    const controls = get("modelCostFilters");
    const list = get("modelCostList");
    const signature = JSON.stringify([locale(), models, state.query, state.source]);
    if (signature === state.signature) return;
    const groups = usageGroups(models);
    const channels = [...new Set(groups.flatMap(group => group.rows.map(row => row.channel)))].sort();
    if (state.source && groups.length && !channels.includes(state.source)) state.source = "";
    const filters = JSON.stringify([locale(), channels]);
    const draw = () => {
      const term = queryKey(state.query);
      const focused = list.contains(document.activeElement) ? document.activeElement : null;
      const key = focused?.closest("article")?.dataset.modelKey;
      const existing = new Map([...list.children].map(card => [card.dataset.modelKey, card]));
      const cards = [];
      for (const group of groups) {
        const rows = group.rows.filter(row => (!state.source || row.channel === state.source) &&
          (!term || matchesModel({ model: group.model, vendor: row.pricing?.vendor || "" }, term) ||
            searchKey([row.provider, sourceLabel(row.channel, t)].join(" ")).includes(term)));
        if (rows.length) cards.push(usageCard(group, rows, format, existing.get(group.key)));
      }
      controls.querySelector("output").textContent = t("modelResults", { count: cards.length });
      controls.querySelector("button").disabled = !(state.query || state.source);
      if (!cards.length) cards.push(groups.length ? empty(t, reset) : node("p", "cost-empty", t("modelCostEmpty")));
      cardObserver.disconnect();
      syncRows(list, cards);
      sizeCards(cards);
      for (const card of cards) cardObserver.observe(card);
      if (key) cards.find(item => item.dataset.modelKey === key)
        ?.querySelector(focused.tagName === "SUMMARY" ? "summary" : "button")?.focus({ preventScroll: true });
    };
    const changed = () => { state.signature = ""; usage({ models }, format); };
    const reset = () => {
      state.query = ""; state.source = ""; state.filters = ""; changed(); controls.querySelector("input").focus();
    };
    if (filters !== state.filters) {
      const query = search(t("searchSource"), state.query, value => { state.query = value; state.redraw(); });
      const source = select(t("sourceColumn"), [["", t("allSources")], ...channels.map(key => [key, sourceLabel(key, t)])],
        state.source, value => { state.source = value; state.redraw(); });
      const editing = controls.querySelector("input") === document.activeElement;
      const selecting = controls.querySelector("select") === document.activeElement;
      const caret = editing && document.activeElement.selectionStart;
      controls.replaceChildren(query, source, node("output"), command(t("clearFilters"), () => state.clearAll()));
      if (editing) { query.focus({ preventScroll: true }); query.setSelectionRange(caret, caret); }
      if (selecting) source.focus({ preventScroll: true });
      state.filters = filters;
    }
    state.redraw = changed;
    state.clearAll = reset;
    draw(); state.signature = signature;
  }

  function focusModel(model, source = "") {
    usageState.query = model || ""; usageState.source = source;
    usageState.filters = ""; usageState.signature = "";
  }

  global.ModelExplorer = { catalog, initVendorDialog, closeVendor: () => closeVendor(), providers, toggleProviders, route, sourceLabel, usage, focusModel, sourceIcon };
})(window);
