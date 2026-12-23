const { rolloutFileIdentity, persistedRolloutId: persistedHistoryRolloutId,
  listRolloutFiles, decodedBlocks, ScanBackoff } = require("./rollout-files");
const crypto = require("node:crypto");
const os = require("node:os");
const path = require("node:path");
const { StringDecoder } = require("node:string_decoder");
const { readGoalContexts, normalizeTaskContext } = require("./codex-task-context");
const { normalizeTaskTelemetry, summarizeTaskTelemetry, normalizeServiceTier, readServiceTier,
  normalizeReasoningEffort, readReasoningEffort, compactTextEvent, TEXT_EVENT_PATTERN } = require("./task-telemetry");
const { configuredSessionRoots, discoverCodexSources } = require("./codex-sources");
const { tokenUsageInfo, compactUsage, USAGE_RECORD_PATTERN } = require("./usage-record");

const {
  PRICING_DATE,
  createTaskCostCounter,
  summarizeRolloutLines
} = require("./codex-cost-usage");

const ACTIVE_LOOKBACK_MS = 7 * 24 * 60 * 60 * 1_000;
const ACTIVE_INACTIVITY_TIMEOUT_MS = 15 * 60 * 1_000;
const PERSISTENT_INACTIVITY_TIMEOUT_MS = 6 * 60 * 60 * 1_000;
const PROJECT_HEAD_BYTES = 512 * 1024;
const { readLogWindow } = require("./task-log-window");
const MAX_CANDIDATE_FILES = 96;
const MAX_ACTIVE_TASKS = 32;
const MAX_TOTAL_SCAN_BYTES = 256 * 1024 * 1024;
const MAX_HISTORY_FILES = 1_000;
const MAX_HISTORY_FILE_BYTES = Number.MAX_SAFE_INTEGER;
const MAX_HISTORY_TOTAL_BYTES = 2 * 1024 * 1024 * 1024;
const HISTORY_CACHE_MS = 15 * 60 * 1_000;
const TASK_HISTORY_SCHEMA_VERSION = 2;
const MAX_PERSISTED_HISTORY_ROLLOUTS = 1_000;

const TASK_OUTCOMES = new Set([
  "completed",
  "manual-interrupted",
  "abnormal-interrupted",
  "managed-stopped"
]);

function normalizeTimestampSeconds(value, fallback) {
  if (Number.isFinite(value) && value > 0) return Math.floor(value);
  const parsed = typeof fallback === "string" ? Date.parse(fallback) : NaN;
  return Number.isFinite(parsed) ? Math.floor(parsed / 1_000) : null;
}

function normalizeTurnId(value) {
  if (typeof value !== "string") return null;
  const normalized = value.trim();
  if (!normalized || normalized.length > 128 || !/^[a-zA-Z0-9._:-]+$/.test(normalized)) {
    return null;
  }
  return normalized;
}

function normalizeProjectName(value) {
  if (typeof value !== "string") return null;
  const trimmed = value.trim().replace(/[\\/]+$/, "");
  if (!trimmed || trimmed.length > 1_024) return null;
  const basename = path.win32.basename(trimmed) || path.posix.basename(trimmed);
  const normalized = basename
    .replace(/[\u0000-\u001f\u007f]/g, "")
    .trim()
    .slice(0, 80);
  return normalized || null;
}

function normalizeTaskOutcome(value) {
  return TASK_OUTCOMES.has(value) ? value : "abnormal-interrupted";
}

function parseRelevantRecord(line) {
  if (typeof line !== "string" || !line) return null;
  if (/"type"\s*:\s*"turn_context"/.test(line)) {
    try {
      const record = JSON.parse(line);
      if (record.type === "turn_context") return {
        kind: "turn_context", turnId: normalizeTurnId(record.payload?.turn_id),
        reasoningEffort: readReasoningEffort(record.payload)
      };
    } catch { return null; }
  }
  const isRelevant = /"type"\s*:\s*"(?:task_started|task_complete|task_completed|turn_aborted|session_meta|response_item|UserMessage|user_message)"/.test(line);
  if (!isRelevant) return null;
  if (/"type"\s*:\s*"response_item"/.test(line) &&
      !/"phase"\s*:\s*"final_answer"|"name"\s*:\s*"(?:functions\.)?request_user_input(?:_async)?"|"role"\s*:\s*"user"/.test(line)) return null;
  try {
    const record = JSON.parse(line.replace(/^\uFEFF/, ""));
    const payloadType = record?.payload?.type;
    if (record.type === "response_item" && (payloadType === "function_call" || payloadType === "custom_tool_call") &&
        /^(?:functions\.)?request_user_input(?:_async)?$/.test(record.payload.name)) {
      return { kind: "question", turnId: normalizeTurnId(record.payload.turn_id) };
    }
    if (record.type === "response_item" && payloadType === "message" && record.payload.role === "user") {
      return { kind: "user_input", turnId: normalizeTurnId(record.payload.turn_id) };
    }
    if (record.type === "event_msg" && (payloadType === "user_message" ||
        (payloadType === "item_completed" && record.payload.item?.type === "UserMessage"))) {
      return { kind: "user_input", turnId: normalizeTurnId(record.payload.turn_id) };
    }
    if (record.type === "response_item" && record.payload?.role === "assistant" &&
        record.payload?.phase === "final_answer") {
      return { kind: "task_complete", eventAt: normalizeTimestampSeconds(null, record.timestamp),
        eventAtMs: Date.parse(record.timestamp), completedAtExplicit: true, durationSeconds: null, turnId: null, finalAnswer: true };
    }
    if (
      record?.type === "event_msg" &&
      ["task_started", "task_complete", "task_completed", "turn_aborted"].includes(payloadType)
    ) {
      const durationMs = Number(record.payload.duration_ms);
      const reason = typeof record.payload.reason === "string" &&
        record.payload.reason.length <= 64
        ? record.payload.reason.trim().toLowerCase()
        : null;
      return {
        kind: payloadType === "task_completed" ? "task_complete" : payloadType,
        startedAt: normalizeTimestampSeconds(record.payload.started_at, payloadType === "task_started" ? record.timestamp : null),
        eventAt: normalizeTimestampSeconds(
          record.payload.completed_at,
          record.timestamp
        ),
        eventAtMs: Date.parse(record.timestamp),
        durationSeconds: Number.isFinite(durationMs) && durationMs >= 0
          ? Math.floor(durationMs / 1_000)
          : null,
        durationMs: Number.isFinite(record.payload.duration_ms) && record.payload.duration_ms >= 0
          ? record.payload.duration_ms : null,
        firstTokenMs: Number.isFinite(record.payload.time_to_first_token_ms) && record.payload.time_to_first_token_ms >= 0
          ? record.payload.time_to_first_token_ms : null,
        streamingDurationMs: Number.isFinite(record.payload.streaming_duration_ms ?? record.payload.stream_duration_ms) &&
          (record.payload.streaming_duration_ms ?? record.payload.stream_duration_ms) >= 0
          ? (record.payload.streaming_duration_ms ?? record.payload.stream_duration_ms) : null,
        serviceTier: normalizeServiceTier(record.payload.service_tier ?? record.payload.serviceTier),
        reasoningEffort: readReasoningEffort(record.payload),
        completedAtExplicit: Number.isFinite(record.payload.completed_at),
        reason,
        turnId: normalizeTurnId(record.payload.turn_id),
        rootTurnId: normalizeTurnId(record.payload.root_turn_id || record.payload.turn_attribution?.root_turn_id),
        parentTurnId: normalizeTurnId(record.payload.turn_attribution?.parent_turn_id),
        resumesInterrupted: ["resume_interrupted_task", "steer", "steering"].includes(record.payload.turn_attribution?.turn_trigger)
      };
    }
    if (record?.type === "session_meta") {
      const spawn = record.payload?.source?.subagent?.thread_spawn || record.payload?.source?.subagent?.spawn || record.payload?.source?.subagent ||
        record.payload?.source?.spawn;
      return {
        kind: "session_meta",
        projectName: normalizeProjectName(record?.payload?.cwd),
        threadId: normalizeTurnId(record.payload?.id),
        sessionId: normalizeTurnId(record.payload?.session_id),
        taskKind: spawn && typeof spawn === "object" ? "subagent" : "task",
        parentThreadId: normalizeTurnId(record.payload?.parent_thread_id || spawn?.parent_thread_id)
      };
    }
  } catch {
    return null;
  }
  return null;
}

function terminalDuration(startRecord, terminalRecord, syntheticEvidence = false) {
  if (Number.isFinite(terminalRecord?.durationSeconds)) {
    return {
      elapsedSeconds: Math.max(0, terminalRecord.durationSeconds),
      durationKnown: true
    };
  }
  // Replayed final-answer timestamps are ingestion times; explicit lifecycle
  // durations remain valid. Without those, only a non-replayed start can time
  // a final answer safely.
  if (terminalRecord?.finalAnswer &&
      (!Number.isFinite(startRecord?.eventAt) ||
       Math.abs(startRecord.eventAt - startRecord.startedAt) > 1)) {
    return { elapsedSeconds: 0, durationKnown: false };
  }
  if (
    terminalRecord?.completedAtExplicit &&
    Number.isFinite(terminalRecord.eventAt) &&
    Number.isFinite(startRecord?.startedAt)
  ) {
    return {
      elapsedSeconds: Math.max(0, terminalRecord.eventAt - startRecord.startedAt),
      durationKnown: true
    };
  }
  const evidenceStartedAt = startRecord?.eventAt ?? startRecord?.startedAt;
  if (
    syntheticEvidence &&
    Number.isFinite(terminalRecord?.eventAt) &&
    Number.isFinite(evidenceStartedAt)
  ) {
    return {
      elapsedSeconds: Math.max(0, terminalRecord.eventAt - evidenceStartedAt),
      durationKnown: true
    };
  }
  return { elapsedSeconds: 0, durationKnown: false };
}

function isLifecycleRecord(record) {
  return Boolean(record && [
    "task_started",
    "task_complete",
    "turn_aborted"
  ].includes(record.kind));
}

// The async tool's immediate output acknowledges delivery, not a user reply.
// Retain only that a question was asked; never keep its contents or arguments.
function trackTurnInput(start, record) {
  if (!start || !record || (record.turnId && start.turnId && record.turnId !== start.turnId)) return;
  if (record.kind === "question") start.waitingForInput = true;
  if (record.kind === "user_input") start.waitingForInput = false;
  if (record.kind === "turn_context" && record.reasoningEffort) start.reasoningEffort = record.reasoningEffort;
}

function needsExplicitEnd(start) {
  return start?.waitingForInput || (start?.rootTurnId && start.reasoningEffort === "persistent");
}

function continuesTurn(record, start, provisional) {
  if (!start || !provisional?.finalAnswer) return false;
  if (record?.kind === "user_input" || record?.kind === "question") return !record.turnId || record.turnId === start.turnId;
  return record?.kind === "turn_context" && record.turnId && record.turnId === start.turnId;
}

function findLastLifecycle(lines) {
  let start = null, latest = null;
  for (let index = 0; index < lines.length; index += 1) {
    const record = parseRelevantRecord(lines[index]);
    if (!record) continue;
    if (record.kind === "task_started") {
      start = latest = { index, record };
      continue;
    }
    trackTurnInput(start?.record, record);
    if (record.finalAnswer && latest && latest !== start && !latest.record.finalAnswer) continue;
    if (continuesTurn(record, start?.record, latest?.record)) latest = start;
    else if (isLifecycleRecord(record) && (!start || !record.turnId || record.turnId === start.record.turnId ||
        (record.startedAt && record.startedAt > start.record.startedAt))) latest = { index, record };
  }
  return latest?.record.finalAnswer && needsExplicitEnd(start?.record) ? start : latest;
}

function findMatchingStart(lines, terminalIndex, turnId) {
  for (let index = terminalIndex - 1; index >= 0; index -= 1) {
    const record = parseRelevantRecord(lines[index]);
    if (record?.kind !== "task_started") continue;
    if (!turnId || !record.turnId || record.turnId === turnId) {
      return { index, record };
    }
  }
  return null;
}

function projectNameFromLines(lines, fallback) {
  let projectName = normalizeProjectName(fallback);
  for (const line of lines) {
    const record = parseRelevantRecord(line);
    if (record?.kind === "session_meta" && record.projectName) {
      projectName = record.projectName;
    }
  }
  return projectName;
}

function timestampFromLine(line) {
  if (typeof line !== "string") return null;
  const match = line.match(/"timestamp"\s*:\s*"([^"]{10,40})"/);
  return match ? normalizeTimestampSeconds(null, match[1]) : null;
}

function latestTimestampFromLines(lines, fallback = null) {
  let latest = Number.isFinite(fallback) ? fallback : null;
  for (const line of Array.isArray(lines) ? lines : []) {
    const timestamp = timestampFromLine(line);
    if (timestamp && (!latest || timestamp > latest)) latest = timestamp;
  }
  return latest;
}

function latestTimestampMsFromLines(lines, fallback = null) {
  let latest = Number.isFinite(fallback) ? fallback : null;
  for (const line of Array.isArray(lines) ? lines : []) {
    const match = line.match(/"timestamp"\s*:\s*"([^"]{10,40})"/);
    const at = match ? Date.parse(match[1]) : NaN;
    if (Number.isFinite(at) && at > 0 && (latest === null || at > latest)) latest = at;
  }
  return latest;
}

function compactTaskLines(lines) {
  const compact = [];
  for (const line of lines) {
    if (!TEXT_EVENT_PATTERN.test(line) &&
        !/"type"\s*:\s*"(?:turn_context|thread_settings_applied|token_count|token_usage_record|task_started|task_complete|task_completed|turn_aborted|response_item|UserMessage|user_message)"/.test(line)) continue;
    try {
      const record = JSON.parse(line);
      const textEvent = compactTextEvent(record);
      if (textEvent) {
        compact.push(JSON.stringify({ type: "event_msg", timestamp: record.timestamp, payload: {
          ...textEvent, turn_id: normalizeTurnId(record.payload.turn_id), thread_id: normalizeTurnId(record.payload.thread_id)
        } }));
      } else if (record.type === "turn_context") {
        compact.push(JSON.stringify({ type: record.type, timestamp: record.timestamp, payload: { model: safeModel(record.payload?.model),
          turn_id: normalizeTurnId(record.payload?.turn_id),
          service_tier: readServiceTier(record), reasoning_effort: readReasoningEffort(record.payload) } }));
      } else if (record.type === "event_msg" && record.payload?.type === "thread_settings_applied") {
        compact.push(JSON.stringify({ type: "event_msg", timestamp: record.timestamp,
          payload: { type: "thread_settings_applied", thread_id: normalizeTurnId(record.payload.thread_id),
            thread_settings: { service_tier: readServiceTier(record),
              reasoning_effort: readReasoningEffort(record.payload.thread_settings) } } }));
      } else if (tokenUsageInfo(record)) {
        const info = tokenUsageInfo(record);
        const safeInfo = { total_token_usage: compactUsage(info.total_token_usage), last_token_usage: compactUsage(info.last_token_usage),
          turn_token_usage: compactUsage(info.turn_token_usage),
          time_to_first_token_ms: typeof info.time_to_first_token_ms === "number" ? info.time_to_first_token_ms : undefined,
          streaming_duration_ms: typeof (info.streaming_duration_ms ?? info.stream_duration_ms) === "number"
            ? (info.streaming_duration_ms ?? info.stream_duration_ms) : undefined,
          service_tier: normalizeServiceTier(info.service_tier ?? info.serviceTier), reasoning_effort: readReasoningEffort(info) };
        // Keep the format identity: resumed threads can have different cumulative
        // baselines. The shared mirror adapter needs both original record types.
        const owner = { turn_id: normalizeTurnId(record.payload?.turn_id), thread_id: normalizeTurnId(record.payload?.thread_id) };
        compact.push(JSON.stringify({ type: record.type, timestamp: record.timestamp,
          payload: record.type === "token_usage_record"
            ? { ...owner, usage: safeInfo.last_token_usage, thread_token_usage: safeInfo.total_token_usage,
                model: safeModel(record.payload?.model), turn_token_usage: safeInfo.turn_token_usage,
                time_to_first_token_ms: safeInfo.time_to_first_token_ms, streaming_duration_ms: safeInfo.streaming_duration_ms,
                service_tier: safeInfo.service_tier, reasoning_effort: safeInfo.reasoning_effort }
            : { ...owner, type: "token_count", info: safeInfo } }));
      } else {
        const relevant = parseRelevantRecord(line);
        if (!relevant) continue;
        if (relevant.kind === "question") {
          compact.push(JSON.stringify({ type: "response_item", timestamp: record.timestamp,
            payload: { type: "function_call", name: "request_user_input", turn_id: relevant.turnId } }));
          continue;
        }
        if (relevant.kind === "user_input") {
          compact.push(JSON.stringify({ type: "event_msg", timestamp: record.timestamp, payload: { type: "user_message", turn_id: relevant.turnId } }));
          continue;
        }
        compact.push(JSON.stringify(relevant.finalAnswer
          ? { type: "response_item", timestamp: record.timestamp, payload: { role: "assistant", phase: "final_answer" } }
          : { type: "event_msg", timestamp: record.timestamp, payload: { type: relevant.kind, turn_id: relevant.turnId,
              root_turn_id: relevant.rootTurnId, turn_attribution: { parent_turn_id: relevant.parentTurnId,
                turn_trigger: relevant.resumesInterrupted ? "resume_interrupted_task" : undefined }, started_at: relevant.startedAt, completed_at: record.payload?.completed_at,
              duration_ms: relevant.durationMs ?? undefined, time_to_first_token_ms: relevant.firstTokenMs ?? undefined,
              streaming_duration_ms: relevant.streamingDurationMs ?? undefined, service_tier: relevant.serviceTier ?? undefined,
              reasoning_effort: relevant.reasoningEffort ?? undefined, reason: relevant.reason } }));
      }
    } catch {}
  }
  const latest = latestTimestampMsFromLines(lines);
  if (latest) compact.push(JSON.stringify({ timestamp: new Date(latest).toISOString() }));
  return compact;
}

function safeModel(model) {
  return typeof model === "string" && /^[a-z0-9._:/-]{1,128}$/i.test(model) ? model : undefined;
}

function normalizeCostModels(models) {
  return (Array.isArray(models) ? models : []).slice(0, 32).map(model => ({
    model: typeof model?.model === "string" ? model.model.slice(0, 128) : "unknown",
    estimatedCostUsd: Number.isFinite(model?.estimatedCostUsd)
      ? Math.max(0, model.estimatedCostUsd)
      : null,
    priced: Boolean(model?.priced),
    inputTokens: Number.isFinite(model?.inputTokens)
      ? Math.max(0, Math.floor(model.inputTokens))
      : 0,
    cachedInputTokens: Number.isFinite(model?.cachedInputTokens)
      ? Math.max(0, Math.floor(model.cachedInputTokens))
      : 0,
    outputTokens: Number.isFinite(model?.outputTokens)
      ? Math.max(0, Math.floor(model.outputTokens))
      : 0,
    reasoningOutputTokens: Number.isFinite(model?.reasoningOutputTokens) && Number.isFinite(model?.outputTokens)
      ? Math.max(0, Math.floor(Math.min(model.reasoningOutputTokens, model.outputTokens))) : 0
  }));
}

function summarizeTaskCost(lines, now, appliedTier) {
  const cost = summarizeRolloutLines([{ lines, appliedTier }], now);
  return {
    estimatedCostUsd: cost.estimatedCostUsd,
    hasUnpricedModels: cost.hasUnpricedModels || cost.hasUnattributedUsage,
    unattributedInputTokens: cost.unattributedInputTokens,
    unattributedCachedInputTokens: cost.unattributedCachedInputTokens,
    unattributedOutputTokens: cost.unattributedOutputTokens,
    unattributedReasoningOutputTokens: cost.unattributedReasoningOutputTokens,
    models: normalizeCostModels(cost.models)
  };
}

function appliedSettingsBefore(lines, index, ownerId, fallback = {}) {
  let appliedTier, appliedEffort;
  for (let i = index - 1; i >= 0; i -= 1) {
    if (!/"type"\s*:\s*"thread_settings_applied"/.test(lines[i])) continue;
    try {
      const record = JSON.parse(lines[i]);
      if (record.type !== "event_msg" || record.payload?.type !== "thread_settings_applied" ||
          (ownerId && record.payload.thread_id && record.payload.thread_id !== ownerId)) continue;
      if (appliedTier === undefined) appliedTier = readServiceTier(record);
      appliedEffort ??= readReasoningEffort(record.payload.thread_settings);
      if (appliedTier !== undefined && appliedEffort) break;
    } catch {}
  }
  return { appliedTier: appliedTier === undefined ? fallback.appliedTier : appliedTier,
    appliedEffort: appliedEffort ?? fallback.appliedEffort };
}

function summarizeTaskWindow(lines, now = Date.now(), metadata = {}) {
  const safeLines = Array.isArray(lines) ? lines : [];
  let lifecycle = findLastLifecycle(safeLines);
  if (metadata.provisional && lifecycle?.record.finalAnswer) {
    lifecycle = findMatchingStart(safeLines, lifecycle.index, null) || lifecycle;
  }
  if (!lifecycle) return { task: null, terminalTask: null, lifecycleKey: null };

  const nowSeconds = Math.floor(now / 1_000);
  const projectName = projectNameFromLines(safeLines, metadata.projectName);
  const session = safeLines.map(parseRelevantRecord).find(record => record?.kind === "session_meta") || {};
  const first = lifecycle.record.kind === "task_started" ? lifecycle :
    findMatchingStart(safeLines, lifecycle.index, lifecycle.record.turnId);
  const trigger = first?.record || lifecycle.record;
  const resumed = trigger.resumesInterrupted && first ? findLastLifecycle(safeLines.slice(0, first.index))?.record : null;
  const context = normalizeTaskContext({ ...session, ...metadata, rootTurnId: trigger.rootTurnId || lifecycle.record.rootTurnId,
    parentTurnId: trigger.parentTurnId, resumesInterrupted: trigger.resumesInterrupted,
    continuationOf: resumed?.kind === "turn_aborted" ? resumed.turnId : null });
  const started = trigger.startedAt, ended = lifecycle.record.kind === "task_started" ? now : lifecycle.record.eventAtMs;
  if (context.goalId && (ended < context.goalCreatedAtMs || (context.goalStatus !== "active" && started * 1000 > context.goalUpdatedAtMs))) {
    Object.assign(context, normalizeTaskContext({ ...context, taskKind: context.taskKind === "subagent" ? "subagent" : "task",
      goalId: null, goalThreadId: null, goalStatus: null, goalCreatedAtMs: null, goalUpdatedAtMs: null, goalTimeUsedSeconds: null, goalTokensUsed: 0, goalTokenBudget: null }));
  }
  if (lifecycle.record.kind === "task_started") {
    const startedAt = lifecycle.record.startedAt;
    if (!Number.isFinite(startedAt) || startedAt <= 0 || startedAt > nowSeconds + 300) {
      return { task: null, terminalTask: null, lifecycleKey: null };
    }
    const settings = appliedSettingsBefore(safeLines, lifecycle.index, context.threadId, metadata);
    const cost = summarizeTaskCost(safeLines.slice(lifecycle.index), now, settings.appliedTier);
    return {
      task: {
        id: lifecycle.record.turnId,
        waitingForInput: Boolean(lifecycle.record.waitingForInput),
        projectName,
        startedAt,
        elapsedSeconds: Math.max(0, nowSeconds - startedAt),
        telemetry: summarizeTaskTelemetry(safeLines.slice(lifecycle.index),
          { ...lifecycle.record, startedAt, eventAt: now / 1000, durationMs: null,
            threadId: context.threadId, ...settings }, cost, Boolean(metadata.partial)),
        ...cost,
        partial: Boolean(metadata.partial),
        ...context,
        pricingDate: PRICING_DATE
      },
      terminalTask: null,
      lifecycleKey: `started:${lifecycle.record.turnId || startedAt}`
    };
  }

  const start = first;
  const startedAt = lifecycle.record.startedAt || start?.record?.startedAt;
  const endedAt = lifecycle.record.eventAt;
  if (!Number.isFinite(startedAt) || startedAt <= 0) {
    return {
      task: null,
      terminalTask: null,
      lifecycleKey: `${lifecycle.record.kind}:${lifecycle.record.turnId || endedAt || "unknown"}`
    };
  }
  const duration = terminalDuration(start?.record, lifecycle.record);
  let segmentStart = start?.index ?? 0;
  if (!start) {
    for (let i = lifecycle.index - 1; i >= 0; i -= 1) {
      const previous = parseRelevantRecord(safeLines[i]);
      if (isLifecycleRecord(previous) && !previous.finalAnswer) { segmentStart = i + 1; break; }
    }
  }
  const segment = safeLines.slice(segmentStart, lifecycle.record.finalAnswer ? undefined : lifecycle.index + 1);
  const partial = Boolean(metadata.partial || !start);
  const settings = appliedSettingsBefore(safeLines, segmentStart, context.threadId, metadata);
  const cost = summarizeTaskCost(segment, now, settings.appliedTier);
  const outcome = lifecycle.record.kind === "task_complete"
    ? "completed"
    : (
        lifecycle.record.reason === "interrupted"
          ? "manual-interrupted"
          : (context.goalStatus || context.taskKind === "subagent") &&
              ["goal_complete", "goal_paused", "budget_limit", "usage_limit", "agent_closed", "parent_complete"].includes(lifecycle.record.reason)
            ? "managed-stopped" : "abnormal-interrupted"
      );
  return {
    task: null,
    terminalIndex: lifecycle.index,
    terminalTask: {
      id: lifecycle.record.turnId || start?.record?.turnId,
      projectName,
      startedAt,
      endedAt: Number.isFinite(endedAt)
        ? endedAt
        : startedAt + duration.elapsedSeconds,
      completedAt: Math.floor(lifecycle.record.eventAtMs / 1_000) === endedAt
        ? lifecycle.record.eventAtMs : (endedAt ?? startedAt + duration.elapsedSeconds) * 1_000,
      elapsedSeconds: duration.elapsedSeconds,
      durationKnown: duration.durationKnown,
      explicitTerminal: !lifecycle.record.finalAnswer,
      telemetry: summarizeTaskTelemetry(segment, { ...lifecycle.record, turnId: lifecycle.record.turnId || start?.record?.turnId,
        startedAt, startLogMs: start?.record.eventAtMs,
        threadId: context.threadId, ...settings }, cost, partial),
      outcome,
      ...context,
      ...cost,
      partial,
      pricingDate: PRICING_DATE
    },
    lifecycleKey: `${outcome}:${lifecycle.record.turnId || startedAt}:${
      Number.isFinite(endedAt) ? endedAt : duration.elapsedSeconds
    }`
  };
}

function summarizeActiveTaskLines(lines, now = Date.now(), metadata = {}) {
  return summarizeTaskWindow(lines, now, metadata).task;
}

async function readProjectNameFromHead(handle, fileSize, byteBudget) {
  const size = Math.min(fileSize, PROJECT_HEAD_BYTES, byteBudget);
  if (size <= 0) return { projectName: null, bytesRead: 0 };
  const buffer = Buffer.alloc(size);
  const { bytesRead } = await handle.read(buffer, 0, size, 0);
  const lines = buffer.subarray(0, bytesRead).toString("utf8").split(/\r?\n/);
  for (const line of lines) {
    const record = parseRelevantRecord(line);
    if (record?.kind === "session_meta" && record.projectName) {
      return { projectName: record.projectName, threadId: record.threadId, sessionId: record.sessionId,
        taskKind: record.taskKind, parentThreadId: record.parentThreadId, bytesRead };
    }
  }
  return { projectName: null, bytesRead };
}

function historyRolloutFingerprint(file) {
  const size = Math.max(0, Math.floor(Number(file?.size) || 0));
  const mtimeMs = Math.max(0, Math.floor(Number(file?.mtimeMs) || 0));
  return crypto
    .createHash("sha256")
    .update(`turn-cost-rate-v4:${file.compressed ? "z:" : ""}${size}:${mtimeMs}:${file?.archived ? "a" : "s"}`)
    .digest("hex");
}

function inspectTaskWindow(lines, observedTurnId) {
  const lifecycle = findLastLifecycle(lines);
  if (!lifecycle) return {};
  const { record, index } = lifecycle;
  const start = record.kind === "task_started" || findMatchingStart(lines, index, record.turnId);
  const observed = !observedTurnId || record.turnId === observedTurnId ||
    lines.some(line => parseRelevantRecord(line)?.turnId === observedTurnId);
  return { index, complete: Boolean(start && observed),
    explicitTerminal: !record.finalAnswer && record.kind !== "task_started" && Number.isFinite(record.startedAt) };
}

const taskWindowHooks = {
  compact: compactTaskLines, inspect: inspectTaskWindow,
  head: readProjectNameFromHead, settings: appliedSettingsBefore
};

function trimTaskWindow(window) {
  const { lines } = window;
  let bytes = 0, cut = lines.length;
  while (cut > 0 && bytes < 768 * 1024) bytes += Buffer.byteLength(lines[--cut]);
  if (!cut) return bytes;
  // Keep the latest lifecycle even when a very long turn exhausts the
  // compact-cache budget. Its call breakdown is partial, not its identity.
  const life = findLastLifecycle(lines);
  const start = life?.record.kind === "task_started" ? life :
    life && findMatchingStart(lines, life.index, life.record.turnId);
  const keep = [];
  const from = Math.min(cut, start?.index ?? cut);
  Object.assign(window, appliedSettingsBefore(lines, from, window.threadId, window));
  if (start && start.index < cut) {
    keep.push(lines[start.index]);
    const latest = new Map();
    for (let i = start.index + 1; i < cut; i++) {
      const line = lines[i];
      if (/"type":"turn_context"/.test(line)) latest.set("context", i);
      if (/"type":"thread_settings_applied"/.test(line)) latest.set("settings", i);
      if (/"turn_token_usage":/.test(line)) latest.set("usage", i);
      const record = parseRelevantRecord(line);
      if (record?.kind === "question" || record?.kind === "user_input") latest.set("input", i);
      if (isLifecycleRecord(record)) latest.set("lifecycle", i);
    }
    for (const i of [...latest.values()].sort((a,b) => a-b)) keep.push(lines[i]);
  }
  if (!start && life && life.index < cut) keep.push(lines[life.index]);
  window.lines = keep.concat(lines.slice(cut));
  if (!start || start.index < cut) window.partial = window.trimmed = true;
  return bytes + keep.reduce((sum, line) => sum + Buffer.byteLength(line), 0);
}

function createTaskHistory(observedAt, truncated = false) {
  return {
    available: true,
    totalTaskCount: 0,
    timedTaskCount: 0,
    totalElapsedSeconds: 0,
    totalEstimatedCostUsd: 0,
    costRateSample: { seconds: 0, usd: 0 },
    completedTaskCount: 0,
    manualInterruptedTaskCount: 0,
    abnormalInterruptedTaskCount: 0,
    managedStoppedTaskCount: 0,
    longestElapsedSeconds: 0,
    highestEstimatedCostUsd: 0,
    observedAt,
    truncated
  };
}

function addTaskToHistory(history, task) {
  if (!task) return;
  const elapsedSeconds = Math.max(0, Math.floor(Number(task.elapsedSeconds) || 0));
  const cost = Number(task.estimatedCostUsd);
  history.totalTaskCount += 1;
  if (task.durationKnown) {
    history.timedTaskCount += 1;
    history.totalElapsedSeconds += elapsedSeconds;
    history.longestElapsedSeconds = Math.max(
      history.longestElapsedSeconds,
      elapsedSeconds
    );
  }
  if (Number.isFinite(cost) && cost >= 0) {
    history.totalEstimatedCostUsd += cost;
    history.highestEstimatedCostUsd = Math.max(history.highestEstimatedCostUsd, cost);
    if (task.durationKnown && elapsedSeconds > 0 && task.fullyPriced) {
      history.costRateSample.seconds += elapsedSeconds;
      history.costRateSample.usd += cost;
    }
  }
  if (task.outcome === "completed") history.completedTaskCount += 1;
  else if (task.outcome === "manual-interrupted") history.manualInterruptedTaskCount += 1;
  else if (task.outcome === "managed-stopped") history.managedStoppedTaskCount += 1;
  else history.abnormalInterruptedTaskCount += 1;
}

function finalizeHistory(history) {
  const outcomeTotal = Math.max(0, Math.floor(history.completedTaskCount)) +
    Math.max(0, Math.floor(history.manualInterruptedTaskCount)) +
    Math.max(0, Math.floor(history.abnormalInterruptedTaskCount)) +
    Math.max(0, Math.floor(history.managedStoppedTaskCount));
  history.totalTaskCount = Math.max(0, Math.floor(history.totalTaskCount));
  history.timedTaskCount = Math.max(0, Math.floor(history.timedTaskCount));
  history.totalTaskCount = Math.max(
    history.totalTaskCount,
    history.timedTaskCount,
    outcomeTotal
  );
  history.totalElapsedSeconds = Math.max(0, Math.floor(history.totalElapsedSeconds));
  history.totalElapsedSeconds = Math.max(
    history.totalElapsedSeconds,
    Math.max(0, Math.floor(history.longestElapsedSeconds))
  );
  history.totalEstimatedCostUsd = Number(history.totalEstimatedCostUsd.toFixed(6));
  history.highestEstimatedCostUsd = Number(history.highestEstimatedCostUsd.toFixed(6));
  history.totalEstimatedCostUsd = Math.max(
    history.totalEstimatedCostUsd,
    history.highestEstimatedCostUsd
  );
  return history;
}

// Pause at byte boundaries even inside a line. Only one large history stream is
// kept open by the worker. An interrupted worker restarts from the committed entry.
async function* historyLines(file, history, batchBytes) {
  if (!file.size) return;
  const decoder = new StringDecoder("utf8");
  const stream = decodedBlocks(file);
  let carry = "", skipped = false, read = 0, batch = 0;
  for await (const buffer of stream) {
    let offset = 0;
    while (offset < buffer.length) {
      const size = Math.min(batchBytes - batch, buffer.length - offset);
      const parts = decoder.write(buffer.subarray(offset, offset + size)).split("\n");
      for (let i = 0; i < parts.length; i++) {
        if (!skipped) carry += parts[i];
        if (carry.length > 4 * 1024 * 1024) {
          // Only discard known non-telemetry envelopes. A quoted type inside
          // a message is never sufficient evidence to suppress truncation.
          const prefix = carry.slice(0, 512);
          if (!/^\{"timestamp":"[^"]+","type":(?:"compacted"|"response_item","payload":\{"type":"(?:custom_tool_call_output|function_call_output)")/.test(prefix)) {
            history.truncated = true;
          }
          carry = ""; skipped = true;
        }
        if (i < parts.length - 1) {
          if (!skipped && carry) yield carry;
          carry = ""; skipped = false;
        }
      }
      offset += size; read += size; batch += size;
      if (batch === batchBytes && (file.compressed || read < file.size)) { batch = 0; yield null; }
    }
  }
  if (!file.compressed && read !== file.size) throw new Error("History file changed during scan");
  if (!skipped && carry) yield carry + decoder.end();
}

async function* scanTaskHistoryFile(file, history, now, goalContexts = new Map(), batchBytes) {
  let projectName = null;
  let context = {};
  let active = null;
  let appliedTier = null;
  let pendingFinal = null;
  let lastObservedAt = null;
  const lines = historyLines(file, history, batchBytes);

  function finishActive(
    terminal,
    outcomeOverride = null,
    syntheticDurationEvidence = false
  ) {
    if (!active) return;
    const endedAt = Number.isFinite(terminal?.eventAt)
      ? terminal.eventAt
      : Math.max(active.startedAt, Math.floor(file.mtimeMs / 1_000));
    const duration = terminalDuration(
      {
        startedAt: active.startedAt,
        eventAt: active.eventAt
      },
      terminal,
      syntheticDurationEvidence
    );
    const cost = active.cost.summary();
    addTaskToHistory(history, {
      elapsedSeconds: duration.elapsedSeconds,
      durationKnown: duration.durationKnown,
      estimatedCostUsd: cost.estimatedCostUsd,
      fullyPriced: cost.models.length > 0 && !cost.hasUnpricedModels && !cost.hasUnattributedUsage,
      outcome: outcomeOverride || (
        terminal?.kind === "task_complete"
          ? "completed"
          : (
              terminal?.reason === "interrupted"
                ? "manual-interrupted"
                : (context.goalStatus || context.taskKind === "subagent") && ["goal_complete", "goal_paused", "budget_limit", "usage_limit", "agent_closed", "parent_complete"].includes(terminal?.reason)
                  ? "managed-stopped" : "abnormal-interrupted"
            )
      )
    });
    active = null;
    pendingFinal = null;
  }

  for await (const line of lines) {
    if (line === null) { yield; continue; }
    if (/"type"\s*:\s*"thread_settings_applied"/.test(line)) {
      try {
        const record = JSON.parse(line);
        if (record.type === "event_msg" && record.payload?.type === "thread_settings_applied") {
          appliedTier = readServiceTier(record, appliedTier);
          if (active) active.cost.consume(line);
          continue;
        }
      } catch {}
    }
    const lineTimestamp = timestampFromLine(line);
    if (lineTimestamp && (!lastObservedAt || lineTimestamp > lastObservedAt)) {
      lastObservedAt = lineTimestamp;
    }
    const record = parseRelevantRecord(line);
    trackTurnInput(active, record);
    if (continuesTurn(record, active, pendingFinal)) pendingFinal = null;
    if (record?.kind === "session_meta") {
      if (record.projectName) projectName = record.projectName;
      context = { ...record, ...(goalContexts.get(record.threadId) || goalContexts.get(record.parentThreadId) || {}) };
      continue;
    }
    if (record?.kind === "task_started") {
      if (active && record.turnId && record.turnId === active.turnId) continue;
      if (active) {
        if (pendingFinal) finishActive(pendingFinal);
        else finishActive({
          eventAt: record.eventAt || record.startedAt,
          durationSeconds: null
        }, context.goalStatus ? "managed-stopped" : "abnormal-interrupted", true);
      }
      if (Number.isFinite(record.startedAt) && record.startedAt > 0) {
        active = {
          turnId: record.turnId,
          rootTurnId: record.rootTurnId,
          reasoningEffort: record.reasoningEffort,
          startedAt: record.startedAt,
          eventAt: record.eventAt,
          projectName,
          cost: createTaskCostCounter(appliedTier)
        };
        active.cost.consume(line);
      }
      continue;
    }
    if (active && record?.finalAnswer) {
      if (!pendingFinal || pendingFinal.finalAnswer) pendingFinal = record;
      continue;
    }
    if (
      active &&
      record &&
      (record.kind === "task_complete" || record.kind === "turn_aborted") &&
      (!record.turnId || !active.turnId || record.turnId === active.turnId)
    ) {
      pendingFinal = record;
      continue;
    }
    if (
      active && (!pendingFinal || pendingFinal.finalAnswer) &&
      (
        /"type"\s*:\s*"turn_context"/.test(line) || USAGE_RECORD_PATTERN.test(line)
      )
    ) {
      active.cost.consume(line);
    }
  }

  if (active && pendingFinal) {
    if (pendingFinal.finalAnswer && !file.archived && needsExplicitEnd(active)) {
      // A later real terminal changes the file fingerprint and triggers a scan.
      pendingFinal = null;
    } else if (pendingFinal.finalAnswer && !file.archived && pendingFinal.eventAtMs > now - 12000) {
      history.settling = true;
    } else finishActive(pendingFinal);
  }
  if (active && file.archived) {
    finishActive({
      eventAt: lastObservedAt,
      durationSeconds: null
    }, context.goalStatus ? "managed-stopped" : "abnormal-interrupted", true);
  }
}

function selectHistoryFiles(files, {
  maxFiles = MAX_HISTORY_FILES,
  maxFileBytes = MAX_HISTORY_FILE_BYTES,
  maxTotalBytes = MAX_HISTORY_TOTAL_BYTES
} = {}) {
  const sorted = files.sort((left, right) => (
    rolloutFileIdentity(left).localeCompare(rolloutFileIdentity(right))
  ));
  let truncated = sorted.length > maxFiles;
  const candidates = sorted.slice(-maxFiles);
  const selected = [];
  let totalBytes = 0;
  for (let index = candidates.length - 1; index >= 0; index -= 1) {
    const file = candidates[index];
    if (
      file.size > maxFileBytes ||
      totalBytes + file.size > maxTotalBytes ||
      (selected.length > 0 && totalBytes + file.size > 128 * 1024 * 1024)
    ) {
      truncated = true;
      continue;
    }
    selected.push(file);
    totalBytes += file.size;
  }
  selected.reverse();
  return { files: selected, truncated, candidates };
}

function normalizeTerminalTask(value) {
  const startedAt = normalizeTimestampSeconds(value?.startedAt);
  if (!startedAt) return null;
  const endedAt = normalizeTimestampSeconds(value?.endedAt) ||
    Math.max(startedAt, Math.floor(Number(value?.completedAt) / 1_000) || startedAt);
  return {
    ...normalizeTaskContext(value),
    id: normalizeTurnId(value?.id),
    projectName: normalizeProjectName(value?.projectName),
    startedAt,
    endedAt,
    completedAt: Math.floor(value?.completedAt / 1_000) === endedAt
      ? value.completedAt : endedAt * 1_000,
    elapsedSeconds: Number.isFinite(value?.elapsedSeconds)
      ? Math.max(0, Math.floor(value.elapsedSeconds))
      : Math.max(0, endedAt - startedAt),
    durationKnown: value?.durationKnown !== false,
    explicitTerminal: value?.explicitTerminal !== false,
    outcome: normalizeTaskOutcome(value?.outcome),
    telemetry: normalizeTaskTelemetry(value?.telemetry),
    estimatedCostUsd: Number.isFinite(value?.estimatedCostUsd)
      ? Math.max(0, value.estimatedCostUsd)
      : null,
    hasUnpricedModels: Boolean(value?.hasUnpricedModels),
    models: normalizeCostModels(value?.models),
    partial: Boolean(value?.partial),
    pricingDate: typeof value?.pricingDate === "string" ? value.pricingDate : PRICING_DATE
  };
}

function normalizeTaskHistory(value, now = Date.now()) {
  if (!value?.available) {
    return {
      ...createTaskHistory(null, false),
      available: false,
      observedAt: null
    };
  }
  const count = key => Number.isFinite(value[key])
    ? Math.max(0, Math.floor(value[key]))
    : 0;
  const money = key => Number.isFinite(value[key]) ? Math.max(0, value[key]) : 0;
  const sample = value.costRateSample;
  const validSample = Number.isSafeInteger(sample?.seconds) && sample.seconds > 0 && Number.isFinite(sample.usd) && sample.usd >= 0;
  return {
    available: true,
    totalTaskCount: count("totalTaskCount"),
    timedTaskCount: count("timedTaskCount"),
    totalElapsedSeconds: count("totalElapsedSeconds"),
    totalEstimatedCostUsd: money("totalEstimatedCostUsd"),
    costRateSample: validSample ? { seconds: sample.seconds, usd: sample.usd } : { seconds: 0, usd: 0 },
    completedTaskCount: count("completedTaskCount"),
    manualInterruptedTaskCount: count("manualInterruptedTaskCount"),
    abnormalInterruptedTaskCount: count("abnormalInterruptedTaskCount"),
    managedStoppedTaskCount: count("managedStoppedTaskCount"),
    longestElapsedSeconds: count("longestElapsedSeconds"),
    highestEstimatedCostUsd: money("highestEstimatedCostUsd"),
    observedAt: Number.isFinite(value.observedAt) ? value.observedAt : now,
    truncated: Boolean(value.truncated),
    deferred: Boolean(value.deferred)
  };
}

const TASK_HISTORY_SUM_FIELDS = [
  "totalTaskCount",
  "timedTaskCount",
  "totalElapsedSeconds",
  "totalEstimatedCostUsd",
  "completedTaskCount",
  "manualInterruptedTaskCount",
  "abnormalInterruptedTaskCount",
      "managedStoppedTaskCount"
];

const TASK_HISTORY_MAX_FIELDS = [
  "longestElapsedSeconds",
  "highestEstimatedCostUsd"
];

function mergeTaskHistories(histories, mode = "sum", now = Date.now()) {
  const normalized = (Array.isArray(histories) ? histories : [])
    .map(history => normalizeTaskHistory({ available: true, ...history }, now));
  const result = createTaskHistory(
    Math.max(0, ...normalized.map(history => Number(history.observedAt) || 0)),
    normalized.some(history => history.truncated)
  );
  for (const history of normalized) {
    // Keep the numerator and denominator from the same observations during archive recovery.
    const sample = history.costRateSample;
    if (mode === "sum") {
      result.costRateSample.seconds += sample.seconds;
      result.costRateSample.usd += sample.usd;
    } else if (sample.seconds > result.costRateSample.seconds ||
               (sample.seconds === result.costRateSample.seconds && sample.usd > result.costRateSample.usd)) {
      result.costRateSample = { ...sample };
    }
    for (const key of TASK_HISTORY_SUM_FIELDS) {
      result[key] = mode === "max"
        ? Math.max(result[key], history[key])
        : Math.min(Number.MAX_SAFE_INTEGER, result[key] + history[key]);
    }
    for (const key of TASK_HISTORY_MAX_FIELDS) {
      result[key] = Math.max(result[key], history[key]);
    }
  }
  return finalizeHistory(result);
}

function taskHistoryCovers(candidate, floor, now = Date.now()) {
  const normalizedCandidate = normalizeTaskHistory({ available: true, ...candidate }, now);
  const normalizedFloor = normalizeTaskHistory({ available: true, ...floor }, now);
  return [...TASK_HISTORY_SUM_FIELDS, ...TASK_HISTORY_MAX_FIELDS]
    .every(key => normalizedCandidate[key] >= normalizedFloor[key]);
}

function normalizeTaskHistoryEntry(value, now = Date.now()) {
  if (
    !value ||
    typeof value !== "object" ||
    typeof value.id !== "string" ||
    !/^[a-f0-9]{64}$/.test(value.id) ||
    typeof value.fingerprint !== "string" ||
    !/^[a-f0-9]{64}$/.test(value.fingerprint)
  ) return null;
  return {
    id: value.id,
    fingerprint: value.fingerprint,
    size: Math.max(0, Math.floor(Number(value.size) || 0)),
    history: normalizeTaskHistory({ available: true, ...value.history }, now),
    observedAt: Number.isFinite(value.observedAt) ? value.observedAt : now
  };
}

function normalizeTaskHistorySnapshot(value, legacyFallback = null, now = Date.now()) {
  const rolloutIndex = Array.isArray(value?.rolloutIndex)
    ? value.rolloutIndex
      .slice(-MAX_PERSISTED_HISTORY_ROLLOUTS)
      .map(entry => normalizeTaskHistoryEntry(entry, now))
      .filter(Boolean)
    : [];
  const legacyFloor = mergeTaskHistories([
    value?.legacyFloor,
    legacyFallback,
    value ? {
      ...value,
      rolloutIndex: undefined,
      legacyFloor: undefined
    } : null
  ].filter(Boolean), "max", now);
  const indexed = mergeTaskHistories(
    rolloutIndex.map(entry => entry.history),
    "sum",
    now
  );
  const history = mergeTaskHistories([indexed, legacyFloor], "max", now);
  const legacyFloorApplied = !taskHistoryCovers(indexed, legacyFloor, now);
  return {
    ...history,
    schemaVersion: value?.schemaVersion === TASK_HISTORY_SCHEMA_VERSION
      ? TASK_HISTORY_SCHEMA_VERSION
      : (rolloutIndex.length ? TASK_HISTORY_SCHEMA_VERSION : 1),
    indexComplete: value?.indexComplete === true,
    legacyFloorApplied,
    legacyFloor,
    rolloutIndex
  };
}

async function* scanTaskHistoryEntry(file, now, goalContexts, batchBytes) {
  const history = createTaskHistory(now, false);
  yield* scanTaskHistoryFile(file, history, now, goalContexts, batchBytes);
  if (history.settling) return null;
  if (history.truncated) history.costRateSample = { seconds: 0, usd: 0 };
  return {
    id: persistedHistoryRolloutId(file),
    fingerprint: historyRolloutFingerprint(file),
    size: Math.max(0, Math.floor(Number(file.size) || 0)),
    history: finalizeHistory(history),
    observedAt: now
  };
}

function mergeTaskHistoryEntry(existing, candidate, now) {
  if (!existing) return candidate;
  const latest = existing.observedAt > candidate.observedAt ? existing : candidate;
  const prior = latest === existing ? candidate : existing;
  const history = mergeTaskHistories([prior.history, latest.history], "max", now);
  // Reclassification is not an extra turn. Choose one observed distribution
  // per rollout; permanent account-wide records remain monotonic separately.
  const outcomes = latest.history.totalTaskCount >= prior.history.totalTaskCount ? latest.history : prior.history;
  for (const key of ["totalTaskCount", "completedTaskCount", "manualInterruptedTaskCount",
    "abnormalInterruptedTaskCount", "managedStoppedTaskCount"]) history[key] = outcomes[key];
  history.truncated = latest.history.truncated || !taskHistoryCovers(latest.history, history, now);
  return {
    ...latest,
    size: Math.max(existing.size, candidate.size),
    history
  };
}

function reconcileTaskHistorySnapshots(values, legacyRecords = null, now = Date.now()) {
  const snapshots = (Array.isArray(values) ? values : [])
    .filter(value => value && typeof value === "object")
    .map(value => normalizeTaskHistorySnapshot(value, null, now))
    .sort((left, right) => (right.observedAt || 0) - (left.observedAt || 0));
  const entries = new Map();
  for (const snapshot of snapshots) {
    for (const entry of snapshot.rolloutIndex) {
      entries.set(entry.id, mergeTaskHistoryEntry(entries.get(entry.id), entry, now));
    }
  }
  const rolloutIndex = [...entries.values()]
    .sort((left, right) => left.id.localeCompare(right.id))
    .slice(-MAX_PERSISTED_HISTORY_ROLLOUTS);
  const indexed = mergeTaskHistories(rolloutIndex.map(entry => entry.history), "sum", now);
  const legacyFloor = mergeTaskHistories([
    legacyRecords,
    ...snapshots.map(snapshot => ({
      ...snapshot,
      rolloutIndex: undefined,
      legacyFloor: undefined
    }))
  ].filter(Boolean), "max", now);
  const history = mergeTaskHistories([indexed, legacyFloor], "max", now);
  const newestIndexed = snapshots.find(snapshot => snapshot.rolloutIndex.length > 0);
  const indexComplete = rolloutIndex.length > 0 && newestIndexed?.indexComplete === true;
  const legacyFloorApplied = !taskHistoryCovers(indexed, legacyFloor, now);
  return {
    ...history,
    schemaVersion: rolloutIndex.length ? TASK_HISTORY_SCHEMA_VERSION : 1,
    indexComplete,
    legacyFloorApplied,
    legacyFloor,
    rolloutIndex,
    truncated: !indexComplete || legacyFloorApplied,
    observedAt: snapshots[0]?.observedAt || now
  };
}

class CodexActiveTaskReader {
  constructor({
    sessionsRoot,
    archivedSessionsRoot,
    sessionRoots,
    historyCacheMs = HISTORY_CACHE_MS,
    maxHistoryFiles = MAX_HISTORY_FILES,
    maxHistoryFileBytes = MAX_HISTORY_FILE_BYTES,
    maxHistoryTotalBytes = MAX_HISTORY_TOTAL_BYTES,
    goalContextReader = readGoalContexts
  } = {}) {
    this.configuredRoots = configuredSessionRoots({ sessionsRoot, archivedSessionsRoot, sessionRoots });
    this.sessionRoots = this.configuredRoots || discoverCodexSources().sessionRoots;
    this.historyCacheMs = historyCacheMs;
    this.maxHistoryFiles = Math.max(1, Math.floor(Number(maxHistoryFiles) || 1));
    this.maxHistoryFileBytes = Math.max(1, Math.floor(Number(maxHistoryFileBytes) || 1));
    this.maxHistoryTotalBytes = Math.max(1, Math.floor(Number(maxHistoryTotalBytes) || 1));
    this.cachedHistory = null;
    this.historyBackoff = new ScanBackoff();
    this.cachedHistoryAt = 0;
    this.cachedLifecycleFingerprint = null;
    this.goalContextReader = goalContextReader;
    this.observedRolloutTurns = new Map();
    this.taskWindowCache = new Map();
    this.taskWindowCacheBytes = 0;
    this.windowComputations = new WeakMap();
  }

  summarizeCachedWindow(window, now, metadata) {
    const contextKey = JSON.stringify(metadata);
    let cached = this.windowComputations.get(window.lines);
    if (!cached || cached.contextKey !== contextKey || now >= cached.recheckAt) {
      const lifecycle = findLastLifecycle(window.lines);
      const settleAt = lifecycle?.record.finalAnswer ? lifecycle.record.eventAtMs + 12000 : 0;
      const summary = summarizeTaskWindow(window.lines, now, { ...metadata, provisional: now < settleAt });
      const priorTerminals = [];
      let segmentStart = 0, provisional = null, currentStart = null;
      const terminalIndices = [];
      window.lines.forEach((line, index) => {
        const record = parseRelevantRecord(line);
        if (record?.kind === "task_started") {
          if (provisional) terminalIndices.push(provisional);
          segmentStart = index; provisional = null; currentStart = record;
        }
        if (continuesTurn(record, currentStart, provisional)) provisional = null;
        if (record?.finalAnswer) provisional = { index, segmentStart, finalAnswer: true };
        else if (record && ["task_complete", "turn_aborted"].includes(record.kind)) {
          terminalIndices.push({ index, segmentStart }); provisional = null;
        }
      });
      for (const entry of terminalIndices.slice(-MAX_CANDIDATE_FILES)) {
        const prior = summarizeTaskWindow(window.lines.slice(entry.segmentStart, entry.index + 1), now, {
          ...metadata, ...appliedSettingsBefore(window.lines, entry.segmentStart, metadata.threadId, metadata)
        }).terminalTask;
        if (prior) {
          const trigger = parseRelevantRecord(window.lines[entry.segmentStart]);
          if (trigger?.resumesInterrupted && priorTerminals.at(-1)?.outcome === "manual-interrupted") prior.continuationOf = priorTerminals.at(-1).id;
          priorTerminals.push(prior);
        }
      }
      cached = { contextKey, summary, priorTerminals, recheckAt: now < settleAt ? settleAt : Infinity };
      this.windowComputations.set(window.lines, cached);
    }
    const active = cached.summary.task;
    const elapsedMs = active ? Math.max(0, now - active.startedAt * 1000) : 0;
    return {
      summary: cached.summary.task ? { ...cached.summary, task: {
        ...active, elapsedSeconds: Math.floor(elapsedMs / 1000)
      } } : cached.summary,
      priorTerminals: cached.priorTerminals
    };
  }

  async readCachedTaskWindow(file, byteBudget, observedTurnId) {
    const key = file.path;
    const cached = this.taskWindowCache.get(key);
    if (cached && cached.size === file.size && cached.mtimeMs === file.mtimeMs && !cached.window.before) {
      return { ...cached.window, bytesRead: 0 };
    }
    const window = await readLogWindow(file, byteBudget, observedTurnId, cached, taskWindowHooks);
    const bytes = trimTaskWindow(window);
    if (cached) { this.taskWindowCacheBytes -= cached.bytes; this.taskWindowCache.delete(key); }
    if (bytes < 1024 * 1024) {
      this.taskWindowCache.set(key, { size: file.size, mtimeMs: file.mtimeMs, bytes, window });
      this.taskWindowCacheBytes += bytes;
      while (this.taskWindowCacheBytes > 8 * 1024 * 1024) {
        const oldest = this.taskWindowCache.keys().next().value;
        this.taskWindowCacheBytes -= this.taskWindowCache.get(oldest).bytes;
        this.taskWindowCache.delete(oldest);
      }
    }
    return window;
  }

  async readHistory(now, lifecycleFingerprint, previousSnapshot = null) {
    if (
      this.cachedHistory &&
      now - this.cachedHistoryAt >= 0 &&
      now - this.cachedHistoryAt < Math.min(this.historyCacheMs, this.largeHistoryScan ? 1000 : 60000)
    ) {
      return { ...this.cachedHistory, deferred: this.cachedLifecycleFingerprint !== lifecycleFingerprint };
    }
    const inventory = await listRolloutFiles(this.sessionRoots, now);
    const previous = normalizeTaskHistorySnapshot(previousSnapshot, null, now);
    const entries = new Map(previous.rolloutIndex.map(entry => [entry.id, entry]));
    const visibleInventory = inventory.slice(-this.maxHistoryFiles);
    const changed = visibleInventory.filter(file => {
      if (this.historyBackoff.blocked(file, now)) return false;
      const existing = entries.get(persistedHistoryRolloutId(file));
      return !existing || existing.fingerprint !== historyRolloutFingerprint(file);
    });
    const bounded = selectHistoryFiles(changed.filter(file => !file.compressed), {
      maxFiles: this.maxHistoryFiles,
      maxFileBytes: this.maxHistoryFileBytes,
      maxTotalBytes: this.maxHistoryTotalBytes
    });
    const commit = (file, candidate) => {
      if (!candidate) return this.historyBackoff.defer(file, now, 12000);
      entries.set(candidate.id, mergeTaskHistoryEntry(entries.get(candidate.id), candidate, now));
    };
    const lastScan = file => entries.get(persistedHistoryRolloutId(file))?.observedAt || 0;
    const large = changed.filter(file => (file.compressed || file.size > this.maxHistoryTotalBytes) && file.size <= this.maxHistoryFileBytes)
      .sort((a, b) => lastScan(a) - lastScan(b))[0];
    if (!this.largeHistoryScan && large && (!bounded.files.length || this.preferLargeHistory)) {
      this.largeHistoryFile = large;
      this.largeHistoryScan = scanTaskHistoryEntry(large, now, this.goalContexts, this.maxHistoryTotalBytes);
    }
    this.preferLargeHistory = !this.largeHistoryScan;
    if (this.largeHistoryScan) {
      bounded.files = [];
      try {
        const batch = await this.largeHistoryScan.next();
        if (batch.done) {
          commit(this.largeHistoryFile, batch.value);
          this.largeHistoryScan = null;
        }
      } catch {
        this.historyBackoff.defer(this.largeHistoryFile, now);
        this.largeHistoryScan = null;
      }
    }
    for (const file of bounded.files) {
      try {
        const { value: candidate } = await scanTaskHistoryEntry(file, now, this.goalContexts, this.maxHistoryTotalBytes).next();
        commit(file, candidate);
      } catch {
        this.historyBackoff.defer(file, now);
      }
    }
    const rolloutIndex = [...entries.values()]
      .sort((left, right) => left.id.localeCompare(right.id))
      .slice(-MAX_PERSISTED_HISTORY_ROLLOUTS);
    const indexed = mergeTaskHistories(rolloutIndex.map(entry => entry.history), "sum", now);
    const legacyFloor = mergeTaskHistories([
      previous.legacyFloor,
      {
        ...previous,
        rolloutIndex: undefined,
        legacyFloor: undefined
      }
    ], "max", now);
    const history = mergeTaskHistories([indexed, legacyFloor], "max", now);

    const indexComplete = (
      inventory.length <= this.maxHistoryFiles &&
      visibleInventory.every(file => {
        const entry = entries.get(persistedHistoryRolloutId(file));
        return entry?.fingerprint === historyRolloutFingerprint(file) && !entry.history.truncated;
      })
    );
    this.cachedHistory = {
      ...history,
      workPending: Boolean(this.largeHistoryScan) || changed.length > Math.max(1, bounded.files.length),
      schemaVersion: TASK_HISTORY_SCHEMA_VERSION,
      indexComplete,
      legacyFloorApplied: !taskHistoryCovers(indexed, legacyFloor, now),
      legacyFloor,
      rolloutIndex,
      truncated: !indexComplete || !taskHistoryCovers(indexed, legacyFloor, now),
      observedAt: now
    };
    this.cachedHistoryAt = now;
    this.cachedLifecycleFingerprint = lifecycleFingerprint;
    return this.cachedHistory;
  }

  refreshContext() {
    const sources = this.configuredRoots ? null : discoverCodexSources();
    if (sources) this.sessionRoots = sources.sessionRoots;
    const goalContexts = new Map();
    for (const root of sources?.sqliteHomes || [path.dirname(this.sessionRoots[0])]) {
      for (const [id, context] of this.goalContextReader(root)) {
        if (!goalContexts.has(id) || (context.goalUpdatedAtMs || 0) >= (goalContexts.get(id).goalUpdatedAtMs || 0)) goalContexts.set(id, context);
      }
    }
    this.goalContexts = goalContexts;
    return goalContexts;
  }

  async read(now = Date.now(), previousHistorySnapshot = null, { liveOnly = false } = {}) {
    const goalContexts = this.refreshContext();
    const inventory = await listRolloutFiles(
      this.sessionRoots,
      now,
      ACTIVE_LOOKBACK_MS
    );
    const recentFiles = inventory
      .sort((left, right) => {
        const priority = file => this.observedRolloutTurns.has(rolloutFileIdentity(file)) ? 0 : file.archived ? 2 : 1;
        return priority(left) - priority(right) || right.mtimeMs - left.mtimeMs;
      })
      .slice(0, MAX_CANDIDATE_FILES);
    const tasks = [];
    const terminalTasks = [];
    const ownerEvidence = new Map();
    const lifecycleParts = [];
    let scannedBytes = 0;
    let truncated = inventory.length > MAX_CANDIDATE_FILES;

    for (const file of recentFiles) {
      if (scannedBytes >= MAX_TOTAL_SCAN_BYTES) {
        truncated = true;
        break;
      }
      const remainingBudget = MAX_TOTAL_SCAN_BYTES - scannedBytes;
      const fileIdentity = rolloutFileIdentity(file);
      let window;
      try {
        window = await this.readCachedTaskWindow(file, remainingBudget, this.observedRolloutTurns.get(fileIdentity));
      } catch (error) {
        if (!["ENOENT", "EBUSY", "EPERM", "EACCES"].includes(error?.code)) throw error;
        truncated = true;
        continue;
      }
      scannedBytes += window.bytesRead;
      const goalThreadId = [window.threadId, window.parentThreadId, window.sessionId].find(id => goalContexts.has(id));
      const goal = goalContexts.get(goalThreadId);
      const { summary, priorTerminals } = this.summarizeCachedWindow(window, now, {
        partial: window.partial, projectName: window.projectName, appliedTier: window.appliedTier, appliedEffort: window.appliedEffort,
        threadId: window.threadId, taskKind: window.taskKind, parentThreadId: window.parentThreadId,
        ...(goal ? { ...goal, goalThreadId, goalId: goal.goalId || goalThreadId } : {})
      });
      if (goal && window.threadId === goalThreadId) {
        const latest = summary.task || summary.terminalTask;
        // Settings between turns belong to the waiting goal, not the finished step.
        const lines = summary.terminalTask ? window.lines.slice(summary.terminalIndex + 1) : window.lines;
        const settings = appliedSettingsBefore(lines, lines.length, goalThreadId, {
          appliedTier: latest?.telemetry?.serviceTier ?? window.appliedTier,
          appliedEffort: latest?.telemetry?.reasoningEffort ?? window.appliedEffort
        });
        const reasoningEffort = summary.task?.telemetry?.reasoningEffort ?? settings.appliedEffort;
        const observed = latestTimestampMsFromLines(window.lines) ?? file.mtimeMs;
        if (!ownerEvidence.has(goalThreadId) || observed > ownerEvidence.get(goalThreadId).observed) {
          ownerEvidence.set(goalThreadId, { observed, projectName: window.projectName, serviceTier: settings.appliedTier, reasoningEffort });
        }
      }
      if (window.partial && (!summary.terminalTask?.explicitTerminal || this.observedRolloutTurns.has(fileIdentity))) truncated = true;
      terminalTasks.push(...priorTerminals);
      if (summary.task?.id) this.observedRolloutTurns.set(fileIdentity, summary.task.id);
      else if (!window.partial || summary.terminalTask?.explicitTerminal) this.observedRolloutTurns.delete(fileIdentity);
      lifecycleParts.push(
        `${rolloutFileIdentity(file)}:${file.archived ? "a" : "s"}:${
          summary.lifecycleKey || "none"
        }`
      );
      if (summary.task) {
        const latestEventAtMs = latestTimestampMsFromLines(window.lines, summary.task.startedAt * 1000);
        const goalStopped = summary.task.goalStatus && summary.task.goalStatus !== "active" &&
          Number.isFinite(summary.task.goalUpdatedAtMs) &&
          summary.task.goalUpdatedAtMs >= summary.task.startedAt * 1000 &&
          summary.task.goalUpdatedAtMs >= latestEventAtMs;
        // Goal rows survive subsequent manual turns and are inherited by
        // children. An old paused/blocked goal cannot terminate fresh activity.
        const timeout = summary.task.waitingForInput || summary.task.telemetry?.reasoningEffort === "persistent"
          ? PERSISTENT_INACTIVITY_TIMEOUT_MS : ACTIVE_INACTIVITY_TIMEOUT_MS;
        const expired = now - Math.max(file.mtimeMs, latestEventAtMs) > timeout && summary.task.goalStatus !== "active";
        if (file.archived || goalStopped || expired) {
          this.observedRolloutTurns.delete(fileIdentity);
          const endedAt = Math.max(
            summary.task.startedAt,
            latestTimestampFromLines(window.lines, summary.task.startedAt)
          );
          terminalTasks.push({
            ...summary.task,
            endedAt,
            completedAt: endedAt * 1_000,
            elapsedSeconds: Math.max(0, endedAt - summary.task.startedAt),
            durationKnown: true,
            explicitTerminal: false,
            outcome: summary.task.goalStatus ? "managed-stopped" : "abnormal-interrupted"
          });
        } else if (tasks.length < MAX_ACTIVE_TASKS) {
          tasks.push(summary.task);
        } else {
          truncated = true;
        }
      } else if (summary.terminalTask) {
        terminalTasks.push(summary.terminalTask);
      }
    }

    tasks.sort((left, right) => left.startedAt - right.startedAt);
    const visibleFiles = new Set(recentFiles.map(rolloutFileIdentity));
    for (const key of this.observedRolloutTurns.keys()) if (!visibleFiles.has(key)) this.observedRolloutTurns.delete(key);
    const uniqueTerminals = new Map();
    for (const task of terminalTasks) uniqueTerminals.set(task.id || `${task.projectName}:${task.startedAt}`, task);
    const sortedTerminals = [...uniqueTerminals.values()].sort((left, right) => right.completedAt - left.completedAt);
    const goals = [...goalContexts].map(([threadId, goal]) => ({
      ...normalizeTaskContext({ ...goal, goalId: goal.goalId || threadId, goalThreadId: threadId, threadId }),
      ...ownerEvidence.get(threadId)
    }));
    const lifecycleFingerprint = lifecycleParts.sort().join("|");
    let history;
    try {
      history = liveOnly ? null : await this.readHistory(now, lifecycleFingerprint, previousHistorySnapshot);
    } catch {
      history = this.cachedHistory || normalizeTaskHistory(null, now);
    }
    return {
      available: true,
      tasks,
      goals,
      terminalTasks: sortedTerminals.slice(0, MAX_CANDIDATE_FILES),
      history,
      count: tasks.length,
      truncated,
      observedAt: now,
      pricingDate: PRICING_DATE
    };
  }
}

function normalizeActiveTask(value, now) {
  const startedAt = normalizeTimestampSeconds(value?.startedAt);
  if (!startedAt) return null;
  return {
    ...normalizeTaskContext(value),
    id: normalizeTurnId(value?.id),
    waitingForInput: value?.waitingForInput === true,
    projectName: normalizeProjectName(value?.projectName),
    startedAt,
    elapsedSeconds: Math.max(0, Math.floor(now / 1_000) - startedAt),
    telemetry: normalizeTaskTelemetry(value?.telemetry),
    estimatedCostUsd: Number.isFinite(value?.estimatedCostUsd)
      ? Math.max(0, value.estimatedCostUsd)
      : null,
    hasUnpricedModels: Boolean(value?.hasUnpricedModels),
    models: normalizeCostModels(value?.models),
    partial: Boolean(value?.partial),
    pricingDate: typeof value?.pricingDate === "string" ? value.pricingDate : PRICING_DATE
  };
}

function normalizeActiveTaskResult(raw, now = Date.now()) {
  if (!raw?.available || !Array.isArray(raw.tasks)) {
    return {
      available: false,
      tasks: [],
      terminalTasks: [],
      latestTask: null,
      history: normalizeTaskHistory(null, now),
      historySnapshot: null,
      count: 0,
      truncated: false,
      observedAt: null,
      pricingDate: PRICING_DATE
    };
  }
  const tasks = raw.tasks
    .map(task => normalizeActiveTask(task, now))
    .filter(Boolean)
    .slice(0, MAX_ACTIVE_TASKS)
    .sort((left, right) => left.startedAt - right.startedAt);
  const terminalTasks = (Array.isArray(raw.terminalTasks) ? raw.terminalTasks : [])
    .map(normalizeTerminalTask)
    .filter(Boolean)
    .slice(0, MAX_CANDIDATE_FILES);
  const goals = (Array.isArray(raw.goals) ? raw.goals : []).slice(0, 256).map(goal => ({
    ...normalizeTaskContext(goal), projectName: normalizeProjectName(goal.projectName), serviceTier: normalizeServiceTier(goal.serviceTier),
    reasoningEffort: normalizeReasoningEffort(goal.reasoningEffort)
  })).filter(goal => goal.goalId && goal.goalStatus);
  const goalById = new Map(goals.map(goal => [goal.goalId, goal]));
  for (const task of tasks) {
    const goal = goalById.get(task.goalId);
    if (goal && task.threadId === goal.goalThreadId && (goal.serviceTier || goal.reasoningEffort)) {
      task.telemetry = normalizeTaskTelemetry({ ...task.telemetry, serviceTier: task.telemetry?.serviceTier ?? goal.serviceTier,
        reasoningEffort: task.telemetry?.reasoningEffort ?? goal.reasoningEffort });
    }
  }
  const orderedCompletions = terminalTasks.filter(task => task.outcome === "completed")
    .sort((left, right) => right.completedAt - left.completedAt);
  const measured = orderedCompletions.find(task => Number.isFinite(task.telemetry?.firstTokenMs));
  const streamed = orderedCompletions.find(task => Number.isFinite(task.telemetry?.streamingDurationMs));
  const runningOwner = tasks.filter(task => task.taskKind !== "subagent").sort((a, b) => b.startedAt - a.startedAt)[0];
  const runningChild = tasks.at(-1);
  const waitingGoal = !runningOwner && (runningChild ? goalById.get(runningChild.goalId) :
    goals.filter(goal => goal.goalStatus === "active").sort((a,b) => b.goalUpdatedAtMs - a.goalUpdatedAtMs)[0]);
  const goalBoard = waitingGoal?.goalStatus === "active" ? {
    ...waitingGoal, id: "goal:" + waitingGoal.goalId, isGoalSummary: true,
    startedAt: Math.floor((waitingGoal.goalCreatedAtMs || waitingGoal.goalUpdatedAtMs) / 1000),
    telemetry: normalizeTaskTelemetry({ serviceTier: waitingGoal.serviceTier, reasoningEffort: waitingGoal.reasoningEffort })
  } : null;
  const historySnapshot = raw.history?.available
    ? normalizeTaskHistorySnapshot(raw.history, null, now)
    : null;
  return {
    available: true,
    tasks,
    goals,
    terminalTasks,
    lastMeasuredFirstToken: measured ? { ms: measured.telemetry.firstTokenMs,
      endedAt: measured.endedAt, projectName: measured.projectName } : null,
    lastStreamingTiming: streamed ? { ms: streamed.telemetry.streamingDurationMs,
      kind: streamed.telemetry.streamingDurationKind, endedAt: streamed.endedAt, projectName: streamed.projectName } : null,
    latestTask: runningOwner || goalBoard || runningChild ||
      terminalTasks.filter(task => task.outcome === "completed")
        .sort((left, right) => right.completedAt - left.completedAt)[0] || null,
    history: historySnapshot
      ? { ...normalizeTaskHistory(historySnapshot, now), deferred: Boolean(raw.history?.deferred) }
      : normalizeTaskHistory(null, now),
    historySnapshot,
    count: tasks.length,
    truncated: Boolean(raw.truncated),
    observedAt: Number.isFinite(raw.observedAt) ? raw.observedAt : now,
    pricingDate: typeof raw.pricingDate === "string" ? raw.pricingDate : PRICING_DATE
  };
}

module.exports = {
  ACTIVE_INACTIVITY_TIMEOUT_MS,
  ACTIVE_LOOKBACK_MS,
  CodexActiveTaskReader,
  normalizeActiveTaskResult,
  normalizeProjectName,
  reconcileTaskHistorySnapshots,
  normalizeTaskHistorySnapshot,
  normalizeTaskHistory,
  summarizeActiveTaskLines,
  summarizeTaskWindow
};
