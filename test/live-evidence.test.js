const { test } = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const { PassThrough } = require("node:stream");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { AppServerClient } = require("../src/app-server-client");
const { CodexActiveTaskReader, summarizeTaskWindow, normalizeActiveTaskResult } = require("../src/codex-active-tasks");
const { TaskReconciler } = require("../src/task-reconciler");

test("broken pipe rejects siblings, reconnects, and ignores the obsolete process", async () => {
  const children = [];
  const client = new AppServerClient({ spawnProcess() {
    const child = Object.assign(new EventEmitter(), {
      stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(),
      kill() { this.killed = true; }
    });
    children.push(child);
    child.stdin.on("data", data => {
      const { method, id } = JSON.parse(data);
      if (method === "account/rateLimits/read" && children.length === 2) {
        child.stdout.write(JSON.stringify({ id, error: { message: "stale session" } }) + "\n");
      } else if (method === "initialize" || children.length > 1) {
        child.stdout.write(JSON.stringify({ id, result: { ok: true } }) + "\n");
      }
    });
    return child;
  }});
  client.findExecutable = () => "fake";
  await client.start();
  const old = children[0];
  const pending = Promise.allSettled([client.request("a"), client.request("b")]);
  old.stdin.emit("error", Object.assign(new Error("write EPIPE"), { code: "EPIPE" }));
  assert.deepEqual((await pending).map(r => r.reason.code), ["EPIPE", "EPIPE"]);
  assert.equal(client.pending.size, 0);
  assert.equal(old.killed, true);
  await client.start();
  old.emit("exit");
  old.stderr.emit("error", new Error("closed"));
  await assert.rejects(client.readRateLimits(), /stale session/);
  assert.equal(children[1].killed, true);
  assert.equal((await client.readRateLimits()).ok, true);
  assert.equal(children.length, 3);
  client.dispose();
});

test("persistent turns survive quiet periods and resumable tails; use one matching cumulative counter", async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "live-evidence-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const file = path.join(root, "live.jsonl");
  const start = Math.floor(Date.now() / 1000) - 1800;
  const record = (type, payload) => JSON.stringify({ type, timestamp: new Date(start * 1000).toISOString(), payload });
  const event = (type, extra = {}) => record("event_msg", { type, turn_id: "turn", ...extra });
  const counter = (turn_id, output_tokens, reasoning_output_tokens) => record("token_usage_record", {
    turn_id, model: "gpt-6.3-astra", usage: { input_tokens: 5, output_tokens: 3, reasoning_output_tokens: 1 },
    thread_token_usage: { input_tokens: 10000, output_tokens: 9900 },
    turn_token_usage: { input_tokens: 100, cached_input_tokens: 40, output_tokens, reasoning_output_tokens }
  });
  fs.writeFileSync(file, [event("task_started", { started_at: start }),
    record("turn_context", { effort: "presistent", model: "gpt-6.3-astra" }),
    "x".repeat(5000), "y".repeat(5000), counter("turn", 30, 19),
    record("response_item", { role: "assistant", phase: "final_answer" }),
    record("turn_context", { turn_id: "turn", effort: "persistent", model: "gpt-6.3-astra" }),
    counter("turn", 40, 23),
    counter("turn", 30, 19), counter("other", 9000, 7000), ""].join("\n"));
  fs.utimesSync(file, start, start);
  const reader = new CodexActiveTaskReader({ sessionsRoot: root, goalContextReader: () => new Map() });
  reader.readHistory = async () => null;
  const stat = fs.statSync(file);
  const meta = { path: file, size: stat.size, mtimeMs: Math.floor(stat.mtimeMs) };
  const partial = await reader.readCachedTaskWindow(meta, 7000, null);
  assert.equal(partial.partial, true);
  const restored = await reader.readCachedTaskWindow(meta, 7000, null);
  assert.ok(restored.bytesRead <= 7000);
  const now = (start + 1800) * 1000;
  const task = (await reader.read(now)).tasks[0];
  assert.equal(task.telemetry.reasoningEffort, "persistent");
  assert.equal(task.telemetry.totalTokens, 140);
  assert.equal(task.telemetry.reasoningOutputTokens, 23);
  assert.equal(task.telemetry.averageTokensPerSecond, null);
  assert.equal(task.telemetry.cacheHitRate, 40);
  assert.equal(summarizeTaskWindow(restored.lines, now, { partial: true }).task.telemetry.intervalCount, 0);
  fs.appendFileSync(file, event("task_complete", { started_at: start, completed_at: start + 1801 }) + "\n");
  assert.equal((await reader.read(now + 2000)).tasks.length, 0);
});

test("async questions and intermediate finals do not complete a turn before its real terminal", async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "question-turn-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const file = path.join(root, "live.jsonl");
  const reader = new CodexActiveTaskReader({ sessionsRoot: root, historyCacheMs: 0, goalContextReader: () => new Map() });
  const tracker = new TaskReconciler();
  const start = Math.floor(Date.now() / 1000) - 120;
  const append = (at, type, payload) => fs.appendFileSync(file, JSON.stringify({
    timestamp: new Date((start + at) * 1000).toISOString(), type, payload
  }) + "\n");
  const read = async at => {
    const now = (start + at) * 1000;
    const value = normalizeActiveTaskResult(await reader.read(now), now);
    const handoffs = tracker.reconcile(value, now);
    assert.doesNotMatch(JSON.stringify([...reader.taskWindowCache.values()]), /secret-content/);
    return { ...value, ...handoffs };
  };
  append(0, "event_msg", { type: "task_started", started_at: start, turn_id: "a", root_turn_id: "a" });
  append(1, "turn_context", { turn_id: "a", effort: "persistent" });
  await read(2);
  append(3, "response_item", { type: "function_call", name: "request_user_input_async", arguments: "secret-content" });
  append(4, "response_item", { type: "function_call_output", output: "secret-content" });
  append(5, "response_item", { role: "assistant", phase: "final_answer" });
  const waiting = await read(65);
  assert.equal(waiting.tasks[0].waitingForInput, true);
  assert.equal(waiting.pendingTasks.length, 0);
  assert.equal(waiting.history.totalTaskCount, 0);
  append(70, "event_msg", { type: "item_completed", turn_id: "a", item: { type: "UserMessage", content: "secret-content" } });
  append(72, "response_item", { role: "assistant", phase: "final_answer" });
  const resumed = await read(100);
  assert.equal(resumed.tasks[0].id, "a");
  assert.equal(resumed.tasks[0].waitingForInput, false);
  assert.equal(resumed.tasks[0].elapsedSeconds, 100);
  assert.equal(resumed.pendingTasks.length, 0);
  append(101, "event_msg", { type: "task_complete", turn_id: "a", started_at: start, completed_at: start + 101 });
  const done = await read(102);
  assert.equal(done.tasks.length, 0);
  assert.equal(done.history.totalTaskCount, 1);
  assert.deepEqual(done.pendingTasks.map(row => row.id), ["a"]);
});
