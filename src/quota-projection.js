// Percent deltas must come from the same quota windows, never lifetime usage.
// The server can round an unchanged recovery timestamp one second either way.
const RESET_TIMESTAMP_TOLERANCE_SECONDS = 5;
// Product precision gates: small rounded deltas cannot support a useful ratio.
const MIN_FIVE_HOUR_DELTA = 10;
const MIN_WEEKLY_DELTA = 2;
const MAX_REMAINING_RANGE = 10;
function point(windows, observedAt) {
  const five = windows?.fiveHour;
  const week = windows?.weekly;
  if (![five?.usedPercent, week?.usedPercent, five?.resetsAt, week?.resetsAt, observedAt]
    .every(Number.isFinite) || five.usedPercent < 0 || five.usedPercent > 100 ||
      week.usedPercent < 0 || week.usedPercent > 100 ||
      five.resetsAt <= observedAt || week.resetsAt <= observedAt) return null;
  return { fiveResetAt: five.resetsAt, weeklyResetAt: week.resetsAt,
    fiveUsed: five.usedPercent, weeklyUsed: week.usedPercent, observedAt };
}

function projectWeeklyQuota(windows, state = {}, nowSeconds = Date.now() / 1000) {
  const current = point(windows, nowSeconds);
  const unavailable = reason => ({ projection: { available: false, reason }, baseline: null });
  if (!current) return unavailable("unavailable");
  if (current.weeklyResetAt <= current.fiveResetAt) return unavailable("weekly-renews");
  let baseline = state.quotaProjectionBaseline;
  if (!baseline) baseline = point(state.lastSnapshot?.windows, state.lastSuccessfulAt / 1000);
  const start = current.fiveResetAt - (windows.fiveHour.windowDurationMins || 300) * 60;
  const valid = baseline && [baseline.fiveUsed, baseline.weeklyUsed, baseline.observedAt,
    baseline.lastFiveUsed ?? baseline.fiveUsed, baseline.lastWeeklyUsed ?? baseline.weeklyUsed].every(Number.isFinite) &&
    baseline.fiveUsed >= 0 && baseline.fiveUsed <= 100 && baseline.weeklyUsed >= 0 && baseline.weeklyUsed <= 100 &&
    Math.abs(baseline.fiveResetAt - current.fiveResetAt) <= RESET_TIMESTAMP_TOLERANCE_SECONDS &&
    Math.abs(baseline.weeklyResetAt - current.weeklyResetAt) <= RESET_TIMESTAMP_TOLERANCE_SECONDS &&
    nowSeconds < baseline.fiveResetAt && nowSeconds < baseline.weeklyResetAt &&
    baseline.observedAt >= start - RESET_TIMESTAMP_TOLERANCE_SECONDS && baseline.observedAt <= nowSeconds &&
    current.fiveUsed >= (baseline.lastFiveUsed ?? baseline.fiveUsed) &&
    current.weeklyUsed >= (baseline.lastWeeklyUsed ?? baseline.weeklyUsed);
  if (!valid) baseline = current;
  const fiveDelta = current.fiveUsed - baseline.fiveUsed;
  const weeklyDelta = current.weeklyUsed - baseline.weeklyUsed;
  const persistence = { ...baseline, lastFiveUsed: current.fiveUsed, lastWeeklyUsed: current.weeklyUsed };
  if (fiveDelta < 1 || weeklyDelta <= 0) {
    return { projection: { available: false, reason: fiveDelta >= 1 ? "waiting-weekly" : "collecting",
      fiveHourDelta: fiveDelta, weeklyDelta }, baseline: persistence };
  }
  if (fiveDelta < MIN_FIVE_HOUR_DELTA || weeklyDelta < MIN_WEEKLY_DELTA) {
    return { projection: { available: false, reason: "low-sample", fiveHourDelta: fiveDelta,
      weeklyDelta }, baseline: persistence };
  }
  // Both endpoints are rounded percentages. Their delta can be off by one
  // percentage point even without a change in the underlying consumption ratio.
  // These are conservative resolution bounds, not statistical confidence limits.
  const clampRemaining = used => Math.max(0, Math.min(100, 100 - used));
  const remainingLower = clampRemaining(current.weeklyUsed + 1 +
    Math.min(100, 101 - current.fiveUsed) * (weeklyDelta + 1) / (fiveDelta - 1));
  const remainingUpper = clampRemaining(current.weeklyUsed - 1 +
    Math.max(0, 99 - current.fiveUsed) * Math.max(0, weeklyDelta - 1) / (fiveDelta + 1));
  const remainingRange = { remainingLowerPercent: Math.floor(remainingLower * 10) / 10,
    remainingUpperPercent: Math.ceil(remainingUpper * 10) / 10 };
  const addedWeeklyPercent = (100 - current.fiveUsed) * weeklyDelta / fiveDelta;
  const projectedUsedPercent = Math.min(100, current.weeklyUsed + addedWeeklyPercent);
  const remainingPercent = Math.round((100 - projectedUsedPercent) * 10) / 10;
  if (remainingRange.remainingUpperPercent - remainingRange.remainingLowerPercent > MAX_REMAINING_RANGE ||
      (remainingPercent === 0 && remainingUpper > 0)) {
    return { projection: { available: false, reason: "uncertain", fiveHourDelta: fiveDelta,
      weeklyDelta, ...remainingRange }, baseline: persistence };
  }
  return { baseline: persistence, projection: { available: true,
    remainingPercent, ...remainingRange,
    usedPercent: Math.round(projectedUsedPercent * 10) / 10,
    fiveHourDelta: fiveDelta, weeklyDelta, addedWeeklyPercent: Math.round(addedWeeklyPercent * 10) / 10,
    weeklyLimitFirst: current.weeklyUsed + addedWeeklyPercent > 100,
    observedFrom: baseline.observedAt, observedAt: nowSeconds,
    fiveResetAt: current.fiveResetAt, weeklyResetAt: current.weeklyResetAt } };
}

const DAY_SECONDS = 86400;
const RECENT_SECONDS = 6 * 3600;
const SAMPLE_SECONDS = 15 * 60;
const MIN_PACE_SECONDS = 30 * 60;

// Weekly pace uses only the main weekly bucket. Keep one anchor per quarter
// hour so fast polling cannot crowd slower observations out of the window.
function estimateWeeklyPace(weekly, previous, plan, now) {
  const used = weekly?.usedPercent;
  const resetAt = weekly?.resetsAt;
  const duration = weekly?.windowDurationMins * 60;
  const cycleStart = resetAt - duration;
  if (!Number.isFinite(now) || !Number.isFinite(used) || used < 0 || used > 100 ||
      !Number.isFinite(resetAt) || resetAt <= now || !(duration > 0) || !Number.isFinite(duration) ||
      cycleStart > now + RESET_TIMESTAMP_TOLERANCE_SECONDS) {
    return { history: null, forecast: null };
  }
  const sameWindow = previous?.plan === plan && Number.isFinite(previous?.resetAt) &&
    Math.abs(previous.resetAt - resetAt) <= RESET_TIMESTAMP_TOLERANCE_SECONDS;
  const rollback = sameWindow && (used < previous.lastUsed || now < previous.lastAt);
  const canUseCycle = !sameWindow || (!rollback && previous.canUseCycle === true);
  const samples = [];
  if (sameWindow && !rollback && Array.isArray(previous.samples)) {
    for (const sample of previous.samples.slice(-25)) {
      if (!Array.isArray(sample)) continue;
      const [at, percent] = sample;
      if (!Number.isFinite(at) || at < Math.max(cycleStart - RESET_TIMESTAMP_TOLERANCE_SECONDS, now - RECENT_SECONDS) ||
          at > now || !Number.isFinite(percent) || percent < 0 || percent > used) continue;
      const last = samples.at(-1);
      if (!last || (at > last[0] && percent >= last[1])) samples.push([at, percent]);
    }
  }
  if (!samples.length || now - samples.at(-1)[0] >= SAMPLE_SECONDS) samples.push([now, used]);
  const history = { plan, resetAt: sameWindow ? previous.resetAt : resetAt, lastAt: now, lastUsed: used, samples, canUseCycle };
  const result = (status, basis = null, emptyAt = null, measuredSeconds = null, usedDelta = null) =>
    ({ history, forecast: { status, basis, emptyAt, resetAt, measuredSeconds, usedDelta } });
  if (used === 100) return result("exhausted");

  const [at, startUsed] = samples[0];
  let elapsed = now - at;
  let delta = used - startUsed;
  let basis = "recent";
  if (elapsed < MIN_PACE_SECONDS || delta === 0) {
    if (!canUseCycle || now - cycleStart < MIN_PACE_SECONDS) return result("collecting");
    elapsed = now - cycleStart;
    delta = used;
    basis = "cycle";
  }
  if (delta === 0) return result("natural", basis, null, elapsed, delta);
  const secondsLeft = (100 - used) * elapsed / delta;
  const status = secondsLeft >= resetAt - now ? "natural" : secondsLeft <= 3 * DAY_SECONDS ? "overdrawn" : "fast";
  const emptyAt = Math.ceil(now + secondsLeft);
  return result(status, basis, Number.isFinite(new Date(emptyAt * 1000).getTime()) ? emptyAt : null, elapsed, delta);
}

module.exports = { projectWeeklyQuota, estimateWeeklyPace };
