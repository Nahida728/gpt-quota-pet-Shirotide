// Persist only weighted units under closed catalog IDs. Physical counters are
// independent of the rate window and never change when prices are restored.
const { UNIT_KEYS, normalizePricingUnits, priceUnits, pricingCalendar, getModelPricing } = require("./model-pricing-catalog");

const empty = () => Object.fromEntries(UNIT_KEYS.map(key => [key, 0]));
const same = (a, b) => UNIT_KEYS.every(key => Math.abs(a[key] - b[key]) < 1e-6);
const sum = rows => {
  const total = empty();
  for (const row of rows) for (const key of UNIT_KEYS) total[key] += row[key];
  return total;
};

function adjustPeriods(target, amounts, factor = 1) {
  if (!amounts) return;
  const calendar = pricingCalendar(target.model);
  if (!calendar || ![1, -1].includes(factor)) return;
  for (const [id, units] of Object.entries(amounts)) {
    if (!ratesFor(calendar, id) || !normalizePricingUnits(units)) continue;
    target.periodUnits ||= {};
    const bucket = target.periodUnits[id] ||= empty();
    for (const key of UNIT_KEYS) bucket[key] = Math.max(0, bucket[key] + factor * units[key]);
    if (UNIT_KEYS.every(key => !bucket[key])) delete target.periodUnits[id];
  }
}

function ratesFor(calendar, id) {
  if (id === "standard") return calendar.base;
  const window = calendar.windows.find(item => item.id === id);
  return window && { ...calendar.base, ...window.rates };
}

function validatedPeriods(calendar, amounts, units, allowed) {
  if (!amounts || !units || typeof amounts !== "object" || Array.isArray(amounts)) return null;
  const groups = {};
  if (Object.keys(amounts).length > calendar.windows.length + 1) return null;
  for (const [id, raw] of Object.entries(amounts)) {
    const weights = normalizePricingUnits(raw);
    if (!weights || !ratesFor(calendar, id) || allowed && !allowed.has(id)) return null;
    groups[id] = weights;
  }
  return same(sum(Object.values(groups)), units) ? groups : null;
}

// A dated pre-upgrade bucket is reusable only if the rate was constant for
// the entire UTC day. Intraday boundaries need the original timed calls.
function dailyRates(model, day, calendar) {
  const midnight = Date.parse(day + "T00:00:00Z");
  const times = [midnight];
  for (const window of calendar.windows) {
    for (const boundary of [window.start, window.end]) {
      if (boundary > midnight && boundary < midnight + 86400000) times.push(boundary);
    }
  }
  if (calendar.base.note === "peak") {
    for (const hour of [1, 4, 6, 10]) times.push(midnight + hour * 3600000);
  }
  return new Set(times.map(time => getModelPricing(model, time).ratePeriod));
}

function periodQuote(model, weights, stored, day, longRequests) {
  const calendar = pricingCalendar(model);
  if (!calendar || !weights) return null;
  const allowed = day && dailyRates(model, day, calendar);
  let groups = validatedPeriods(calendar, stored, weights, allowed);
  if (!groups && allowed?.size === 1) {
    const [id] = allowed;
    groups = { [id]: { ...weights } };
  }
  if (!groups) return { cost: null };
  let cost = 0;
  for (const [id, units] of Object.entries(groups)) {
    const amount = priceUnits(ratesFor(calendar, id), units, longRequests);
    if (amount === null) return { cost: null, groups };
    cost += amount;
  }
  return { cost, groups };
}

// Keep display-only amounts proportional to the calibrated subtotal. Never
// turn scaled input into a new request to choose a different context tier.
function periodAmounts(row) {
  if (row.rateCosts) return row.rateCosts;
  const calendar = row.periodUnits && pricingCalendar(row.model);
  if (!calendar || !row.priced || !Number.isFinite(row.estimatedCostUsd)) return {};
  const amounts = {};
  let total = 0;
  for (const [id, units] of Object.entries(row.periodUnits)) {
    const rates = ratesFor(calendar, id);
    if (!rates) continue;
    const cost = priceUnits(rates, units, row.longContextRequests);
    if (cost === null) continue;
    amounts[id] = cost;
    total += cost;
  }
  if (total) for (const id of Object.keys(amounts)) amounts[id] *= row.estimatedCostUsd / total;
  return amounts;
}

function restorePeriods(row, dated) {
  if (!dated?.length || !pricingCalendar(row.model)) return row;
  const fields = ["requestCount", "inputTokens", "cachedInputTokens", "cacheWriteInputTokens",
    "cacheWriteLongInputTokens", "outputTokens", "longContextRequests"];
  if (!fields.every(key => dated.reduce((n, item) => n + item[key], 0) === (row[key] || 0))) return row;
  const complete = dated.filter(item => item.periodUnits && item.pricingUnits);
  if (!complete.length) return row;
  const units = sum(complete.map(item => item.pricingUnits));
  const partial = complete.length !== dated.length || complete.some(item => item.pricingPartial);
  // An aggregate with original per-call weights can be stronger evidence than
  // its legacy daily buckets. Never downgrade a complete verified breakdown.
  if (partial && row.periodUnits && !row.pricingPartial && validatedPeriods(
    pricingCalendar(row.model), row.periodUnits, normalizePricingUnits(row.pricingUnits))) return row;
  if (!partial && row.pricingUnits && !row.pricingPartial && !same(row.pricingUnits, units)) return row;
  const restored = { ...row, pricingUnits: units, pricingShape: complete[0].pricingShape,
    periodUnits: undefined, pricingPartial: partial };
  for (const item of complete) adjustPeriods(restored, item.periodUnits);
  return restored;
}

module.exports = { adjustPeriods, periodQuote, restorePeriods, dailyRates, periodAmounts };
