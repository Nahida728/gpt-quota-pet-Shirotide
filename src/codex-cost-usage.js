const { persistedRolloutId, listRolloutFiles, RolloutInput, ScanBackoff } = require("./rollout-files");
const crypto = require("node:crypto");
const { StringDecoder } = require("node:string_decoder");
const { CostRecordProjector } = require("./cost-record-projector");
const { configuredSessionRoots, discoverCodexSources } = require("./codex-sources");
const { tokenUsageInfo, USAGE_RECORD_PATTERN, usageCounterValues, observeUsageMirror, reasoningCount } = require("./usage-record");
const { normalizeSource, providerSource, sourceKey, nativeChannel } = require("./usage-source");
const { calibrateCostSnapshot } = require("./cost-calibration");
const { localTokenUsageFromCost } = require("./token-usage");
const { adjustPeriods, periodQuote, restorePeriods, dailyRates } = require("./price-periods");
const { MODEL_PRICING, PRICING_DATE, getModelPricing, canonicalModelName, normalizeModelName, isThirdPartyModel, pricingShape, tierMultiplier, pricingCalendar, FAST_FACTORS, hasTierChange,
  normalizePricingUnits, priceUnits, usagePricingUnits, UNIT_KEYS } = require("./model-pricing-catalog");

const MAX_ROLLOUT_FILES = 1_000;
const MAX_ROLLOUT_FILE_BYTES = 512 * 1024 * 1024;
const MAX_ROLLOUT_TOTAL_BYTES = 2 * 1024 * 1024 * 1024;
const SCAN_CACHE_MS = 15 * 60 * 1_000;
const COST_SNAPSHOT_SCHEMA_VERSION = 7;
const { normalizeServiceTier, readServiceTier } = require("./task-telemetry");
const USAGE_ADAPTER_VERSION = 4;
const SOURCE_VERSION = 1;
const RATE_VERSION = 2;
const LONG_CONTEXT_THRESHOLD = 272_000;

function normalizeCount(value) {
  if (!Number.isFinite(value) || value < 0) return 0;
  return Math.min(Number.MAX_SAFE_INTEGER, Math.floor(value));
}

function safeAdd(left, right) {
  return Math.min(Number.MAX_SAFE_INTEGER, normalizeCount(left) + normalizeCount(right));
}

function normalizeUsage(value, cachedInputIsExclusive = false) {
  const reportedInputTokens = normalizeCount(value?.input_tokens ?? value?.prompt_tokens ?? value?.inputTokens);
  const reportedCachedInputTokens = normalizeCount(
    value?.cached_input_tokens ?? value?.cache_read_input_tokens ?? value?.input_tokens_details?.cached_tokens ?? value?.prompt_tokens_details?.cached_tokens ?? value?.cachedInputTokens
  );
  const reportedLongWrite = normalizeCount(value?.cache_write_1h_input_tokens ?? value?.cache_write_12h_input_tokens ?? value?.cache_creation?.ephemeral_1h_input_tokens ?? value?.cacheWriteLongInputTokens);
  const shortWrite = normalizeCount(value?.cache_write_5m_input_tokens ?? value?.cache_write_30m_input_tokens ?? value?.cache_creation?.ephemeral_5m_input_tokens);
  const reportedCacheWrite = normalizeCount(value?.cache_write_input_tokens ?? value?.cache_creation_input_tokens ?? value?.cacheWriteInputTokens ?? safeAdd(shortWrite, reportedLongWrite));
  const outputTokens = normalizeCount(value?.output_tokens ?? value?.completion_tokens ?? value?.outputTokens);
  const explicitExclusive = value?.cache_read_input_tokens !== undefined || value?.cache_creation_input_tokens !== undefined;
  const exclusive = explicitExclusive ||
    ((reportedCachedInputTokens > 0 || reportedCacheWrite > 0) && value?.total_tokens === reportedInputTokens + reportedCachedInputTokens + reportedCacheWrite + outputTokens) ||
    (cachedInputIsExclusive && value?.total_tokens !== reportedInputTokens + outputTokens);
  const inputTokens = exclusive
    ? safeAdd(safeAdd(reportedInputTokens, reportedCachedInputTokens), reportedCacheWrite)
    : reportedInputTokens;
  const cachedInputTokens = Math.min(inputTokens, reportedCachedInputTokens);
  const cacheWriteInputTokens = Math.min(
    Math.max(0, inputTokens - cachedInputTokens),
    reportedCacheWrite
  );
  return {
    inputTokens,
    cachedInputTokens,
    cacheWriteInputTokens,
    cacheWriteLongInputTokens: Math.min(cacheWriteInputTokens, reportedLongWrite),
    outputTokens,
    reasoningOutputTokens: Math.min(outputTokens, normalizeCount(
      reasoningCount(value) ?? value?.reasoningOutputTokens
    ))
  };
}

function calculateUsageCost(model, value, serviceTier = null, at) {
  const quote = usageQuote(model, value, serviceTier, at);
  return quote?.cost == null ? null : quote;
}

// Keep every weighted input class even when its rate is unpublished. Otherwise
// a second, priced call can make an incomplete subtotal look fully priced.
function usageQuote(model, value, serviceTier, at) {
  const pricing = getModelPricing(model, at);
  if (!pricing) return null;
  const usage = normalizeUsage(
    value,
    isThirdPartyModel(model) && Object.hasOwn(value || {}, "input_tokens")
  );
  const { units, isLongContext } = usagePricingUnits(pricing, usage);
  const multiplier = tierMultiplier(model, serviceTier, at);
  if (multiplier === null || pricing.ratePeriod && at !== undefined && !Number.isFinite(at)) {
    return { cost: null, isLongContext, untimed: true, pricingShape: pricingShape(pricing) };
  }
  for (const key of UNIT_KEYS) units[key] *= multiplier;
  const cost = priceUnits(pricing, units, Number(isLongContext));
  return {
    cost,
    isLongContext,
    pricing,
    periodUnits: pricing.ratePeriod && Number.isFinite(at) ? { [pricing.ratePeriod]: units } : undefined,
    pricingUnits: units,
    pricingShape: pricingShape(pricing)
  };
}

function usageSignature(info) {
  const total = info?.total_token_usage;
  const last = info?.last_token_usage;
  if (!total || !last) return null;
  return crypto.createHash("sha256").update(usageCounterValues(total).concat(usageCounterValues(last)).join(":")).digest("hex");
}

function normalizedUsageDay(value) {
  if (typeof value !== "string") return null;
  const day = value.slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return null;
  const timestamp = Date.parse(`${day}T00:00:00Z`);
  return Number.isFinite(timestamp) && new Date(timestamp).toISOString().slice(0, 10) === day
    ? day
    : null;
}

function usageTime(stamp, model, tier) {
  const date = normalizedUsageDay(stamp);
  const ms = date && /T\d\d:\d\d(?::\d\d(?:\.\d+)?)?(?:Z|[+-]\d\d:\d\d)$/i.test(stamp)
    ? Date.parse(stamp) : null;
  if (Number.isFinite(ms)) return { day: new Date(ms).toISOString().slice(0, 10), at: ms };
  if (!date || stamp !== date) return { day: null, at: null };
  const calendar = pricingCalendar(model);
  const start = Date.parse(date + "T00:00:00Z");
  const certain = (!calendar || dailyRates(model, date, calendar).size === 1) &&
    tierMultiplier(model, tier, start) === tierMultiplier(model, tier, start + 86400000 - 1);
  return { day: date, at: certain ? start : null };
}

function createUnattributedUsage() {
  return {
    inputTokens: 0,
    cachedInputTokens: 0,
    cacheWriteInputTokens: 0,
    outputTokens: 0,
    reasoningOutputTokens: 0,
    requestCount: 0
  };
}

function createAccumulator() {
  return {
    activeModel: "unknown",
    usageSource: "legacy",
    seenUsage: new Set(),
    usageMirrors: {},
    models: new Map(),
    unattributedUsage: createUnattributedUsage(),
    dailyUsage: new Map(),
    invalidLines: 0,
    duplicateEvents: 0
  };
}

function getDailyUsage(accumulator, day) {
  if (!day) return null;
  const existing = accumulator.dailyUsage.get(day);
  if (existing) return existing;
  const created = {
    date: day,
    models: new Map(),
    unattributedUsage: createUnattributedUsage()
  };
  accumulator.dailyUsage.set(day, created);
  return created;
}

function addUnattributedToTarget(target, usage) {
  target.inputTokens = safeAdd(target.inputTokens, usage.inputTokens);
  target.cachedInputTokens = safeAdd(target.cachedInputTokens, usage.cachedInputTokens);
  target.cacheWriteInputTokens = safeAdd(target.cacheWriteInputTokens, usage.cacheWriteInputTokens);
  target.outputTokens = safeAdd(target.outputTokens, usage.outputTokens);
  target.reasoningOutputTokens = safeAdd(
    target.reasoningOutputTokens,
    usage.reasoningOutputTokens
  );
  target.requestCount = safeAdd(target.requestCount, 1);
}

function addUnattributedUsage(accumulator, rawUsage, day = null) {
  const usage = normalizeUsage(rawUsage);
  if (!usage.inputTokens && !usage.outputTokens && !usage.cacheWriteInputTokens) return;
  addUnattributedToTarget(accumulator.unattributedUsage, usage);
  const daily = getDailyUsage(accumulator, day);
  if (daily) addUnattributedToTarget(daily.unattributedUsage, usage);
}

function addUsageToModels(models, modelName, usage, cost, usageSource) {
  const key = sourceKey({ model: modelName, usageSource });
  const entry = models.get(key) || {
    model: modelName, usageSource,
    inputTokens: 0,
    cachedInputTokens: 0,
    cacheWriteInputTokens: 0,
    cacheWriteLongInputTokens: 0,
    outputTokens: 0,
    reasoningOutputTokens: 0,
    requestCount: 0,
    longContextRequests: 0,
    estimatedCostUsd: 0,
    pricingUnits: Object.fromEntries(UNIT_KEYS.map(key => [key, 0])),
    priced: Boolean(cost)
  };
  entry.inputTokens = safeAdd(entry.inputTokens, usage.inputTokens);
  entry.cachedInputTokens = safeAdd(entry.cachedInputTokens, usage.cachedInputTokens);
  entry.cacheWriteInputTokens = safeAdd(
    entry.cacheWriteInputTokens,
    usage.cacheWriteInputTokens
  );
  entry.cacheWriteLongInputTokens = safeAdd(entry.cacheWriteLongInputTokens, usage.cacheWriteLongInputTokens);
  entry.outputTokens = safeAdd(entry.outputTokens, usage.outputTokens);
  entry.reasoningOutputTokens = safeAdd(
    entry.reasoningOutputTokens,
    usage.reasoningOutputTokens
  );
  entry.requestCount = safeAdd(entry.requestCount, 1);
  if (cost) {
    if (cost.untimed) entry.untimedRequests = (entry.untimedRequests || 0) + 1;
    else if (cost.cost === null) entry.pricingPending = true;
    else entry.estimatedCostUsd += cost.cost;
    if (entry.pricingUnits && cost.pricingUnits) for (const key of UNIT_KEYS) entry.pricingUnits[key] += cost.pricingUnits[key];
    adjustPeriods(entry, cost.periodUnits);
    entry.pricingShape = cost.pricingShape;
    if (cost.isLongContext) entry.longContextRequests += 1;
  }
  models.set(key, entry);
}

function addUsage(accumulator, model, usage, day, serviceTier, usageSource, at) {
  if (!usage.inputTokens && !usage.outputTokens && !usage.cacheWriteInputTokens) return;
  const modelName = normalizeModelName(model);
  const quote = usageQuote(modelName, usage, serviceTier, at);
  addUsageToModels(accumulator.models, modelName, usage, quote, usageSource);
  const daily = getDailyUsage(accumulator, day);
  if (daily) addUsageToModels(daily.models, modelName, usage, quote, usageSource);
}

function removeMirrorContribution(accumulator, contribution) {
  const { model, day, usage } = contribution;
  const remove = target => {
    if (!target) return;
    for (const [key, count] of Object.entries(usage)) target[key] = Math.max(0, (target[key] || 0) - count);
    target.requestCount = Math.max(0, target.requestCount - 1);
    if (model !== "unknown") {
      const cost = usageQuote(model, usage, contribution.serviceTier, contribution.at);
      if (cost) {
        target.estimatedCostUsd = Math.max(0, (target.estimatedCostUsd || 0) - (cost.cost ?? 0));
        adjustPeriods(target, cost.periodUnits, -1);
        if (cost.untimed) target.untimedRequests = Math.max(0, (target.untimedRequests || 0) - 1);
        if (target.pricingUnits && cost.pricingUnits) for (const key of UNIT_KEYS) {
          target.pricingUnits[key] = Math.max(0, target.pricingUnits[key] - cost.pricingUnits[key]);
        }
        if (cost.isLongContext) target.longContextRequests = Math.max(0, target.longContextRequests - 1);
      }
    }
  };
  remove(model === "unknown" ? accumulator.unattributedUsage : accumulator.models.get(sourceKey(contribution)));
  const daily = day && accumulator.dailyUsage.get(day);
  if (daily) remove(model === "unknown" ? daily.unattributedUsage : daily.models.get(sourceKey(contribution)));
  accumulator.duplicateEvents += 1;
}

// A mirrored usage record can be the only copy carrying the actual service tier.
function applyMirrorTier(accumulator, kept, tier) {
  if (!kept || kept.explicitTier || !tier || kept.model === "unknown") return;
  const before = usageQuote(kept.model, kept.usage, kept.serviceTier, kept.at);
  const after = usageQuote(kept.model, kept.usage, tier, kept.at);
  if (!before || !after) return;
  for (const target of [accumulator.models.get(sourceKey(kept)), accumulator.dailyUsage.get(kept.day)?.models.get(sourceKey(kept))]) {
    if (!target) continue;
    target.estimatedCostUsd = Math.max(0, (target.estimatedCostUsd || 0) + (after.cost || 0) - (before.cost || 0));
    if (before.untimed !== after.untimed) {
      target.untimedRequests = Math.max(0, (target.untimedRequests || 0) + (after.untimed ? 1 : -1));
    }
    adjustPeriods(target, before.periodUnits, -1);
    adjustPeriods(target, after.periodUnits);
    if (target.pricingUnits) for (const key of UNIT_KEYS) {
      target.pricingUnits[key] += (after.pricingUnits?.[key] || 0) - (before.pricingUnits?.[key] || 0);
    }
  }
  kept.serviceTier = tier;
  kept.explicitTier = tier;
}

function consumeRolloutLine(accumulator, line) {
  if (typeof line !== "string" || !line) return;

  if (/"type"\s*:\s*"(?:session_meta|turn_context|thread_settings_applied|task_started)"/.test(line)) {
    try {
      const record = JSON.parse(line);
      if (record?.type === "session_meta") {
        accumulator.usageSource = providerSource(record.payload);
      } else if (record?.type === "turn_context") {
        accumulator.usageSource = providerSource(record.payload, accumulator.usageSource);
        accumulator.activeModel = normalizeModelName(record?.payload?.model);
        accumulator.turnTier = readServiceTier(record) ?? accumulator.startTier;
      } else if (record?.type === "event_msg" && record.payload?.type === "task_started") {
        accumulator.usageSource = providerSource(record.payload, accumulator.usageSource);
        accumulator.activeModel = "unknown";
        accumulator.startTier = normalizeServiceTier(record.payload.service_tier ?? record.payload.serviceTier);
        accumulator.turnTier = accumulator.startTier;
      } else if (record?.type === "event_msg" && record.payload?.type === "thread_settings_applied") {
        accumulator.usageSource = providerSource(record.payload.thread_settings, accumulator.usageSource);
        accumulator.appliedTier = readServiceTier(record, accumulator.appliedTier);
      }
    } catch {
      accumulator.invalidLines += 1;
    }
    return;
  }

  if (!USAGE_RECORD_PATTERN.test(line)) {
    return;
  }

  try {
    const record = JSON.parse(line);
    const info = tokenUsageInfo(record);
    if (!info) return;
    const signature = usageSignature(info);
    const exactDuplicate = Boolean(signature && accumulator.seenUsage.has(signature));
    const callModel = record.type === "token_usage_record" ? normalizeModelName(record.payload?.model) : "unknown";
    const model = callModel === "unknown" ? accumulator.activeModel : callModel;
    const usageSource = providerSource(record.payload, accumulator.usageSource);
    const usage = normalizeUsage(info.last_token_usage, isThirdPartyModel(model));
    const explicitTier = normalizeServiceTier(info.service_tier ?? info.serviceTier);
    const serviceTier = explicitTier ?? accumulator.turnTier ?? accumulator.appliedTier;
    const { day, at } = usageTime(record.timestamp, model, serviceTier);
    const contribution = usage.inputTokens || usage.outputTokens || usage.cacheWriteInputTokens
      ? { model, usageSource, day, at, usage, serviceTier, explicitTier, signature } : null;
    const mirror = observeUsageMirror(accumulator.usageMirrors, record, contribution, exactDuplicate);
    if (mirror.rollback) {
      removeMirrorContribution(accumulator, mirror.rollback);
      applyMirrorTier(accumulator, mirror.rollback.kept, mirror.rollback.explicitTier);
    }
    if (contribution && accumulator.usageMirrors.pending === contribution && explicitTier && accumulator.lastCharge) {
      contribution.kept = { ...accumulator.lastCharge };
    }
    if (signature) accumulator.seenUsage.add(signature);
    if (exactDuplicate || mirror.duplicate) {
      if (mirror.duplicate || accumulator.lastCharge?.signature === signature) applyMirrorTier(accumulator, accumulator.lastCharge, explicitTier);
      accumulator.duplicateEvents += 1;
      return;
    }
    accumulator.lastCharge = contribution ? { model, usageSource, day, at, usage, serviceTier, explicitTier, signature } : null;
    if (model === "unknown") {
      addUnattributedUsage(accumulator, info?.last_token_usage, day);
    } else {
      addUsage(accumulator, model, usage, day, serviceTier, usageSource, at);
    }
  } catch {
    accumulator.invalidLines += 1;
  }
}

function finalizeModels(models) {
  return [...models.values()].map(entry => {
    const pricing = getModelPricing(entry.model);
    const missingTime = entry.untimedRequests > 0;
    const priced = Boolean(pricing) && !entry.pricingPending && (!missingTime || entry.untimedRequests < entry.requestCount);
    const cacheHitRate = entry.inputTokens
      ? entry.cachedInputTokens / entry.inputTokens * 100
      : 0;
    return {
      ...entry,
      priced,
      ...(missingTime ? { pricingPartial: priced, periodPending: true } : {}),
      estimatedCostUsd: priced ? Number((entry.estimatedCostUsd || 0).toFixed(6)) : null,
      cacheHitRate: Number(cacheHitRate.toFixed(2)),
      pricing: publicPricing(pricing)
    };
  }).sort((left, right) => {
    if (left.priced !== right.priced) return left.priced ? -1 : 1;
    const costDifference = (right.estimatedCostUsd || 0) - (left.estimatedCostUsd || 0);
    if (costDifference) return costDifference;
    return (right.inputTokens + right.outputTokens) - (left.inputTokens + left.outputTokens);
  });
}

function prefixedUnattributedUsage(value) {
  return {
    unattributedInputTokens: normalizeCount(value?.inputTokens),
    unattributedCachedInputTokens: normalizeCount(value?.cachedInputTokens),
    unattributedCacheWriteInputTokens: normalizeCount(value?.cacheWriteInputTokens),
    unattributedOutputTokens: normalizeCount(value?.outputTokens),
    unattributedReasoningOutputTokens: normalizeCount(value?.reasoningOutputTokens),
    unattributedRequestCount: normalizeCount(value?.requestCount)
  };
}

function finalizeAccumulator(accumulator, metadata = {}) {
  const models = finalizeModels(accumulator.models);
  const dailyUsage = [...accumulator.dailyUsage.values()]
    .map(row => ({
      date: row.date,
      models: finalizeModels(row.models),
      ...prefixedUnattributedUsage(row.unattributedUsage)
    }))
    .sort((left, right) => left.date.localeCompare(right.date));
  const estimatedCostUsd = models.reduce(
    (total, model) => total + (model.estimatedCostUsd || 0),
    0
  );
  return {
    scanned: true,
    pricingDate: PRICING_DATE,
    estimatedCostUsd: Number(estimatedCostUsd.toFixed(6)),
    hasUnpricedModels: models.some(model => !model.priced || model.pricingPartial),
    hasUnattributedUsage: accumulator.unattributedUsage.requestCount > 0,
    unattributedInputTokens: accumulator.unattributedUsage.inputTokens,
    unattributedCachedInputTokens: accumulator.unattributedUsage.cachedInputTokens,
    unattributedCacheWriteInputTokens: accumulator.unattributedUsage.cacheWriteInputTokens,
    unattributedOutputTokens: accumulator.unattributedUsage.outputTokens,
    unattributedReasoningOutputTokens: accumulator.unattributedUsage.reasoningOutputTokens,
    unattributedRequestCount: accumulator.unattributedUsage.requestCount,
    models,
    dailyUsage,
    filesScanned: normalizeCount(metadata.filesScanned),
    truncated: Boolean(metadata.truncated),
    duplicateEvents: normalizeCount(accumulator.duplicateEvents),
    observedAt: normalizeCount(metadata.observedAt ?? Date.now())
  };
}

function modelEvidence(value) {
  const model = normalizeCostModel(value);
  if (model.priced) return model.estimatedCostUsd || 0;
  return model.inputTokens + model.outputTokens + model.cacheWriteInputTokens;
}

function combineModels(modelCollections, mode = "sum") {
  const combined = new Map();
  for (const models of Array.isArray(modelCollections) ? modelCollections : []) {
    for (const rawModel of Array.isArray(models) ? models : []) {
      const model = normalizeCostModel(rawModel);
      const existing = combined.get(sourceKey(model));
      if (mode === "max") {
        if (!existing || modelEvidence(model) > modelEvidence(existing)) {
          combined.set(sourceKey(model), model);
        }
        continue;
      }
      const timed = Boolean(pricingCalendar(model.model) || model.untimedRequests || existing?.untimedRequests);
      const entry = existing || {
        ...model,
        inputTokens: 0,
        cachedInputTokens: 0,
        cacheWriteInputTokens: 0,
        cacheWriteLongInputTokens: 0,
        outputTokens: 0,
        reasoningOutputTokens: 0,
        requestCount: 0,
        longContextRequests: 0,
        pricingUnits: model.pricingUnits || timed ? Object.fromEntries(UNIT_KEYS.map(key => [key, 0])) : null,
        periodUnits: undefined,
        estimatedCostUsd: null,
        untimedRequests: 0,
        retainedCostUsd: undefined,
        priced: false
      };
      entry.pricingPending = Boolean(entry.pricingPending || model.pricingPending);
      entry.untimedRequests = safeAdd(entry.untimedRequests, model.untimedRequests);
      if (Number.isFinite(model.retainedCostUsd)) entry.retainedCostUsd = (entry.retainedCostUsd || 0) + model.retainedCostUsd;
      if (model.periodPending) entry.periodPending = true;
      if (model.pricingPartial || timed && !model.priced) entry.pricingPartial = true;
      entry.inputTokens = safeAdd(entry.inputTokens, model.inputTokens);
      entry.cachedInputTokens = safeAdd(entry.cachedInputTokens, model.cachedInputTokens);
      entry.cacheWriteInputTokens = safeAdd(
        entry.cacheWriteInputTokens,
        model.cacheWriteInputTokens
      );
      entry.cacheWriteLongInputTokens = safeAdd(entry.cacheWriteLongInputTokens, model.cacheWriteLongInputTokens);
      if (!timed || model.priced) {
        adjustPeriods(entry, model.periodUnits);
        if (entry.pricingUnits && model.pricingUnits) {
          for (const key of UNIT_KEYS) entry.pricingUnits[key] += model.pricingUnits[key];
          entry.pricingShape = model.pricingShape;
        } else entry.pricingUnits = null;
      }
      entry.outputTokens = safeAdd(entry.outputTokens, model.outputTokens);
      entry.reasoningOutputTokens = safeAdd(
        entry.reasoningOutputTokens,
        model.reasoningOutputTokens
      );
      entry.requestCount = safeAdd(entry.requestCount, model.requestCount);
      entry.longContextRequests = safeAdd(
        entry.longContextRequests,
        model.longContextRequests
      );
      if (model.priced) {
        entry.priced = true;
        entry.estimatedCostUsd = (entry.estimatedCostUsd || 0) + model.estimatedCostUsd;
      }
      combined.set(sourceKey(model), entry);
    }
  }
  return [...combined.values()].map(model => normalizeCostModel({
    ...model,
    estimatedCostUsd: model.priced && (!model.pricingPending || model.pricingPartial)
      ? Number((model.estimatedCostUsd || 0).toFixed(6))
      : null
  })).sort((left, right) => {
    if (left.priced !== right.priced) return left.priced ? -1 : 1;
    const costDifference = (right.estimatedCostUsd || 0) - (left.estimatedCostUsd || 0);
    if (costDifference) return costDifference;
    return (right.inputTokens + right.outputTokens) - (left.inputTokens + left.outputTokens);
  });
}

function modelsContainAtLeast(candidateModels, floorModels) {
  const candidates = new Map(
    combineModels([candidateModels], "max").map(model => [sourceKey(model), model])
  );
  return combineModels([floorModels], "max").every(floor => {
    const candidate = candidates.get(sourceKey(floor));
    return candidate && modelEvidence(candidate) >= modelEvidence(floor);
  });
}

function sumUnattributedUsage(values) {
  const total = {
    unattributedInputTokens: 0,
    unattributedCachedInputTokens: 0,
    unattributedCacheWriteInputTokens: 0,
    unattributedOutputTokens: 0,
    unattributedReasoningOutputTokens: 0,
    unattributedRequestCount: 0
  };
  for (const value of Array.isArray(values) ? values : []) {
    for (const key of Object.keys(total)) {
      total[key] = safeAdd(total[key], value?.[key]);
    }
  }
  return total;
}

function createTaskCostCounter(appliedTier) {
  const accumulator = createAccumulator();
  accumulator.appliedTier = normalizeServiceTier(appliedTier);
  return {
    consume(line) { consumeRolloutLine(accumulator, line); },
    total() { return finalizeAccumulator(accumulator).estimatedCostUsd; },
    summary() { return finalizeAccumulator(accumulator); }
  };
}

function summarizeRolloutLines(files, now = Date.now()) {
  const snapshots = [];
  for (const file of Array.isArray(files) ? files : []) {
    const accumulator = createAccumulator();
    accumulator.appliedTier = normalizeServiceTier(file.appliedTier);
    for (const line of Array.isArray(file?.lines) ? file.lines : []) {
      consumeRolloutLine(accumulator, line);
    }
    snapshots.push(finalizeAccumulator(accumulator, { observedAt: now }));
  }
  const models = combineModels(snapshots.map(snapshot => snapshot.models));
  const unattributedUsage = sumUnattributedUsage(snapshots);
  return {
    scanned: true,
    schemaVersion: COST_SNAPSHOT_SCHEMA_VERSION,
    usageAdapterVersion: USAGE_ADAPTER_VERSION,
    pricingDate: PRICING_DATE,
    estimatedCostUsd: Number(models.reduce(
      (total, model) => total + (model.estimatedCostUsd || 0),
      0
    ).toFixed(6)),
    hasUnpricedModels: models.some(model => !model.priced || model.pricingPartial),
    hasUnattributedUsage: unattributedUsage.unattributedRequestCount > 0,
    ...unattributedUsage,
    models,
    dailyUsage: combineDailyUsage(snapshots.map(snapshot => snapshot.dailyUsage)),
    filesScanned: Array.isArray(files) ? files.length : 0,
    truncated: false,
    duplicateEvents: snapshots.reduce(
      (total, snapshot) => safeAdd(total, snapshot.duplicateEvents),
      0
    ),
    observedAt: now
  };
}

function rolloutFingerprint(file) {
  return crypto
    .createHash("sha256")
    .update(`${file.compressed ? "z:" : ""}${normalizeCount(file?.size)}:${normalizeCount(file?.mtimeMs)}`)
    .digest("hex");
}

function normalizeDailyUsageRows(value) {
  const rows = [];
  for (const rawRow of Array.isArray(value) ? value.slice(0, 10_000) : []) {
    const date = normalizedUsageDay(rawRow?.date);
    if (!date || !Array.isArray(rawRow?.models)) continue;
    const normalizedModels = rawRow.models.slice(0, 512).map(row => normalizeCostModel(row, date));
    const unknownModels = normalizedModels.filter(model => model.model === "unknown");
    rows.push({
      date,
      models: normalizedModels.filter(model => model.model !== "unknown"),
      ...normalizeUnattributedUsage(rawRow, unknownModels)
    });
  }
  return combineDailyUsage([rows]);
}

function combineDailyUsage(collections) {
  const grouped = new Map();
  for (const rows of Array.isArray(collections) ? collections : []) {
    for (const row of Array.isArray(rows) ? rows : []) {
      const date = normalizedUsageDay(row?.date);
      if (!date) continue;
      const existing = grouped.get(date) || { date, modelCollections: [], values: [] };
      existing.modelCollections.push(row.models);
      existing.values.push(row);
      grouped.set(date, existing);
    }
  }
  return [...grouped.values()].map(group => ({
    date: group.date,
    models: combineModels(group.modelCollections),
    ...sumUnattributedUsage(group.values)
  })).sort((left, right) => left.date.localeCompare(right.date));
}

function normalizeModelTotals(models, dailyUsage) {
  const bySource = new Map();
  for (const day of dailyUsage) for (const row of day.models) {
    const key = sourceKey(row);
    if (!bySource.has(key)) bySource.set(key, []);
    bySource.get(key).push(row);
  }
  return models.slice(0, 512).map(row => normalizeCostModel(
    row?.model ? restorePeriods(row, bySource.get(sourceKey(row))) : row
  ));
}

// Legacy per-file amounts were rounded before summation. Recover a failed
// daily check from those smaller rows only when all physical counters match.
function recoverTimedDays(days, entries) {
  const pending = new Map();
  for (const day of days) for (const row of day.models) {
    if (row.periodPending && pricingCalendar(row.model)) pending.set(day.date + sourceKey(row), []);
  }
  if (!pending.size || !entries.length) return;
  for (const entry of entries) for (const day of entry.dailyUsage) for (const row of day.models) {
    pending.get(day.date + sourceKey(row))?.push(row);
  }
  for (const day of days) day.models = day.models.map(row => {
    const parts = pending.get(day.date + sourceKey(row));
    if (!parts?.length) return row;
    const restored = restorePeriods(row, parts);
    return restored === row ? row : normalizeCostModel(restored, day.date);
  });
}

function normalizeRolloutEntry(value) {
  if (
    !value ||
    typeof value !== "object" ||
    typeof value.id !== "string" ||
    !/^[a-f0-9]{64}$/.test(value.id) ||
    typeof value.fingerprint !== "string" ||
    !/^[a-f0-9]{64}$/.test(value.fingerprint) ||
    !Array.isArray(value.models) ||
    !Array.isArray(value.dailyUsage)
  ) return null;
  const dailyUsage = normalizeDailyUsageRows(value.dailyUsage);
  const normalizedModels = normalizeModelTotals(value.models, dailyUsage);
  const unknownModels = normalizedModels.filter(model => model.model === "unknown");
  const unattributedUsage = normalizeUnattributedUsage(value, unknownModels);
  return {
    id: value.id,
    fingerprint: value.fingerprint,
    size: normalizeCount(value.size),
    models: normalizedModels.filter(model => model.model !== "unknown"),
    dailyUsage,
    ...unattributedUsage,
    duplicateEvents: normalizeCount(value.duplicateEvents),
    observedAt: normalizeCount(value.observedAt),
    byteOffset: Number.isSafeInteger(value.byteOffset) && value.byteOffset >= 0 ? value.byteOffset : null,
    scanComplete: value.scanComplete !== false,
    scanState: value.scanState && typeof value.scanState === "object" ? value.scanState : null,
    scanEpoch: normalizeCount(value.scanEpoch),
    sourceVersion: normalizeCount(value.sourceVersion),
    rateVersion: normalizeCount(value.rateVersion),
    compressed: Boolean(value.compressed),
    sourceDeferred: Boolean(value.sourceDeferred),
    usageAdapterVersion: normalizeCount(value.usageAdapterVersion)
  };
}

function preferRolloutEntry(existing, candidate) {
  if (!existing) return candidate;
  if (!candidate) return existing;
  if ((candidate.scanEpoch || 0) !== (existing.scanEpoch || 0)) return (candidate.scanEpoch || 0) > (existing.scanEpoch || 0) ? candidate : existing;
  if (candidate.sourceVersion !== existing.sourceVersion) return candidate.sourceVersion > existing.sourceVersion ? candidate : existing;
  if (candidate.fingerprint === existing.fingerprint && candidate.scanComplete && existing.scanComplete &&
      candidate.rateVersion !== existing.rateVersion) return candidate.rateVersion > existing.rateVersion ? candidate : existing;
  if (candidate.scanState && existing.scanState && candidate.byteOffset !== existing.byteOffset) return candidate.byteOffset > existing.byteOffset ? candidate : existing;
  if (candidate.fingerprint === existing.fingerprint) {
    return candidate.observedAt >= existing.observedAt ? candidate : existing;
  }
  if (
    candidate.size >= existing.size &&
    modelsContainAtLeast(candidate.models, existing.models)
  ) return candidate;
  return existing;
}

function coversRecordedVolume(candidate, old) {
  const totals = row => [row.unattributedInputTokens, row.unattributedOutputTokens]
    .map((n, i) => row.models.reduce((sum, model) => sum + (i ? model.outputTokens : model.inputTokens), n || 0));
  const current = totals(candidate);
  return totals(old).every((value, i) => current[i] >= value);
}

function acceptRollout(existing, candidate, manualRebuild = false) {
  if (!existing || manualRebuild || !candidate.scanComplete) return candidate;
  const previousBytes = existing.byteOffset ?? existing.size;
  const shorter = candidate.byteOffset < previousBytes;
  // Archive compaction may have removed the beginning of a conversation.
  // Do not replace richer counters or assign the missing portion to a route.
  if ((!shorter && existing.usageAdapterVersion !== USAGE_ADAPTER_VERSION) ||
      coversRecordedVolume(candidate, existing)) return candidate;
  const retained = models => models.map(row => row.usageSource && row.usageSource !== "legacy"
    ? row : { ...row, usageSource: "unknown" });
  return { ...existing, models: retained(existing.models),
    dailyUsage: existing.dailyUsage.map(day => ({ ...day, models: retained(day.models) })),
    sourceVersion: SOURCE_VERSION, sourceDeferred: true, fingerprint: candidate.fingerprint,
    compressed: candidate.compressed, scanState: null, scanComplete: true };
}

// Re-read only the entries where a price change cannot be reconstructed
// from stored weights. A price refresh never creates a new counter lineage.
function needsTimedReplay(entry) {
  if (entry.rateVersion >= RATE_VERSION || entry.sourceDeferred) return false;
  return entry.models.some(row => {
    if (row.periodPending) return true;
    const name = canonicalModelName(row.model);
    if (!Object.hasOwn(FAST_FACTORS, name) && !hasTierChange(name)) return false;
    const units = row.pricingUnits;
    return !units || row.longContextRequests || units.output !== row.outputTokens ||
      units.input + units.cached + units.write + units.writeLong !== row.inputTokens;
  });
}

class CodexCostUsageReader {
  constructor({
    sessionsRoot,
    archivedSessionsRoot,
    sessionRoots,
    cacheMs = SCAN_CACHE_MS,
    maxFiles = MAX_ROLLOUT_FILES,
    maxFileBytes = MAX_ROLLOUT_FILE_BYTES,
    maxTotalBytes = MAX_ROLLOUT_TOTAL_BYTES
  } = {}) {
    this.configuredRoots = configuredSessionRoots({ sessionsRoot, archivedSessionsRoot, sessionRoots });
    this.sessionRoots = this.configuredRoots || discoverCodexSources().sessionRoots;
    this.cacheMs = cacheMs;
    this.maxFiles = Math.max(1, normalizeCount(maxFiles));
    this.maxFileBytes = Math.max(1, normalizeCount(maxFileBytes));
    this.maxTotalBytes = Math.max(1, normalizeCount(maxTotalBytes));
    this.cachedResult = null;
    this.cachedAt = 0;
    this.fullScanRequested = false;
    this.input = new RolloutInput();
    this.backoff = new ScanBackoff();
  }

  requestFullScan() { this.fullScanRequested = true; this.cachedAt = 0; this.backoff = new ScanBackoff(); }

  async read(now = Date.now(), previousSnapshot = null, { force = false } = {}) {
    if (!this.configuredRoots) {
      const roots = discoverCodexSources().sessionRoots;
      if (JSON.stringify(roots) !== JSON.stringify(this.sessionRoots)) this.cachedAt = 0;
      this.sessionRoots = roots;
    }
    if (!force && !this.fullScanRequested && this.cachedResult && now - this.cachedAt < this.cacheMs) {
      return this.cachedResult;
    }
    if (
      !force && !this.fullScanRequested && previousSnapshot?.schemaVersion === COST_SNAPSHOT_SCHEMA_VERSION &&
      previousSnapshot?.usageAdapterVersion === USAGE_ADAPTER_VERSION &&
      previousSnapshot?.indexComplete === true &&
      previousSnapshot?.pricingDate === PRICING_DATE &&
      Number.isFinite(previousSnapshot?.observedAt) &&
      now - previousSnapshot.observedAt >= 0 &&
      now - previousSnapshot.observedAt < this.cacheMs
    ) {
      const restored = normalizeCostSnapshot(previousSnapshot);
      if (restored) {
        this.cachedResult = { scanned: true, ...restored };
        this.cachedAt = previousSnapshot.observedAt;
        return this.cachedResult;
      }
    }

    const supplied = normalizeCostSnapshot(previousSnapshot);
    const cachedLedger = normalizeCostSnapshot(this.cachedResult);
    const previous = cachedLedger && (!supplied || cachedLedger.ledgerGeneration > supplied.ledgerGeneration || cachedLedger.ledgerGeneration === supplied.ledgerGeneration && cachedLedger.observedAt > supplied.observedAt) ? cachedLedger : supplied;
    const previousEntries = new Map(
      (previous?.rolloutIndex || []).map(entry => [entry.id, entry])
    );
    const inventory = await listRolloutFiles(this.sessionRoots);
    if (previous?.schemaVersion === COST_SNAPSHOT_SCHEMA_VERSION && previous.models.length &&
        !previous.rolloutIndex.length && !inventory.length && !this.fullScanRequested) {
      // A price refresh cannot erase compatible aggregates whose source files
      // are temporarily unavailable. They remain explicitly incomplete.
      this.cachedResult = { scanned: true, ...previous, truncated: true, indexComplete: false };
      this.cachedAt = now;
      return this.cachedResult;
    }
    const visibleInventory = inventory;
    // Counter interpretation changed, not prices. Replace readable entries in
    // bounded passes while retaining committed records until replacement EOF.
    const restarting = this.fullScanRequested || Boolean(previous && previous.usageAdapterVersion !== USAGE_ADAPTER_VERSION);
    const manualRebuild = this.fullScanRequested || (!restarting && Boolean(previous?.manualRebuild));
    const generation = restarting ? Math.max(now, (previous?.ledgerGeneration || 0) + 1) : previous?.ledgerGeneration || 0;
    const rescanWork = restarting ? {} : { ...(previous?.rescanWork || {}) };
    const rescanPending = new Set(restarting ? inventory.map(persistedRolloutId) : previous?.rescanPending || []);
    this.fullScanRequested = false;
    const inventoryIds = new Set(inventory.map(persistedRolloutId));
    for (const id of rescanPending) if (!inventoryIds.has(id)) { rescanPending.delete(id); delete rescanWork[id]; }
    for (const file of visibleInventory) {
      const id = persistedRolloutId(file);
      const entry = previousEntries.get(id);
      if (entry && needsTimedReplay(entry)) rescanPending.add(id);
      if (entry && !entry.sourceDeferred && entry.usageAdapterVersion !== USAGE_ADAPTER_VERSION) rescanPending.add(id);
      // Never reset a generation for source attribution. Only re-project
      // available resumable entries, retaining the committed copy up to EOF.
      if (entry?.scanState && !entry.sourceVersion && (file.compressed || file.size >= entry.size)) rescanPending.add(id);
      if (entry && (Boolean(entry.compressed) !== file.compressed ||
          (file.compressed || entry.sourceDeferred) && entry.fingerprint !== rolloutFingerprint(file))) rescanPending.add(id);
      if (rescanWork[id] && (Boolean(rescanWork[id].compressed) !== file.compressed ||
          file.compressed && rescanWork[id].fingerprint !== rolloutFingerprint(file))) delete rescanWork[id];
      if (rescanWork[id] && (!rescanWork[id].sourceVersion || rescanWork[id].rateVersion !== RATE_VERSION)) delete rescanWork[id];
    }
    const changed = visibleInventory.filter(file => {
      const existing = previousEntries.get(persistedRolloutId(file));
      return rescanPending.has(persistedRolloutId(file)) || !existing ||
        existing.scanState && (existing.scanComplete === false || existing.fingerprint !== rolloutFingerprint(file));
    });
    let remaining = this.maxTotalBytes;
    const selectedIds = new Set();
    let scanFailed = false;
    const priority = file => !file.compressed ? 0 : file.path === this.input.current?.path ? 1 : 2;
    const ordered = changed.filter(file => !this.backoff.blocked(file, now)).reverse().sort((a,b) => priority(a) - priority(b));
    if (this.input.current && !changed.some(file => file.path === this.input.current.path)) await this.input.close();
    for (const file of ordered.slice(0, this.maxFiles)) {
      if (remaining <= 0) break;
      try {
        const id = persistedRolloutId(file);
        const existing = previousEntries.get(id);
        // During a manual rebuild, retain the old committed entry until the
        // replacement has reached EOF. Its separate numeric work state resumes.
        const rebuilding = rescanPending.has(id) || (file.compressed && !existing);
        if (rebuilding) rescanPending.add(id);
        let work = rebuilding ? rescanWork[id] || null : existing;
        if (!file.compressed && work?.byteOffset > file.size) {
          if (!rebuilding) { this.backoff.defer(file, now); scanFailed = true; continue; }
          // Restart only the explicitly requested replacement when its source
          // is truncated. Keep the committed record until the new EOF.
          work = null;
        }
        const candidate = await this.scanChunk(file, work, remaining, now);
        candidate.scanEpoch = rebuilding ? generation : existing?.scanEpoch || 0;
        remaining -= candidate.bytesRead;
        selectedIds.add(id);
        if (rebuilding && !candidate.scanComplete) {
          rescanWork[id] = candidate;
        } else {
          previousEntries.set(id, rebuilding ? acceptRollout(existing, candidate, manualRebuild) : candidate);
          rescanPending.delete(id);
          delete rescanWork[id];
        }
      } catch {
        scanFailed = true;
        this.backoff.defer(file, now);
        // The failing decoder may already have consumed the entire byte budget.
        break;
      }
    }

    const rolloutIndex = [...previousEntries.values()].sort((left, right) => (
      left.id.localeCompare(right.id)
    ));
    const indexedModels = combineModels(rolloutIndex.map(entry => entry.models));
    const models = indexedModels;
    const dailyUsage = combineDailyUsage(rolloutIndex.map(entry => entry.dailyUsage));
    const unattributedUsage = sumUnattributedUsage(rolloutIndex);
    const pendingFiles = changed.filter(file => !selectedIds.has(persistedRolloutId(file)));
    const legacyStale = visibleInventory.filter(file => {
      const entry = previousEntries.get(persistedRolloutId(file));
      return entry && (entry.sourceDeferred || (!entry.scanState && entry.fingerprint !== rolloutFingerprint(file)));
    }).length + [...previousEntries.values()].filter(entry => entry.usageAdapterVersion !== USAGE_ADAPTER_VERSION && !inventoryIds.has(entry.id)).length;
    const indexComplete = (
      pendingFiles.length === 0 &&
      rescanPending.size === 0 &&
      legacyStale === 0 &&
      !scanFailed &&
      visibleInventory.every(file => {
        const entry = previousEntries.get(persistedRolloutId(file));
        return entry?.fingerprint === rolloutFingerprint(file) && entry.scanComplete !== false;
      })
    );
    const result = {
      scanned: true,
      ledgerGeneration: generation,
      rescanPending: [...rescanPending],
      manualRebuild: manualRebuild && rescanPending.size > 0,
      rescanWork,
      scanProgress: {
        totalFiles: inventory.length, compressedFiles: inventory.filter(file => file.compressed).length,
        deferredFiles: changed.filter(file => this.backoff.blocked(file, now)).length,
        retainedFiles: rolloutIndex.filter(entry => entry.sourceDeferred || !inventoryIds.has(entry.id)).length,
        pendingFiles: visibleInventory.filter(file => {
          const id = persistedRolloutId(file), entry = previousEntries.get(id);
          return rescanPending.has(id) || !entry || entry.scanComplete === false ||
            Boolean(entry.scanState && entry.fingerprint !== rolloutFingerprint(file));
        }).length,
        legacyStale, bytesRead: this.maxTotalBytes - remaining, rebuilding: rescanPending.size > 0
      },
      schemaVersion: COST_SNAPSHOT_SCHEMA_VERSION,
      usageAdapterVersion: USAGE_ADAPTER_VERSION,
      pricingDate: PRICING_DATE,
      estimatedCostUsd: Number(models.reduce(
        (total, model) => total + (model.estimatedCostUsd || 0),
        0
      ).toFixed(6)),
      hasUnpricedModels: models.some(model => !model.priced || model.pricingPartial),
      hasUnattributedUsage: unattributedUsage.unattributedRequestCount > 0,
      ...unattributedUsage,
      models,
      dailyUsage,
      filesScanned: rolloutIndex.length,
      truncated: !indexComplete,
      duplicateEvents: rolloutIndex.reduce(
        (total, entry) => safeAdd(total, entry.duplicateEvents),
        0
      ),
      observedAt: normalizeCount(now),
      indexComplete,
      rolloutIndex
    };
    this.cachedResult = result;
    this.cachedAt = now; // Partial recovery also needs breathing room between bounded passes.
    return result;
  }

  async scanChunk(file, existing, budget, now) {
    const accumulator = createAccumulator();
    if (existing) {
      // Mutable scan weights and pending mirror pairs must never alias the
      // previously committed ledger, especially if a chunk fails halfway.
      const resumeModels = rows => new Map(rows.map(m => [sourceKey(m), {
        ...m, pricingUnits: m.pricingUnits && { ...m.pricingUnits },
        periodUnits: m.periodUnits && structuredClone(m.periodUnits),
        pricingPending: m.untimedRequests ? false : m.pricingPending
      }]));
      accumulator.models = resumeModels(existing.models);
      accumulator.unattributedUsage = Object.fromEntries(Object.keys(accumulator.unattributedUsage).map(key => [key, normalizeCount(existing['unattributed' + key[0].toUpperCase() + key.slice(1)])]));
      accumulator.dailyUsage = new Map(existing.dailyUsage.map(row => [row.date, { date: row.date, models: resumeModels(row.models), unattributedUsage: Object.fromEntries(Object.keys(accumulator.unattributedUsage).map(key => [key, normalizeCount(row['unattributed' + key[0].toUpperCase() + key.slice(1)])])) }]));
      accumulator.lastCharge = structuredClone(existing.scanState?.lastCharge);
      accumulator.activeModel = normalizeModelName(existing.scanState?.activeModel);
      accumulator.usageSource = normalizeSource(existing.scanState?.usageSource);
      for (const key of ["appliedTier", "turnTier", "startTier"]) accumulator[key] = normalizeServiceTier(existing.scanState?.[key]);
      accumulator.seenUsage = new Set(existing.scanState?.seenUsage || []);
      accumulator.usageMirrors = structuredClone(existing.scanState?.usageMirrors || {});
      accumulator.duplicateEvents = existing.duplicateEvents || 0;
    }
    const decoder = new StringDecoder('utf8');
    if (existing?.scanState?.decoder) {
      decoder.write(Buffer.from(existing.scanState.decoder.bytes || []));
    }
    let projector = new CostRecordProjector(existing?.scanState?.projector);
    const { offset, bytesRead, eof } = await this.input.consume(file, existing?.byteOffset || 0, budget, buffer => {
      const pieces = decoder.write(buffer).split("\n");
      for (let i = 0; i < pieces.length; i++) {
        projector.feed(pieces[i]);
        if (i < pieces.length - 1) {
          const record = projector.result();
          if (record) consumeRolloutLine(accumulator, JSON.stringify(record));
          projector = new CostRecordProjector();
        }
      }
    });
    if (eof && projector.result()) {
      consumeRolloutLine(accumulator, JSON.stringify(projector.result()));
      projector = new CostRecordProjector();
    }
    const complete = eof && !decoder.lastNeed && (projector.ignored || !projector.stack.length);
    if (file.compressed && eof && !complete) throw new Error("INCOMPLETE_ARCHIVE");
    const snapshot = finalizeAccumulator(accumulator, { observedAt: now });
    return { ...snapshot, usageAdapterVersion: USAGE_ADAPTER_VERSION, sourceVersion: SOURCE_VERSION, rateVersion: RATE_VERSION,
      id: persistedRolloutId(file), fingerprint: rolloutFingerprint(file), size: file.size,
      byteOffset: offset, scanComplete: complete, compressed: file.compressed,
      scanState: complete && file.compressed ? null : { usageSource: accumulator.usageSource, lastCharge: accumulator.lastCharge, activeModel: accumulator.activeModel, appliedTier: accumulator.appliedTier, turnTier: accumulator.turnTier, startTier: accumulator.startTier, seenUsage: [...accumulator.seenUsage], usageMirrors: accumulator.usageMirrors, projector: projector.snapshot(),
        decoder: { bytes: [...decoder.lastChar.subarray(0, decoder.lastNeed ? decoder.lastTotal - decoder.lastNeed : 0)] } }, bytesRead };
  }
}

function publicPricing(pricing) {
  if (!pricing) return null;
  return { input: pricing.input, cachedInput: pricing.cachedInput, cacheWrite: pricing.cacheWrite,
    cacheWriteLong: pricing.cacheWriteLong, output: pricing.output, vendor: pricing.vendor,
    source: pricing.source, checkedAt: PRICING_DATE, note: pricing.note || null,
    contextThreshold: pricing.contextThreshold ?? (pricing.longContext ? LONG_CONTEXT_THRESHOLD : null), contextInclusive: Boolean(pricing.contextInclusive) };
}

function normalizeCostModel(value, day) {
  const model = normalizeModelName(value?.model);
  const inputTokens = normalizeCount(value?.inputTokens);
  const cachedInputTokens = Math.min(inputTokens, normalizeCount(value?.cachedInputTokens));
  const cacheWriteInputTokens = Math.min(
    Math.max(0, inputTokens - cachedInputTokens),
    normalizeCount(value?.cacheWriteInputTokens)
  );
  const outputTokens = normalizeCount(value?.outputTokens);
  const cacheWriteLongInputTokens = Math.min(cacheWriteInputTokens, normalizeCount(value?.cacheWriteLongInputTokens));
  const reasoningOutputTokens = Math.min(outputTokens, normalizeCount(value?.reasoningOutputTokens));
  const pricing = getModelPricing(model);
  const requests = normalizeCount(value?.requestCount);
  const untimed = Math.min(requests, normalizeCount(value?.untimedRequests));
  const missingTime = untimed > 0 && untimed === requests;
  const timed = Boolean(pricing?.ratePeriod);
  let estimatedCostUsd = pricing && Number.isFinite(value?.estimatedCostUsd)
    ? Math.max(0, value.estimatedCostUsd)
    : null;
  let units = value?.pricingShape === pricingShape(pricing || {}) ? normalizePricingUnits(value?.pricingUnits) : null;
  if (timed && units && inputTokens + outputTokens && !UNIT_KEYS.some(key => units[key] > 0)) units = null;
  let pending = Boolean(value?.pricingPending || pricing && !Number.isFinite(value?.estimatedCostUsd));
  const threshold = pricing?.contextThreshold ?? (pricing?.longContext ? LONG_CONTEXT_THRESHOLD : null);
  const provablyShort = threshold === null || (pricing?.contextInclusive ? inputTokens < threshold : inputTokens <= threshold);
  if (pricing && !units && !untimed && !value?.pricingPartial && !value?.periodPending &&
      (provablyShort || day && value?.longContextRequests === 0 && timed)) {
    const candidate = { input: inputTokens - cachedInputTokens - cacheWriteInputTokens, cached: cachedInputTokens,
      write: cacheWriteInputTokens - cacheWriteLongInputTokens, writeLong: cacheWriteLongInputTokens, output: outputTokens };
    // Some legacy daily rows lack weights. A recorded zero long-call count
    // plus agreement with the old unboosted quote proves the linear split.
    const oldCost = value?.pricing && priceUnits(value.pricing, candidate);
    if (provablyShort && (!timed || !value.pricing || !Number.isFinite(estimatedCostUsd)) ||
        Number.isFinite(oldCost) && Number.isFinite(estimatedCostUsd) &&
        Math.abs(oldCost - estimatedCostUsd) <= 0.00000101) units = candidate;
  }
  const shapeChanged = pricing && (value?.pricingShape && value.pricingShape !== pricingShape(pricing) ||
    value?.pricing && Object.hasOwn(value.pricing, "contextThreshold") && value.pricing.contextThreshold !== threshold);
  const rateChanged = shapeChanged || pricing && value?.pricing &&
    (["input", "cachedInput", "cacheWrite", "output"].some(key => value.pricing[key] !== pricing[key]) ||
      Object.hasOwn(value.pricing, "cacheWriteLong") && value.pricing.cacheWriteLong !== pricing.cacheWriteLong);
  const quote = units && timed ? periodQuote(model, units, value.periodUnits, day, value?.longContextRequests) : null;
  const unresolved = missingTime || timed && quote?.cost == null;
  const partial = !unresolved && Boolean(untimed || value?.pricingPartial);
  const retained = value?.retainedCostUsd ?? (unresolved ? estimatedCostUsd : null);
  const needsPrice = pricing && (unresolved || value?.priced === false || pending || rateChanged || units);
  if (needsPrice) {
    const recalculated = unresolved ? null : quote ? quote.cost : units ? priceUnits(pricing, units, value?.longContextRequests) : null;
    pending = recalculated === null;
    estimatedCostUsd = pending ? null : Math.round((recalculated + Math.max(1, recalculated) * Number.EPSILON) * 1e6) / 1e6;
  }
  return {
    model,
    usageSource: normalizeSource(value?.usageSource),
    inputTokens,
    cachedInputTokens,
    cacheWriteInputTokens,
    cacheWriteLongInputTokens,
    outputTokens,
    reasoningOutputTokens,
    requestCount: requests,
    longContextRequests: normalizeCount(value?.longContextRequests),
    cacheHitRate: inputTokens ? Number((cachedInputTokens / inputTokens * 100).toFixed(2)) : 0,
    estimatedCostUsd,
    priced: Boolean(pricing) && !pending && estimatedCostUsd !== null,
    pricingPending: pending,
    ...(partial ? { pricingPartial: true } : {}),
    ...(unresolved || partial ? { periodPending: true } : {}),
    ...(untimed ? { untimedRequests: untimed } : {}),
    ...(Number.isFinite(retained) && retained >= 0 ? { retainedCostUsd: retained } : {}),
    pricingUnits: units,
    ...(quote?.groups ? { periodUnits: quote.groups } : {}),
    pricingShape: units && pricing ? pricingShape(pricing) : null,
    pricing: publicPricing(pricing)
  };
}

function normalizeUnattributedUsage(value, unknownModels = []) {
  const unknown = combineModels([unknownModels]);
  const sumUnknown = key => unknown.reduce(
    (total, model) => safeAdd(total, model[key]),
    0
  );
  return {
    unattributedInputTokens: safeAdd(
      value?.unattributedInputTokens,
      sumUnknown("inputTokens")
    ),
    unattributedCachedInputTokens: safeAdd(
      value?.unattributedCachedInputTokens,
      sumUnknown("cachedInputTokens")
    ),
    unattributedCacheWriteInputTokens: safeAdd(
      value?.unattributedCacheWriteInputTokens,
      sumUnknown("cacheWriteInputTokens")
    ),
    unattributedOutputTokens: safeAdd(
      value?.unattributedOutputTokens,
      sumUnknown("outputTokens")
    ),
    unattributedReasoningOutputTokens: safeAdd(
      value?.unattributedReasoningOutputTokens,
      sumUnknown("reasoningOutputTokens")
    ),
    unattributedRequestCount: safeAdd(
      value?.unattributedRequestCount,
      sumUnknown("requestCount")
    )
  };
}

function normalizeCostSnapshot(value) {
  if (!value || typeof value !== "object" || !Array.isArray(value.models)) return null;
  const isCurrentSchema = (
    [6, COST_SNAPSHOT_SCHEMA_VERSION].includes(value.schemaVersion) &&
    Array.isArray(value.dailyUsage)
  );
  const dailyUsage = isCurrentSchema ? normalizeDailyUsageRows(value.dailyUsage) : [];
  const rolloutIndex = isCurrentSchema && Array.isArray(value.rolloutIndex)
    ? value.rolloutIndex
      .map(normalizeRolloutEntry)
      .filter(Boolean)
    : [];
  recoverTimedDays(dailyUsage, rolloutIndex);
  const normalizedModels = normalizeModelTotals(value.models, dailyUsage);
  const unknownModels = normalizedModels.filter(model => model.model === "unknown");
  const models = normalizedModels.filter(model => model.model !== "unknown");
  const unattributedUsage = normalizeUnattributedUsage(value, unknownModels);
  const rescanPending = Array.isArray(value.rescanPending) ? value.rescanPending.filter(id =>
    typeof id === "string" && /^[a-f0-9]{64}$/.test(id)) : [];
  const rescanWork = {};
  for (const id of rescanPending) {
    const work = normalizeRolloutEntry(value.rescanWork?.[id]);
    if (work?.id === id && work.rateVersion === RATE_VERSION && work.scanState &&
        !work.scanComplete && work.byteOffset !== null) rescanWork[id] = work;
  }
  return {
    schemaVersion: isCurrentSchema ? COST_SNAPSHOT_SCHEMA_VERSION : 1,
    usageAdapterVersion: normalizeCount(value.usageAdapterVersion),
    pricingDate: PRICING_DATE,
    estimatedCostUsd: models.reduce(
      (total, model) => total + (model.estimatedCostUsd || 0),
      0
    ),
    hasUnpricedModels: models.some(model => !model.priced || model.pricingPartial),
    hasUnattributedUsage: unattributedUsage.unattributedRequestCount > 0,
    ...unattributedUsage,
    models,
    dailyUsage,
    filesScanned: normalizeCount(value.filesScanned),
    truncated: Boolean(value.truncated),
    duplicateEvents: normalizeCount(value.duplicateEvents),
    observedAt: normalizeCount(value.observedAt),
    indexComplete: isCurrentSchema && value.indexComplete === true,
    rolloutIndex,
    ledgerGeneration: normalizeCount(value.ledgerGeneration),
    rescanPending,
    rescanWork,
    manualRebuild: Boolean(value.manualRebuild),
    scanProgress: value.scanProgress || null
  };
}

function publicCostSnapshot(snapshot, rawSnapshot = snapshot) {
  if (!snapshot) return null;
  const { rolloutIndex, dailyUsage, indexComplete, schemaVersion, rescanPending, rescanWork, manualRebuild, ...publicSnapshot } = snapshot;
  const entries = rawSnapshot.rolloutIndex || [];
  // v4 changes price weights only. v3 physical Token counts remain usable during backfill.
  const verifiedCounts = version => version === 3 || version === USAGE_ADAPTER_VERSION;
  const verified = entries.filter(entry => !entry.sourceDeferred && verifiedCounts(entry.usageAdapterVersion) && !entry.scanState?.usageMirrors?.pending);
  const aggregateVerified = !entries.length && verifiedCounts(rawSnapshot.usageAdapterVersion);
  const unverifiedTokenFiles = entries.length ? entries.length - verified.length
    : !aggregateVerified && rawSnapshot.models.length ? Math.max(1, rawSnapshot.filesScanned) : 0;
  const verifiedUsage = {
    ...rawSnapshot,
    models: entries.length ? combineModels(verified.map(entry => entry.models)) : aggregateVerified ? rawSnapshot.models : [],
    dailyUsage: entries.length ? combineDailyUsage(verified.map(entry => entry.dailyUsage)) : aggregateVerified ? rawSnapshot.dailyUsage : [],
    ...(entries.length ? sumUnattributedUsage(verified) : aggregateVerified ? sumUnattributedUsage([rawSnapshot]) : sumUnattributedUsage([])),
    truncated: rawSnapshot.truncated || unverifiedTokenFiles > 0
  };
  const pricedEntries = verified.filter(entry => entry.usageAdapterVersion === USAGE_ADAPTER_VERSION);
  const aggregatePriced = !entries.length && rawSnapshot.usageAdapterVersion === USAGE_ADAPTER_VERSION;
  const unverifiedFiles = entries.length ? entries.length - pricedEntries.length
    : !aggregatePriced && rawSnapshot.models.length ? Math.max(1, rawSnapshot.filesScanned) : 0;
  return { ...publicSnapshot, costScope: "legacy-calibrated", unverifiedFiles,
    hasUnverifiedHistory: unverifiedFiles > 0,
    verifiedFiles: pricedEntries.filter(entry => entry.scanComplete !== false).length || (aggregatePriced ? rawSnapshot.filesScanned : 0),
    localUsage: { ...localTokenUsageFromCost(snapshot), hasUnverifiedHistory: unverifiedTokenFiles > 0 },
    verifiedLocalUsage: { ...localTokenUsageFromCost(verifiedUsage), hasUnverifiedHistory: unverifiedTokenFiles > 0 }
  };
}

function projectCostSnapshot(snapshot, accountUsage) {
  return calibrateCostSnapshot(snapshot, accountUsage,
    model => nativeChannel(model.usageSource) && getModelPricing(model.model)?.vendor === "OpenAI");
}
function reconcileCostSnapshots(values) {
  const normalized = (Array.isArray(values) ? values : [])
    .map(normalizeCostSnapshot)
    .filter(Boolean);
  if (!normalized.length) return null;

  const current = normalized.filter(
    snapshot => snapshot.schemaVersion === COST_SNAPSHOT_SCHEMA_VERSION
  );
  if (!current.length) {
    const newestLegacy = normalized.sort(
      (left, right) => right.observedAt - left.observedAt
    )[0];
    return {
      ...newestLegacy,
      truncated: true,
      indexComplete: false,
      rolloutIndex: []
    };
  }

  const generation = Math.max(...current.map(snapshot => snapshot.ledgerGeneration || 0));
  const snapshots = current.filter(snapshot => (snapshot.ledgerGeneration || 0) === generation);

  const entries = new Map();
  for (const snapshot of snapshots) {
    for (const entry of snapshot.rolloutIndex) {
      entries.set(entry.id, preferRolloutEntry(entries.get(entry.id), entry));
    }
  }
  const rolloutIndex = [...entries.values()]
    .sort((left, right) => left.id.localeCompare(right.id));
  const newest = snapshots.sort((left, right) => right.observedAt - left.observedAt)[0];
  // Compatible aggregate-only snapshots have no entries to sum. Retain the
  // newest aggregate in its own generation instead of replacing it with zero.
  if (!rolloutIndex.length) return newest;
  const models = combineModels(rolloutIndex.map(entry => entry.models));
  const dailyUsage = combineDailyUsage(rolloutIndex.map(entry => entry.dailyUsage));
  const unattributedUsage = sumUnattributedUsage(rolloutIndex);
  const indexComplete = newest.indexComplete === true;
  return {
    schemaVersion: COST_SNAPSHOT_SCHEMA_VERSION,
    usageAdapterVersion: newest.usageAdapterVersion,
    ledgerGeneration: generation,
    rescanPending: newest.rescanPending,
    rescanWork: newest.rescanWork,
    manualRebuild: newest.manualRebuild,
    scanProgress: newest.scanProgress,
    pricingDate: PRICING_DATE,
    estimatedCostUsd: Number(models.reduce(
      (total, model) => total + (model.estimatedCostUsd || 0),
      0
    ).toFixed(6)),
    hasUnpricedModels: models.some(model => !model.priced || model.pricingPartial),
    hasUnattributedUsage: unattributedUsage.unattributedRequestCount > 0,
    ...unattributedUsage,
    models,
    dailyUsage,
    filesScanned: Math.max(
      rolloutIndex.length,
      ...snapshots.map(snapshot => snapshot.filesScanned)
    ),
    truncated: !indexComplete,
    duplicateEvents: rolloutIndex.reduce(
      (total, entry) => safeAdd(total, entry.duplicateEvents),
      0
    ),
    observedAt: newest.observedAt,
    indexComplete,
    rolloutIndex
  };
}

function normalizeCodexCostUsageResult(
  raw,
  previousState = {},
  now = Date.now(),
  tokenUsage = null
) {
  const stored = normalizeCostSnapshot(previousState?.tokenCostSnapshot);
  const candidate = raw?.scanned ? normalizeCostSnapshot(raw) : null;
  const current = candidate && (!stored || candidate.ledgerGeneration > stored.ledgerGeneration ||
    candidate.ledgerGeneration === stored.ledgerGeneration && candidate.observedAt >= stored.observedAt) ? candidate : null;
  if (current) {
    const snapshot = { ...current, observedAt: normalizeCount(raw.observedAt ?? now) };
    const calibrated = projectCostSnapshot(snapshot, tokenUsage || previousState?.tokenUsageSnapshot);
    return {
      available: true,
      cached: false,
      ...publicCostSnapshot(calibrated, snapshot),
      persistence: { tokenCostSnapshot: snapshot }
    };
  }

  const cached = normalizeCostSnapshot(previousState?.tokenCostSnapshot);
  if (cached) {
    const calibrated = projectCostSnapshot(cached, tokenUsage || previousState?.tokenUsageSnapshot);
    return {
      available: true,
      cached: true,
      ...publicCostSnapshot(calibrated, cached),
      persistence: {}
    };
  }

  return {
    available: false,
    cached: false,
    pricingDate: PRICING_DATE,
    estimatedCostUsd: null,
    hasUnpricedModels: false,
    hasUnattributedUsage: false,
    unattributedInputTokens: 0,
    unattributedCachedInputTokens: 0,
    unattributedCacheWriteInputTokens: 0,
    unattributedOutputTokens: 0,
    unattributedReasoningOutputTokens: 0,
    unattributedRequestCount: 0,
    calibratedToOfficialUsage: false,
    rawLocalInputTokens: 0,
    calibratedInputTokens: 0,
    replayExcludedInputTokens: 0,
    officialUnmappedInputTokens: 0,
    rawUndatedInputTokens: 0,
    models: [],
    filesScanned: 0,
    truncated: false,
    duplicateEvents: 0,
    observedAt: null,
    persistence: {}
  };
}

module.exports = {
  CodexCostUsageReader,
  acceptRollout,
  LONG_CONTEXT_THRESHOLD,
  MODEL_PRICING,
  getModelPricing,
  PRICING_DATE,
  calculateUsageCost,
  normalizeCodexCostUsageResult,
  reconcileCostSnapshots,
  normalizeModelName,
  createTaskCostCounter,
  summarizeRolloutLines
};
