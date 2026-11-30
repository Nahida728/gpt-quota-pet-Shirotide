const os = require("node:os");
const path = require("node:path");

const GOAL_STATUSES = new Set(["active", "paused", "blocked", "usage_limited", "budget_limited", "complete"]);
function readGoalContexts(codexRoot = path.join(os.homedir(), ".codex")) {
  let db;
  try {
    const { DatabaseSync } = require("node:sqlite");
    db = new DatabaseSync(path.join(codexRoot, "goals_1.sqlite"), { readOnly: true, timeout: 50 });
    // Deliberately omit objective, conversation text and identity/account data.
    const columns = new Set(db.prepare("PRAGMA table_info(thread_goals)").all().map(row => row.name));
    const identity = ["goal_id", "created_at_ms"].filter(column => columns.has(column)).map(column => ", " + column).join("");
    const rows = db.prepare("SELECT thread_id, status, token_budget, tokens_used, time_used_seconds, updated_at_ms" + identity + " FROM thread_goals ORDER BY updated_at_ms DESC LIMIT 256").all();
    return new Map(rows.filter(row => GOAL_STATUSES.has(row.status)).map(row => [row.thread_id, {
      goalStatus: row.status,
      goalThreadId: row.thread_id,
      goalId: safeId(row.goal_id) || row.thread_id,
      goalCreatedAtMs: Number.isSafeInteger(row.created_at_ms) ? row.created_at_ms : null,
      goalTokenBudget: Number.isFinite(row.token_budget) && row.token_budget > 0 ? row.token_budget : null,
      goalTokensUsed: Math.max(0, Number(row.tokens_used) || 0),
      goalUpdatedAtMs: Number.isSafeInteger(row.updated_at_ms) && row.updated_at_ms > 0 ? row.updated_at_ms : null,
      goalTimeUsedSeconds: Number.isFinite(row.time_used_seconds) ? Math.max(0, row.time_used_seconds) : null
    }]));
  } catch { return new Map(); }
  finally { db?.close(); }
}

function safeId(value) {
  return typeof value === "string" && /^[a-zA-Z0-9._:-]{1,128}$/.test(value) ? value : null;
}

function normalizeTaskContext(value = {}) {
  return {
    taskKind: value.taskKind === "subagent" ? "subagent" : value.goalStatus ? "goal" : "task",
    goalStatus: GOAL_STATUSES.has(value.goalStatus) ? value.goalStatus : null,
    goalTokenBudget: Number.isFinite(value.goalTokenBudget) && value.goalTokenBudget > 0 ? value.goalTokenBudget : null,
    goalTokensUsed: Number.isFinite(value.goalTokensUsed) ? Math.max(0, value.goalTokensUsed) : 0,
    goalTimeUsedSeconds: Number.isFinite(value.goalTimeUsedSeconds) ? Math.max(0, value.goalTimeUsedSeconds) : null,
    goalUpdatedAtMs: Number.isSafeInteger(value.goalUpdatedAtMs) && value.goalUpdatedAtMs > 0 ? value.goalUpdatedAtMs : null,
    threadId: safeId(value.threadId),
    parentThreadId: safeId(value.parentThreadId),
    parentTurnId: safeId(value.parentTurnId),
    rootTurnId: safeId(value.rootTurnId),
    goalThreadId: safeId(value.goalThreadId),
    goalId: safeId(value.goalId),
    goalCreatedAtMs: Number.isSafeInteger(value.goalCreatedAtMs) ? value.goalCreatedAtMs : null,
    continuationOf: safeId(value.continuationOf),
    resumesInterrupted: value.resumesInterrupted === true
  };
}
module.exports = { readGoalContexts, normalizeTaskContext };
