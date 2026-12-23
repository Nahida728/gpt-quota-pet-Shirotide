const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const os = require("node:os");
const fs = require("node:fs");
const { zstdCompressSync } = require("node:zlib");
const { CodexCostUsageReader, normalizeCodexCostUsageResult, reconcileCostSnapshots, calculateUsageCost } = require("../src/codex-cost-usage");
const { CodexActiveTaskReader } = require("../src/codex-active-tasks");
const { summarizeLedgers, normalizeAttribution } = require("../src/usage-ledgers");
const day = "2026-12-14";
const record = (type, payload) => JSON.stringify({ type, timestamp: day + "T00:00:00Z", payload });
const settings = (model_provider_id, auth_mode) => record("event_msg", {
  type: "thread_settings_applied", thread_settings: { model_provider_id, auth_mode }
});
const usage = i => record("token_usage_record", { model: "gpt-6.2-sol",
  usage: { input_tokens: 100, output_tokens: 10, reasoning_output_tokens: 7 },
  thread_token_usage: { input_tokens: 100*i, output_tokens: 10*i } });

test("zstd archive resumes, separates same-model sources and protects shortened records", async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "source-rollout-"));
  t.after(() => fs.rmSync(dir,{ recursive: true, force: true }));
  const file = path.join(dir, "rollout.jsonl");
  const log = [record("session_meta", { model_provider: "custom", account_scoped: true }),
    record("event_msg", { type: "task_started", turn_id: "one", started_at: 1797206400 }),
    usage(1), settings("openai"), usage(2), settings("openai", "chatgpt"), usage(3),
    settings("openai", "api_key"), usage(4), settings("private-internal.example"), usage(5),
    record("event_msg", { type: "task_complete", turn_id: "one", duration_ms: 4000 }), ""].join("\n");
  fs.writeFileSync(file, log);
  fs.writeFileSync(file + ".zst", zstdCompressSync(log));
  const options = { sessionRoots: [dir], cacheMs: 0 };
  const initial = await new CodexCostUsageReader(options).read();
  assert.equal(initial.rolloutIndex.length, 1);
  fs.unlinkSync(file);
  const sliced = { ...options, maxTotalBytes: 311 };
  let reader = new CodexCostUsageReader(sliced), result = initial;
  for (let i = 0; i < 20; i++) {
    result = await reader.read(Date.now(), JSON.parse(JSON.stringify(result)));
    assert.doesNotMatch(JSON.stringify(result), /private-internal/);
    if (!i) {
      assert.ok(result.rescanPending.length);
      await reader.input.close();
      reader = new CodexCostUsageReader(sliced);
    }
    if (result.indexComplete) break;
  }
  assert.equal(result.indexComplete, true);
  assert.equal(result.rolloutIndex[0].id, initial.rolloutIndex[0].id);
  assert.equal(result.rolloutIndex[0].compressed, true);
  const recovered = reconcileCostSnapshots([result,initial]);
  const user = { lifetimeTokens: 100, dailyUsageBuckets: [{ startDate: day, tokens: 100 }] };
  const cost = normalizeCodexCostUsageResult({ scanned:true, ...recovered }, {}, Date.now(), user);
  assert.deepEqual(Object.fromEntries(cost.models.map(m => [m.usageSource, m.inputTokens])),
    { custom:100, openai:50, subscription:50, api:100, unknown:100 });
  const ledger = summarizeLedgers(user, cost);
  assert.equal(ledger.combined.tokens, 210);
  assert.equal(ledger.composition[0].sources.at(-1).usageSource, "gateway");
  assert.equal(ledger.providers[0].route, "custom");
  const tasks = new CodexActiveTaskReader(options);
  const history = await tasks.readHistory(Date.now(), "");
  assert.equal(history.totalTaskCount, 1);
  fs.writeFileSync(file + ".zst", zstdCompressSync(usage(1) + "\n"));
  const next = await new CodexCostUsageReader(options).read(Date.now()+100, result);
  assert.equal(next.rolloutIndex[0].sourceDeferred, true);
  assert.equal(next.models.length, 5);
});

test("only custom traffic splits by profile; provider rows, cards and totals share one read-only projection", () => {
  const model = "gpt-6.2-sol";
  const rules = normalizeAttribution({ version: 1, custom: {
    [model]: { first: "openrouter", tokens: 750000000, rest: "tokenrouter", extra: "discard" },
    "gpt-5.6-sol": "unconfirmed", other: "private", bad: "tokenrouter"
  } }, { [model]: true, "gpt-5.6-sol": true, other: true });
  assert.doesNotMatch(JSON.stringify(rules), /private|discard|bad/);
  const row = { model, usageSource: "custom", inputTokens: 2400000001, cachedInputTokens: 2200000007,
    cacheWriteInputTokens: 673, cacheWriteLongInputTokens: 111, outputTokens: 9000003,
    reasoningOutputTokens: 4000001, requestCount: 200, longContextRequests: 16,
    priced: true, pricing: { vendor: "OpenAI" }, estimatedCostUsd: 700.123457 };
  const cost = { available: true, models: [row,
    { ...row, usageSource: "subscription" }, { ...row, model: "gpt-5.6-sol" }] };
  const usage = { lifetimeTokens: 1000 };
  const before = JSON.stringify(cost);
  const summary = summarizeLedgers(usage, cost, rules);
  assert.deepEqual(summary.observed.map(r => [r.provider, r.totalTokens]), [["OpenRouter",750000000],["TokenRouter",1659000004]]);
  const parts = summary.models.filter(r => r.allocated);
  for (const key of Object.keys(row).filter(k => typeof row[k] === "number")) {
    assert.ok(Math.abs(parts[0][key] + parts[1][key] - row[key]) < 1e-8, key);
  }
  assert.equal(summary.combined.tokens, 1000 + 2409000004);
  assert.equal(summary.combined.localInputTokens, row.inputTokens * 3);
  assert.equal(summary.combined.thirdParty.costUsd, row.estimatedCostUsd);
  assert.ok(summary.providers.every(p => p.models.every(m => m.readOnly && summary.models.includes(m))));
  assert.equal(summary.official.basisModels, 1);
  assert.equal(summarizeLedgers(usage, { ...cost, models: cost.models.slice(1) }, rules).combined.thirdParty.tokens, 0);
  assert.equal(JSON.stringify(cost), before);
});

test("current vendor price aliases use exact rates and do not borrow unknown variants", () => {
  const data = { inputTokens: 100000, cachedInputTokens: 50000, outputTokens: 10000 };
  for (const [name, cost] of [["claude-fable-5-2",.81],["anthropic/claude-mythos-5.2",.81],
    ["claude-opus-5-6",.41],["claude-sonnet-5-6",.205],["gemini-4-carbon",.41],
    ["gemini-4-neon",.3075],["gemini-4-hydrogen",.15375],["glm-5.4",.127]]) {
    assert.ok(Math.abs(calculateUsageCost(name,data).cost-cost)<1e-7,name);
  }
  assert.equal(calculateUsageCost("claude-fable-5-2-special",data),null);
});
