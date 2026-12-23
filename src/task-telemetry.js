// Billing counters include reasoning and tool calls. Only timed assistant
// messages have matching text-only token and duration evidence.
const MAX_SAFE = Number.MAX_SAFE_INTEGER;
const { tierMultiplier, FAST_FACTORS } = require("./model-pricing-catalog");
const PRICE_MULTIPLIERS = new Set([1, 2, 3, 6, ...Object.values(FAST_FACTORS)]);
const { tokenUsageInfo, USAGE_RECORD_PATTERN, usageCounterValues, readTurnCounters, reasoningCount } = require("./usage-record");
const TEXT_EVENT_PATTERN = /"type"\s*:\s*"(?:item_completed|stream_error|error|stream_disconnected|disconnected|connection_lost|reconnecting|stream_reconnected|network_error|retry)"/;
const NON_TEXT_ITEMS = new Set(["Reasoning", "CommandExecution", "McpToolCall", "DynamicToolCall", "FileChange",
  "WebSearch", "CollabAgentToolCall", "ContextCompaction", "UserInput", "Wait"]);
const RATE_MODE = "assistant-text-intervals";

function compactTextEvent(record) {
  if (record?.type !== "event_msg") return null;
  const p = record.payload;
  if (["stream_error", "error", "stream_disconnected", "disconnected", "connection_lost",
    "reconnecting", "stream_reconnected", "network_error", "retry"].includes(p?.type)) {
    return { type: "stream_error" };
  }
  if (p?.type !== "item_completed") return null;
  const { started_at_ms: start, completed_at_ms: end, content_token_count: tokens } = p;
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start <= 0 || end <= start) return null;
  if (NON_TEXT_ITEMS.has(p.item?.type)) {
    return { type: "item_completed", item: { type: p.item.type }, started_at_ms: start, completed_at_ms: end };
  }
  if (p.item?.type !== "AgentMessage" || (p.item.phase && !["commentary", "final_answer"].includes(p.item.phase)) ||
      !Number.isSafeInteger(tokens) || tokens <= 0) return null;
  // A buffered replay can flush an entire message in a few milliseconds.
  if (end - start < 50 && tokens > end - start) return null;
  const id = p.item.id;
  return { type: "item_completed", item: { type: "AgentMessage",
    id: typeof id === "string" && /^[a-zA-Z0-9._:-]{1,128}$/.test(id) ? id : undefined },
    content_token_count: tokens, started_at_ms: start, completed_at_ms: end };
}

function textRates(samples, breaks, terminal) {
  const ids = new Set();
  let duration = 0, tokens = 0, count = 0, low = Infinity, high = 0;
  let lastEnd = Number.isFinite(terminal?.startedAt) ? terminal.startedAt * 1000 : 0;
  const until = Number.isFinite(terminal?.eventAt) ? Math.floor(terminal.eventAt) * 1000 + 999 : Infinity;
  let gap = 0;
  for (const sample of samples) {
    const { started_at_ms: start, completed_at_ms: end, content_token_count: n, item } = sample;
    if (start < lastEnd || end > until || (item.id && ids.has(item.id))) continue;
    while (gap < breaks.length && breaks[gap].end <= start) gap++;
    // An overlapping wait cannot safely be subtracted from an unsplit message.
    if (breaks[gap]?.start < end) continue;
    if (item.id) ids.add(item.id);
    lastEnd = end;
    tokens += n;
    duration += end - start;
    count++;
    const rate = n * 1000 / (end - start);
    low = Math.min(low, rate);
    high = Math.max(high, rate);
  }
  return { rateMode: RATE_MODE, intervalCount: count, textOutputTokens: count ? tokens : null,
    textDurationMs: count ? duration : null, minTokensPerSecond: count ? low : null,
    peakTokensPerSecond: count ? high : null, averageTokensPerSecond: count ? tokens * 1000 / duration : null };
}

function safeNumber(value) {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= MAX_SAFE
    ? value : null;
}

function normalizeServiceTier(value) {
  if (typeof value !== "string") return null;
  const tier = value.trim().toLowerCase();
  if (["standard", "default"].includes(tier)) return "Standard";
  if (["fast", "priority"].includes(tier)) return "Fast";
  if (["ultrafast", "ultra_fast", "ultra-fast"].includes(tier)) return "UltraFast";
  return null;
}

function normalizeReasoningEffort(value) {
  if (typeof value !== "string") return null;
  const effort = value.trim().toLowerCase();
  if (effort === "presistent") return "persistent";
  return ["none", "minimal", "low", "medium", "high", "xhigh", "max", "ultra", "persistent"].includes(effort)
    ? effort : null;
}

function readReasoningEffort(settings) {
  return normalizeReasoningEffort(settings?.reasoning_effort ?? settings?.reasoningEffort ??
    settings?.effort ?? settings?.collaboration_mode?.settings?.reasoning_effort);
}

// A partial settings update omits the tier; an explicit null clears it.
function readServiceTier(record, fallback) {
  const payload = record?.payload;
  if (record?.type === "event_msg" && payload?.type === "thread_settings_applied") {
    const settings = payload.thread_settings;
    if (!settings || (!Object.hasOwn(settings, "service_tier") && !Object.hasOwn(settings, "serviceTier"))) return fallback;
    return normalizeServiceTier(settings?.service_tier ?? settings?.serviceTier);
  }
  if (record?.type === "turn_context") {
    return normalizeServiceTier(payload?.service_tier ?? payload?.serviceTier);
  }
  return null;
}

function normalizeTaskTelemetry(value) {
  if (!value || typeof value !== "object") return null;
  const streamingDurationMs = safeNumber(value.streamingDurationMs);
  const reasoning = safeNumber(value.reasoningOutputTokens);
  const output = safeNumber(value.outputTokens);
  const timed = value.rateMode === RATE_MODE && safeNumber(value.textDurationMs) > 0 &&
    safeNumber(value.textOutputTokens) > 0 && safeNumber(value.intervalCount) >= 1;
  return {
    firstTokenMs: safeNumber(value.firstTokenMs),
    streamingDurationMs,
    streamingDurationKind: streamingDurationMs === null ? null
      : ["output-span", "text-intervals"].includes(value.streamingDurationKind) ? value.streamingDurationKind : "recorded",
    serviceTier: normalizeServiceTier(value.serviceTier),
    tierMultiplier: PRICE_MULTIPLIERS.has(value.tierMultiplier) ? value.tierMultiplier : null,
    reasoningEffort: normalizeReasoningEffort(value.reasoningEffort),
    totalTokens: safeNumber(value.totalTokens),
    outputTokens: output,
    reasoningOutputTokens: reasoning !== null && output !== null && reasoning <= output ? reasoning : null,
    reasoningPartial: Boolean(value.reasoningPartial),
    cacheHitRate: safeNumber(value.cacheHitRate) !== null && value.cacheHitRate <= 100 ? value.cacheHitRate : null,
    peakTokensPerSecond: timed ? safeNumber(value.peakTokensPerSecond) : null,
    minTokensPerSecond: timed ? safeNumber(value.minTokensPerSecond) : null,
    averageTokensPerSecond: timed ? safeNumber(value.textOutputTokens * 1000 / value.textDurationMs) : null,
    textDurationMs: timed ? value.textDurationMs : null,
    textOutputTokens: timed ? value.textOutputTokens : null,
    intervalCount: timed ? Math.floor(value.intervalCount) : 0,
    partial: Boolean(value.partial),
    rateMode: RATE_MODE
  };
}

function outputSpanMs(terminal, firstTokenMs, finalAnswerAt) {
  const durationMs = safeNumber(terminal?.durationMs);
  const terminalAt = terminal?.eventAtMs;
  if (terminal?.kind !== "task_complete" || terminal.finalAnswer || firstTokenMs === null ||
      durationMs === null || !Number.isFinite(terminalAt) || !Number.isFinite(terminal.eventAt) ||
      !Number.isFinite(finalAnswerAt)) return null;
  // Cross-check the inferred millisecond start against the explicit start so
  // archived/replayed records cannot turn a replay delay into streamed output.
  const anchor = terminalAt - durationMs;
  if (!Number.isFinite(terminal.startedAt) || Math.abs(anchor - terminal.startedAt * 1000) > 2000 ||
      Number.isFinite(terminal.startLogMs) && Math.abs(anchor - terminal.startLogMs) > 2000 ||
      Math.abs(terminalAt - terminal.eventAt * 1000) >= 1000 ||
      finalAnswerAt < anchor + firstTokenMs || finalAnswerAt > terminalAt) return null;
  return finalAnswerAt - (anchor + firstTokenMs);
}

function summarizeTaskTelemetry(lines, terminal, cost, partial = false) {
  const models = [...(Array.isArray(cost?.models) ? cost.models : []), {
    inputTokens: cost?.unattributedInputTokens, cachedInputTokens: cost?.unattributedCachedInputTokens,
    outputTokens: cost?.unattributedOutputTokens, reasoningOutputTokens: cost?.unattributedReasoningOutputTokens
  }];
  // Codex reports reasoning as a subset of output, not additional tokens.
  const outputTokens = models.reduce((sum, model) => Math.min(MAX_SAFE, sum + (safeNumber(model.outputTokens) || 0)), 0);
  const reasoningOutputTokens = models.reduce((sum, model) =>
    Math.min(MAX_SAFE, sum + Math.min(safeNumber(model.outputTokens) || 0, safeNumber(model.reasoningOutputTokens) || 0)), 0);
  const totalTokens = models.reduce((sum, model) => Math.min(MAX_SAFE, sum + (safeNumber(model.inputTokens) || 0) + (safeNumber(model.outputTokens) || 0)), 0);
  const inputTokens = models.reduce((sum, model) => Math.min(MAX_SAFE, sum + (safeNumber(model.inputTokens) || 0)), 0);
  const cachedInputTokens = models.reduce((sum, model) => Math.min(MAX_SAFE, sum + Math.min(safeNumber(model.inputTokens) || 0, safeNumber(model.cachedInputTokens) || 0)), 0);
  let firstTokenMs = safeNumber(terminal?.firstTokenMs);
  let streamingDurationMs = safeNumber(terminal?.streamingDurationMs);
  let serviceTier = normalizeServiceTier(terminal?.serviceTier);
  let appliedTier = normalizeServiceTier(terminal?.appliedTier);
  let currentModel, callTime;
  let reasoningEffort = normalizeReasoningEffort(terminal?.appliedEffort);
  const samples = [], breaks = [];
  let countersKnown = false;
  let cacheCountersKnown = true;
  let cacheSampled = false;
  let reasoningKnown = false;
  let finalAnswerAt = null;
  let turnCounters = null, newerCall = false;
  for (const line of Array.isArray(lines) ? lines : []) {
    if (!USAGE_RECORD_PATTERN.test(line) && !TEXT_EVENT_PATTERN.test(line) &&
        !/"type"\s*:\s*"(?:turn_context|task_started|thread_settings_applied)"/.test(line) &&
        !/"phase"\s*:\s*"final_answer"/.test(line)) continue;
    let record;
    try { record = JSON.parse(line); } catch { continue; }
    if (terminal?.turnId && record.payload?.turn_id && record.payload.turn_id !== terminal.turnId) continue;
    if (terminal?.threadId && record.payload?.thread_id && record.payload.thread_id !== terminal.threadId) continue;
    const message = compactTextEvent(record);
    if (message) {
      const at = Date.parse(record.timestamp);
      if (message.type === "stream_error") {
        if (Number.isFinite(at)) breaks.push({ start: at, end: at });
      } else if (message.item.type !== "AgentMessage") {
        breaks.push({ start: message.started_at_ms, end: message.completed_at_ms });
      } else if (!Number.isFinite(at) || Math.abs(at - message.completed_at_ms) <= 2000) {
        samples.push(message);
      }
      continue;
    }
    if (record.type === "response_item" && record.payload?.role === "assistant" && record.payload?.phase === "final_answer") {
      finalAnswerAt = Date.parse(record.timestamp);
      continue;
    }
    if (record.type === "turn_context" || (record.type === "event_msg" && record.payload?.type === "task_started")) {
      currentModel = record.payload?.model ?? currentModel;
      reasoningEffort = readReasoningEffort(record.payload) ?? reasoningEffort;
      serviceTier = readServiceTier(record) ?? serviceTier;
      continue;
    }
    if (record.type === "event_msg" && record.payload?.type === "thread_settings_applied") {
      if (terminal?.threadId && record.payload.thread_id && terminal.threadId !== record.payload.thread_id) continue;
      const settings = record.payload.thread_settings;
      appliedTier = readServiceTier(record, appliedTier);
      reasoningEffort = readReasoningEffort(settings) ?? reasoningEffort;
      continue;
    }
    const info = tokenUsageInfo(record);
    if (!info) continue;
    currentModel = record.payload?.model ?? currentModel;
    callTime = Date.parse(record.timestamp);
    const nextCounters = readTurnCounters(record, terminal?.turnId, turnCounters);
    if (nextCounters !== turnCounters) {
      turnCounters = nextCounters;
      newerCall = false;
    } else if (turnCounters && !info.turn_token_usage && info.last_token_usage) {
      const last = usageCounterValues(info.last_token_usage);
      if (last.some(n => n > 0) && last.some((n, i) => n !== turnCounters.last[i])) newerCall = true;
    }
    firstTokenMs ??= safeNumber(info.time_to_first_token_ms);
    streamingDurationMs = safeNumber(info.streaming_duration_ms ?? info.stream_duration_ms) ?? streamingDurationMs;
    serviceTier = normalizeServiceTier(info.service_tier ?? info.serviceTier) ?? serviceTier;
    reasoningEffort = readReasoningEffort(info) ?? reasoningEffort;
    const usage = info?.last_token_usage;
    reasoningKnown ||= reasoningCount(usage) !== null;
    const input = safeNumber(usage?.input_tokens ?? usage?.prompt_tokens);
    const cached = safeNumber(usage?.cached_input_tokens ?? usage?.cache_read_input_tokens ?? usage?.input_tokens_details?.cached_tokens ?? usage?.prompt_tokens_details?.cached_tokens);
    if (input > 0 || cached > 0) { cacheSampled = true; cacheCountersKnown &&= cached !== null; }
    const total = safeNumber(info?.total_token_usage?.output_tokens ?? info?.total_token_usage?.completion_tokens);
    const last = safeNumber(usage?.output_tokens ?? usage?.completion_tokens);
    if (total !== null || (last !== null && input !== null)) countersKnown = true;
  }
  const rates = textRates(samples, breaks.sort((a, b) => a.start - b.start), terminal);
  const turn = newerCall ? null : turnCounters;
  const output = turn?.output ?? outputTokens;
  const matchingCalls = countersKnown && reasoningKnown &&
    (!turn || (output === outputTokens && turn.input === inputTokens));
  const reasoning = matchingCalls && (!turn || turn.reasoningPartial)
    ? Math.max(turn?.reasoning ?? 0, reasoningOutputTokens) : turn?.reasoning ?? null;
  const cacheRate = turn && turn.input > 0 && turn.cached != null
    ? turn.cached / turn.input * 100 : cacheSampled && cacheCountersKnown && inputTokens > 0
      ? cachedInputTokens / inputTokens * 100 : null;
  const recorded = safeNumber(terminal?.streamingDurationMs) ?? streamingDurationMs;
  const tier = normalizeServiceTier(terminal?.serviceTier) ?? serviceTier ?? appliedTier;
  return normalizeTaskTelemetry({
    firstTokenMs,
    streamingDurationMs: recorded ?? rates.textDurationMs ?? outputSpanMs(terminal, safeNumber(terminal?.firstTokenMs), finalAnswerAt),
    streamingDurationKind: recorded !== null ? "recorded" : rates.intervalCount ? "text-intervals" : "output-span",
    serviceTier: tier,
    tierMultiplier: tierMultiplier(currentModel, tier, Number.isFinite(callTime) ? callTime : terminal?.eventAtMs),
    reasoningEffort: terminal?.kind === "task_started" ? reasoningEffort
      : normalizeReasoningEffort(terminal?.reasoningEffort) ?? reasoningEffort,
    totalTokens: turn ? turn.input + turn.output : countersKnown ? totalTokens : null,
    outputTokens: turn || countersKnown ? output : null,
    reasoningOutputTokens: reasoning,
    reasoningPartial: turn?.reasoningPartial ?? partial,
    cacheHitRate: cacheRate,
    ...rates,
    partial: partial && !turn
  });
}

module.exports = { compactTextEvent, TEXT_EVENT_PATTERN, normalizeTaskTelemetry, summarizeTaskTelemetry, normalizeServiceTier, readServiceTier,
  normalizeReasoningEffort, readReasoningEffort };
