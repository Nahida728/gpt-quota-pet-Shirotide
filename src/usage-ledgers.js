// The provider table, model cards and combined total project the same snapshot.
// Legacy manual records are never read, added to or written by the live ledger.
(function exposeUsageLedgers(root) {
  const MAX_ENTRIES = 500;
  const MAX_TOKENS = 1e15;
  const MAX_PRICE = 10000;
  const DEFAULTS = Object.freeze({ inputShare: 75, cacheHitRate: 50 });
  // Exact route ownership confirmed by the user on 2026-10-30. A model's
  // pricing vendor identifies its maker, not the gateway carrying these calls.
  const OBSERVED_PROVIDERS = Object.freeze({
    "z-ai/glm-5.3-free": "TokenRouter",
    "qwen/qwen3.8-max-free": "TokenRouter",
    "glm-5.3-flash": "TokenRouter"
  });
  const GATEWAYS = Object.freeze({
    tokenrouter: "TokenRouter", openrouter: "OpenRouter", "4router": "4Router", muzeai: "Muze AI",
    custom: "Other relays"
  });
  const nameKey = value => String(value ?? "").trim().toLowerCase();
  const UNITS = { k: 1e3, m: 1e6, b: 1e9, g: 1e9, t: 1e12, "千": 1e3, "万": 1e4, "百万": 1e6, "亿": 1e8 };

  const finite = value => Number.isFinite(value) ? value : null;
  const round6 = value => Math.round((value + Math.max(1, Math.abs(value)) * Number.EPSILON) * 1e6) / 1e6;
  const sum = (rows, key) => rows.reduce((total, row) => total + (Number.isFinite(row?.[key]) && row[key] > 0 ? row[key] : 0), 0);

  function parseAmount(value) {
    if (typeof value === "number") return Number.isFinite(value) && value >= 0 ? value : null;
    const text = String(value ?? "").trim().replace(/[,，\s_]/g, "").toLowerCase();
    const match = text.match(/^(\d+(?:\.\d+)?)(k|m|b|g|t|千|万|百万|亿)?$/);
    if (!match) return null;
    const result = Number(match[1]) * (match[2] ? UNITS[match[2]] : 1);
    return Number.isFinite(result) ? result : null;
  }

  function tokenCount(value) {
    if (value === null || value === undefined || value === "") return null;
    const amount = parseAmount(value);
    return amount === null ? null : Math.min(MAX_TOKENS, Math.round(amount));
  }

  function unitPrice(value) {
    if (value === null || value === undefined || value === "") return null;
    const amount = parseAmount(value);
    return amount === null || amount > MAX_PRICE ? null : round6(amount);
  }

  function percent(value, fallback) {
    if (value === null || value === undefined || value === "") return fallback;
    const amount = parseAmount(value);
    return amount === null || amount > 100 ? fallback : Math.round(amount * 10) / 10;
  }

  function label(value, max) {
    return String(value ?? "").replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, max);
  }

  function timestamp(value) {
    return Number.isFinite(value) && value > 0 && value < 8.64e15 ? Math.floor(value) : null;
  }

  function normalizeDefaults(value = {}) {
    return {
      inputShare: percent(value?.inputShare, DEFAULTS.inputShare),
      cacheHitRate: percent(value?.cacheHitRate, DEFAULTS.cacheHitRate)
    };
  }

  function normalizeEntry(value) {
    if (!value || typeof value !== "object") return null;
    const provider = label(value.provider, 60);
    const model = label(value.model, 80);
    if (!provider || !model) return null;
    const mode = value.mode === "estimate" ? "estimate" : "exact";
    const entry = {
      id: typeof value.id === "string" && /^[a-z0-9-]{6,64}$/.test(value.id) ? value.id : null,
      provider, model, mode,
      inputTokens: null, cachedInputTokens: null, outputTokens: null, totalTokens: null,
      inputShare: null, cacheHitRate: percent(value.cacheHitRate, null),
      requestCount: tokenCount(value.requestCount),
      inputPrice: unitPrice(value.inputPrice),
      cachedPrice: unitPrice(value.cachedPrice),
      cacheWriteInputTokens: tokenCount(value.cacheWriteInputTokens) ?? 0,
      cacheWritePrice: unitPrice(value.cacheWritePrice),
      outputPrice: unitPrice(value.outputPrice),
      createdAt: timestamp(value.createdAt),
      updatedAt: timestamp(value.updatedAt)
    };
    if (mode === "estimate") {
      entry.totalTokens = tokenCount(value.totalTokens);
      entry.inputShare = percent(value.inputShare, null);
      if (!(entry.totalTokens > 0)) return null;
    } else {
      entry.inputTokens = tokenCount(value.inputTokens) ?? 0;
      entry.outputTokens = tokenCount(value.outputTokens) ?? 0;
      const cached = tokenCount(value.cachedInputTokens);
      // Blank cache means "unknown": priced with the shared hit-rate default.
      entry.cachedInputTokens = cached === null ? null : Math.min(entry.inputTokens, cached);
      if (entry.cacheWriteInputTokens > entry.inputTokens - (entry.cachedInputTokens || 0)) return null;
      if (!(entry.inputTokens + entry.outputTokens > 0)) return null;
    }
    return entry;
  }

  function entryId(entry, index) {
    return "m-" + (entry.createdAt || 1).toString(36) + "-" + index.toString(36);
  }

  function normalizeManualLedger(value) {
    const entries = [];
    const seen = new Set();
    const source = Array.isArray(value?.entries) ? value.entries.slice(0, MAX_ENTRIES) : [];
    for (const item of source) {
      const entry = normalizeEntry(item);
      if (!entry) continue;
      if (!entry.id || seen.has(entry.id)) entry.id = entryId(entry, entries.length);
      seen.add(entry.id);
      entries.push(entry);
    }
    return { version: 1, defaults: normalizeDefaults(value?.defaults), entries };
  }

  function resolveEntry(entry, defaults = DEFAULTS) {
    const shared = normalizeDefaults(defaults);
    const estimated = entry.mode === "estimate";
    const inputShare = estimated ? entry.inputShare ?? shared.inputShare : null;
    const inputTokens = estimated ? Math.round(entry.totalTokens * inputShare / 100) : entry.inputTokens;
    const outputTokens = estimated ? entry.totalTokens - inputTokens : entry.outputTokens;
    const cacheEstimated = estimated || entry.cachedInputTokens === null;
    const hitRateUsed = cacheEstimated ? entry.cacheHitRate ?? shared.cacheHitRate : null;
    const cachedInputTokens = cacheEstimated
      ? Math.round(inputTokens * hitRateUsed / 100)
      : Math.min(inputTokens, entry.cachedInputTokens);
    const cacheWriteInputTokens = Math.min(entry.cacheWriteInputTokens || 0, Math.max(0, inputTokens - cachedInputTokens));
    const priced = entry.inputPrice !== null && entry.outputPrice !== null && (!cacheWriteInputTokens || entry.cacheWritePrice !== null);
    // Unknown cache-read prices are charged at the input rate, never as free.
    const cachedRate = entry.cachedPrice ?? entry.inputPrice;
    const estimatedCostUsd = priced
      ? round6(((inputTokens - cachedInputTokens - cacheWriteInputTokens) * entry.inputPrice + cachedInputTokens * cachedRate +
        cacheWriteInputTokens * entry.cacheWritePrice +
        outputTokens * entry.outputPrice) / 1e6)
      : null;
    return {
      id: entry.id, provider: entry.provider, model: entry.model, mode: entry.mode,
      inputTokens, cachedInputTokens, cacheWriteInputTokens, outputTokens, totalTokens: inputTokens + outputTokens,
      hitRate: inputTokens ? cachedInputTokens / inputTokens * 100 : 0,
      inputShareUsed: inputShare, hitRateUsed, estimated, cacheEstimated, priced, estimatedCostUsd,
      cachedPriceAssumed: priced && entry.cachedPrice === null && cachedInputTokens > 0,
      requestCount: entry.requestCount, entry
    };
  }

  function isNativeModel(model) {
    return ["openai", "subscription", "legacy"].includes(routeOf(model)) &&
      (model?.pricing?.vendor === "OpenAI" || Boolean(model?.accountCalibrated));
  }

  function observedProvider(model) {
    const key = nameKey(model);
    return Object.hasOwn(OBSERVED_PROVIDERS, key) ? OBSERVED_PROVIDERS[key] : null;
  }

  function routeOf(model) {
    if (observedProvider(model?.model)) return "tokenrouter";
    return model?.billingRoute || model?.usageSource || "legacy";
  }

  // Only known model slugs and closed provider IDs can cross the settings bridge.
  function normalizeAttribution(value, catalog) {
    const rules = {};
    if (value?.version !== 1 || !value.custom || typeof value.custom !== "object") return rules;
    for (const [key, rule] of Object.entries(value.custom)) {
      const model = nameKey(key);
      if (!Object.hasOwn(catalog, model)) continue;
      if (typeof rule === "string" && (rule === "unconfirmed" || Object.hasOwn(GATEWAYS, rule))) {
        rules[model] = rule;
      } else if (typeof rule?.first === "string" && typeof rule.rest === "string" &&
          Object.hasOwn(GATEWAYS, rule.first) && Object.hasOwn(GATEWAYS, rule.rest) && rule.first !== rule.rest &&
          Number.isSafeInteger(rule.tokens) && rule.tokens > 0 && rule.tokens <= MAX_TOKENS) {
        rules[model] = { first: rule.first, rest: rule.rest, tokens: rule.tokens };
      }
    }
    return rules;
  }

  // Split the aggregate, never its original per-call pricing. Output is the
  // remainder so each provider gets its exact Token budget after rounding.
  function allocateCustom(row, rule) {
    const input = sum([row], "inputTokens"), output = sum([row], "outputTokens");
    const total = input + output;
    const first = Math.min(rule.tokens, total);
    const weights = [first, total - first];
    const inputs = splitWeighted(input, weights);
    const outputs = weights.map((tokens, i) => tokens - inputs[i]);
    const cached = splitWeighted(Math.min(input, sum([row], "cachedInputTokens")), inputs);
    const writes = splitWeighted(Math.min(input - cached[0] - cached[1], sum([row], "cacheWriteInputTokens")),
      inputs.map((amount, i) => amount - cached[i]));
    const longWrites = splitWeighted(Math.min(writes[0] + writes[1], sum([row], "cacheWriteLongInputTokens")), writes);
    const reasoning = splitWeighted(Math.min(output, sum([row], "reasoningOutputTokens")), outputs);
    const requests = splitWeighted(row.requestCount, weights);
    const longRequests = splitWeighted(row.longContextRequests, requests);
    const costs = splitWeighted(row.estimatedCostUsd, weights, 1e6);
    return [rule.first, rule.rest].flatMap((billingRoute, i) => weights[i] ? [{
      ...row, billingRoute, allocated: true, inputTokens: inputs[i], outputTokens: outputs[i],
      rateCosts: Object.fromEntries(Object.entries(row.rateCosts || {}).map(([id, amount]) =>
        [id, splitWeighted(amount, weights, 1e6)[i]])),
      requestCount: requests[i], longContextRequests: longRequests[i],
      cachedInputTokens: cached[i], cacheWriteInputTokens: writes[i], cacheWriteLongInputTokens: longWrites[i],
      reasoningOutputTokens: Number.isFinite(row.reasoningOutputTokens) ? reasoning[i] : null,
      cacheHitRate: inputs[i] ? cached[i] / inputs[i] * 100 : 0, estimatedCostUsd: costs[i]
    }] : []);
  }

  function sourceRows(cost, rules = {}) {
    if (!cost?.available || !Array.isArray(cost.models)) return [];
    return cost.models.flatMap(row => {
      const key = nameKey(row?.model);
      if (!key || key === "unknown") return [];
      if (routeOf(row) !== "custom" || !Object.hasOwn(rules, key)) return [row];
      const rule = rules[key];
      return typeof rule === "string" ? [{ ...row, billingRoute: rule }] : allocateCustom(row, rule);
    });
  }

  function isGateway(row) {
    return Object.hasOwn(GATEWAYS, routeOf(row));
  }

  // Older rollouts can use different source labels for the same confirmed
  // route. Sum their already-priced calls, never price an aggregate as a call.
  function gatewayEntries(models) {
    const groups = new Map();
    for (const row of models) {
      if (!isGateway(row)) continue;
      const route = routeOf(row);
      const key = route + "|" + nameKey(row.model);
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(row);
    }
    const entries = [];
    for (const rows of groups.values()) {
      const route = routeOf(rows[0]);
      const inputTokens = sum(rows, "inputTokens"), outputTokens = sum(rows, "outputTokens");
      const totalTokens = inputTokens + outputTokens;
      if (!totalTokens) continue;
      const cachedInputTokens = Math.min(inputTokens, sum(rows, "cachedInputTokens"));
      const priced = rows.filter(row => row.priced && Number.isFinite(row.estimatedCostUsd));
      const partial = priced.length !== rows.length || rows.some(row => row.pricingPartial);
      const ratePeriods = [...new Set(rows.flatMap(row => row.ratePeriods || []))];
      const known = field => rows.every(row => Number.isFinite(row[field])) ? sum(rows, field) : null;
      entries.push({
        provider: GATEWAYS[route], route, billingRoute: route, model: rows[0].model,
        allocated: rows.some(row => row.allocated), readOnly: true,
        inputTokens, cachedInputTokens, outputTokens, totalTokens,
        cacheWriteInputTokens: sum(rows, "cacheWriteInputTokens"),
        cacheWriteLongInputTokens: sum(rows, "cacheWriteLongInputTokens"),
        reasoningOutputTokens: known("reasoningOutputTokens"),
        requestCount: known("requestCount"), longContextRequests: known("longContextRequests"),
        cacheHitRate: inputTokens ? cachedInputTokens / inputTokens * 100 : 0,
        pricing: rows.find(row => row.pricing)?.pricing,
        ratePeriods,
        rateCosts: Object.fromEntries(ratePeriods.map(id => [id, round6(sum(priced.map(row => row.rateCosts), id))])),
        priced: priced.length > 0, partial, pricingPending: rows.some(row => row.pricingPending),
        missingPriceComponents: [...new Set(rows.flatMap(row => row.missingPriceComponents || []))],
        estimatedCostUsd: priced.length ? round6(sum(priced, "estimatedCostUsd")) : null
      });
    }
    return entries;
  }

  function providerGroups(entries) {
    const providers = new Map();
    for (const entry of entries) {
      if (!providers.has(entry.route)) providers.set(entry.route, { route: entry.route, models: [] });
      providers.get(entry.route).models.push(entry);
    }
    const order = (a, b) => b.totalTokens - a.totalTokens;
    return [...providers.values()].map(({ route, models }) => ({
      route, models: models.sort(order), totalTokens: sum(models, "totalTokens"),
      estimatedCostUsd: models.some(model => model.priced) ? round6(sum(models, "estimatedCostUsd")) : null,
      partial: models.some(model => model.partial)
    })).sort(order);
  }


  function splitWeighted(amount, weights, precision = 1) {
    if (amount === 0) return weights.map(() => 0);
    const total = weights.reduce((a, b) => a + b, 0);
    if (!(total > 0) || !Number.isFinite(amount)) return weights.map(() => null);
    const budget = Math.round(amount * precision);
    if (!Number.isSafeInteger(budget)) return weights.map(weight => amount * weight / total);
    const parts = weights.map((weight, index) => { const exact = budget * (weight / total); return { index, units: Math.floor(exact), fraction: exact % 1 }; });
    const remaining = budget - parts.reduce((sum, part) => sum + part.units, 0);
    const order = parts.slice().sort((a, b) => b.fraction - a.fraction || a.index - b.index);
    for (let i = 0; i < remaining; i++) order[i % order.length].units++;
    return parts.map(part => part.units / precision);
  }

  function summarizeLedgers(usage = {}, cost = {}, rules = {}) {
    const rows = sourceRows(cost, rules);
    const observed = gatewayEntries(rows);
    const models = [...rows.filter(row => !isGateway(row)), ...observed];
    const accountTokens = finite(usage?.scope === "local" ? usage.accountLifetimeTokens : usage?.lifetimeTokens);
    const accountDays = finite(usage?.scope === "local" ? usage.accountWorkDays : usage?.totalWorkDays);
    const eligible = models.filter(isNativeModel);
    const attributed = eligible.filter(model => ["openai", "subscription"].includes(model.usageSource));
    const sample = attributed.length ? attributed : eligible;
    const native = sample.filter(model => model.priced && Number.isFinite(model.estimatedCostUsd));
    const nativeTokens = sum(native, "inputTokens") + sum(native, "outputTokens");
    const ratePerMillion = nativeTokens > 0 ? sum(native, "estimatedCostUsd") / nativeTokens * 1e6 : null;
    const officialCost = accountTokens !== null && ratePerMillion !== null ? round6(accountTokens * ratePerMillion / 1e6) : null;
    const official = {
      available: accountTokens !== null,
      cached: Boolean(usage?.scope === "local" ? usage.accountCached : usage?.cached),
      partial: sample.length > native.length || native.some(model => model.pricingPartial),
      tokens: accountTokens, workDays: accountDays, costUsd: officialCost,
      ratePerMillion: ratePerMillion === null ? null : round6(ratePerMillion),
      basisModels: native.length,
      dailyTokens: accountTokens !== null && accountDays > 0 ? accountTokens / accountDays : null,
      dailyCostUsd: officialCost !== null && accountDays > 0 ? officialCost / accountDays : null
    };

    const thirdParty = {
      tokens: sum(observed, "totalTokens"),
      costUsd: observed.some(row => row.priced) ? round6(sum(observed, "estimatedCostUsd")) : null,
      count: new Set(observed.map(row => nameKey(row.model))).size,
      unpriced: observed.filter(row => row.partial).length
    };
    const inputTokens = sum(models, "inputTokens") + (finite(cost?.unattributedInputTokens) || 0);
    const cachedInputTokens = sum(models, "cachedInputTokens") + (finite(cost?.unattributedCachedInputTokens) || 0);
    const outputTokens = sum(models, "outputTokens") + (finite(cost?.unattributedOutputTokens) || 0);
    const codexCost = official.costUsd;
    const combined = {
      available: official.available || observed.length > 0,
      tokens: official.tokens === null ? null : official.tokens + thirdParty.tokens,
      // These local counters remain inspectable but are not an account split.
      localInputTokens: inputTokens, localCachedInputTokens: cachedInputTokens, localOutputTokens: outputTokens,
      costUsd: codexCost === null && thirdParty.costUsd === null ? null : round6((codexCost || 0) + (thirdParty.costUsd || 0)),
      codex: { tokens: official.tokens, costUsd: codexCost, models: native.length },
      thirdParty,
      partial: codexCost === null || official.partial || thirdParty.unpriced > 0
    };

    // Allocate the existing account projection by the model sample; neither
    // headline nor the retained local ledger changes when grouping the preview.
    const projectedTokens = splitWeighted(official.tokens, native.map(model => sum([model], "inputTokens") + sum([model], "outputTokens")));
    const projectedCosts = splitWeighted(official.costUsd, native.map(model => model.estimatedCostUsd), 1e6);
    const compositionRows = [
      ...(official.available && native.length ? native.map((model, index) => ({
        key: model.model.toLocaleLowerCase(), label: model.model, group: "Codex", kind: "codex",
        tokens: projectedTokens[index], costUsd: projectedCosts[index], status: "priced", estimated: true,
        partial: Boolean(model.pricingPartial), usageSource: "account"
      })) : official.available ? [{ key: "codex:unknown", label: "Codex", group: "Codex", kind: "codex",
        tokens: official.tokens, costUsd: official.costUsd, status: "pending", estimated: true, usageSource: "account" }] : []),
      ...observed.map(entry => ({
        key: entry.model.toLocaleLowerCase(), label: entry.model, group: entry.provider, kind: "third-party",
        tokens: entry.totalTokens, costUsd: entry.estimatedCostUsd, usageSource: "gateway", route: entry.route,
        status: entry.priced ? "priced" : "unpriced", partial: entry.partial, estimated: true
      }))
    ];
    const grouped = new Map();
    for (const row of compositionRows) {
      const old = grouped.get(row.key);
      if (!old) { grouped.set(row.key, { ...row, providers: [row.group], sources: [row], partial: Boolean(row.partial || row.costUsd === null) }); continue; }
      old.sources.push(row);
      old.tokens = (old.tokens || 0) + (row.tokens || 0);
      old.costUsd = old.costUsd === null && row.costUsd === null ? null : round6((old.costUsd || 0) + (row.costUsd || 0));
      old.estimated ||= row.estimated; old.partial ||= Boolean(row.partial || row.costUsd === null);
      if (!old.providers.includes(row.group)) old.providers.push(row.group);
      if (old.kind !== row.kind) old.kind = "mixed";
      old.group = old.providers.join(" / ");
    }
    const composition = [...grouped.values()].sort((a, b) => (b.costUsd ?? -1) - (a.costUsd ?? -1) || b.tokens - a.tokens || a.label.localeCompare(b.label));

    return { official, combined, composition, observed, providers: providerGroups(observed), models };
  }

  const api = { routeOf, summarizeLedgers, isNativeModel, observedProvider, sourceRows, normalizeAttribution, nameKey, GATEWAYS };
  // Keep the old disk format readable by the backup tools only.
  if (typeof module !== "undefined" && module.exports) Object.assign(api, {
    DEFAULTS, MAX_ENTRIES, parseAmount, normalizeEntry, normalizeManualLedger, normalizeDefaults, resolveEntry
  });
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (root && typeof root === "object") root.UsageLedgers = api;
})(typeof window !== "undefined" ? window : null);
