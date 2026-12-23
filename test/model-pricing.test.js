const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { calculateUsageCost, summarizeRolloutLines, normalizeCodexCostUsageResult, CodexCostUsageReader } = require("../src/codex-cost-usage");
const { ADDITIONAL_MODEL_PRICING, effectivePricing } = require("../src/model-pricing-catalog");

function record(model, usage, cumulative = usage) {
  return [JSON.stringify({ type: "turn_context", payload: { model } }),
    JSON.stringify({ type: "token_usage_record", timestamp: "2026-10-28T01:00:00Z", payload: { usage, thread_token_usage: cumulative } })];
}

test("official model rates are independent of route, invoice and cross-request totals", () => {
  const { summarizeLedgers } = require("../src/usage-ledgers");
  const { pricingDirectory, isPricingSource } = require("../src/pricing-directory");
  const { getModelPricing } = require("../src/codex-cost-usage");
  const usage = { inputTokens: 100000, cachedInputTokens: 50000, outputTokens: 10000 };
  const rows = pricingDirectory().models;
  assert.equal(new Set(rows.map(r => r.model)).size, rows.length);
  for (const row of rows) {
    if (row.pending) assert.equal(getModelPricing(row.model), null, row.model);
    else assert.ok(isPricingSource(row.source) && !row.source.includes("openrouter"), row.model);
  }
  assert.equal(isPricingSource("https://openrouter.ai/google/gemini-helium"), false);
  for (const [model, cost] of [["google/gemini-4-helium", .15375], ["kimi-k3.2f", .0273],
    ["moonshotai/kimi-k3.2-flash", .0273], ["openai/gpt-6.2-cyber", 4.1]]) {
    assert.equal(calculateUsageCost(model, usage).cost, cost);
    const models = ["4router", "muzeai"].map(usageSource => ({
      usageSource, model, ...usage, priced: true, estimatedCostUsd: cost, requestCount: 1
    }));
    const summary = summarizeLedgers({}, { available: true, models });
    assert.deepEqual(summary.observed.map(row => row.estimatedCostUsd), [cost, cost]);
  }
  const long = { inputTokens: 272001, outputTokens: 100 };
  assert.equal(calculateUsageCost("gpt-6.2-cyber", long).cost, 21.79008);
  assert.equal(calculateUsageCost("gpt-5.6-cyber", long), null);
  assert.equal(calculateUsageCost("qwen3.8-max-prime", usage), null);
  assert.equal(calculateUsageCost("qwen3.7-flash", { inputTokens: 32000, outputTokens: 0 }).isLongContext, false);
  assert.ok(Math.abs(calculateUsageCost("qwen3.7-flash", { inputTokens: 300000, outputTokens: 1000 }).cost - .05016) < 1e-12);
  const model = "gpt-6.2-cyber";
  const manual = { entries: [{ ...long, provider: "P", model, inputPrice: 90, outputPrice: 80, requestCount: 2 }] };
  assert.deepEqual(summarizeLedgers({}, {}, manual).observed, []);
});

test("historical quotes survive a price boundary, duplicate log, incremental scan and relay projection", async t => {
  const { summarizeLedgers } = require("../src/usage-ledgers");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "quota-rate-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, "rollout-time.jsonl");
  const usage = { input_tokens: 300000, cached_input_tokens: 200000, output_tokens: 1000 };
  const call = (timestamp, i) => JSON.stringify({ type: "token_usage_record", timestamp, payload: {
    model: "gpt-5.6-sol", service_tier: "fast", usage, thread_token_usage: { input_tokens: 300000 * i, output_tokens: 1000 * i }
  } });
  const source = JSON.stringify({ type: "session_meta", payload: { model_provider: "custom" } });
  const options = { sessionRoots: [dir], cacheMs: 0 };
  fs.writeFileSync(file, [source, call("2026-08-21T07:59:59+08:00", 1), ""].join("\n"));
  const first = await new CodexCostUsageReader(options).read(1);
  assert.equal(first.estimatedCostUsd, 2.49);
  fs.appendFileSync(file, [call("2026-08-21T00:00:00Z", 1), call("2026-08-21T00:00:01Z", 2),
    call("2026-11-30T00:00:00Z", 3), ""].join("\n"));
  const updated = await new CodexCostUsageReader(options).read(2, first);
  const cold = normalizeCodexCostUsageResult(null, { tokenCostSnapshot: JSON.parse(JSON.stringify(updated)) });
  const ledger = summarizeLedgers({}, cold, { "gpt-5.6-sol": "muzeai" });
  const [row] = ledger.observed;
  assert.equal(row.requestCount, 3);
  assert.equal(row.longContextRequests, 3);
  assert.equal(row.inputTokens, 900000);
  assert.deepEqual(row.rateCosts, { standard: 4.98, summer: 1.98 });
  assert.equal(ledger.providers[0].estimatedCostUsd, 6.96);
  assert.equal(ledger.combined.thirdParty.costUsd, 6.96);
  assert.equal(first.models[0].periodUnits.standard.input, 400000);
});

test("intraday price changes and a missing timestamp keep only evidenced subtotals", () => {
  const quote = (time, model = "deepseek-v4-flash", tier) =>
    calculateUsageCost(model, { inputTokens: 100000 }, tier, Date.parse(time)).cost;
  assert.equal(quote("2026-09-10T03:59:59Z"), .044);
  assert.equal(quote("2026-09-10T04:00:00Z"), .015);
  assert.equal(quote("2026-09-10T06:00:00Z"), .03);
  assert.equal(quote("2026-10-01T06:00:00Z"), .015);
  assert.equal(quote("2027-03-01T07:59:59Z", "gpt-6.2-sol", "UltraFast"), .6);
  assert.equal(quote("2027-03-01T08:00:00Z", "gpt-6.2-sol", "UltraFast"), 1.2);
  const lines = record("deepseek-v4-flash", { input_tokens: 100000, output_tokens: 0 });
  const event = JSON.parse(lines[1]);
  const file = timestamp => ({ lines: [lines[0], JSON.stringify({ ...event, timestamp })] });
  const mixed = summarizeRolloutLines([file(undefined), file("2026-09-10T06:00:00Z"), file("2026-09-10T04:00:00Z")]);
  const cold = normalizeCodexCostUsageResult(null, { tokenCostSnapshot: mixed });
  assert.equal(cold.models[0].inputTokens, 300000);
  assert.equal(cold.models[0].pricingPartial, true);
  assert.equal(cold.estimatedCostUsd, .045);
  assert.equal(cold.hasUnpricedModels, true);
});

test("GPT-6.2 Astra and Sol price Standard cache and per-call long context independently", () => {
  const usage = { inputTokens: 272000, cachedInputTokens: 100000, cacheWriteInputTokens: 10000, outputTokens: 20000 };
  const close = (value, expected) => assert.ok(Math.abs(value - expected) < 1e-12, `${value} != ${expected}`);
  close(calculateUsageCost("gpt-6.2-astra", usage).cost, 2.236);
  close(calculateUsageCost("openai/gpt-6.2-sol-2026-11-17", usage).cost, .559);
  close(calculateUsageCost("gpt-6.2-astra", { ...usage, inputTokens: 272001 }).cost, 4.072016);
  close(calculateUsageCost("gpt-6.2-sol", { ...usage, inputTokens: 272001 }).cost, 1.018004);
  close(calculateUsageCost("gpt-6.2-astra", { ...usage, cacheWriteLongInputTokens: 10000 }).cost, 2.336);
  close(calculateUsageCost("gpt-6.2-sol", { ...usage, cacheWriteLongInputTokens: 10000 }).cost, .584);
  for (const alias of ["gpt-6.2-luna", "gpt-6.2-terra", "gpt-6.2-sol-custom"]) {
    assert.equal(calculateUsageCost(alias, usage), null);
  }
});

test("GPT-6.3 Astra and MiniMax M4 retain their own cache, context and speed pricing", () => {
  const usage = { inputTokens: 272000, cachedInputTokens: 100000, cacheWriteInputTokens: 10000, outputTokens: 20000 };
  const astra = "openai/gpt-6.3-astra-2026-12-14";
  assert.equal(calculateUsageCost(astra, usage).cost, 2.236);
  assert.equal(calculateUsageCost(astra, { ...usage, inputTokens: 272001 }, "Fast").cost, 8.144032);
  assert.equal(calculateUsageCost(astra, { ...usage, cacheWriteLongInputTokens: 10000 }).cost, 2.336);
  const m4 = { inputTokens: 600000, cachedInputTokens: 100000, outputTokens: 10000 };
  assert.equal(calculateUsageCost("MiniMax-M4", m4).cost, .436);
  assert.equal(calculateUsageCost("router/MiniMax-M4-Highspeed-thinking", m4).cost, .872);
  const raw = { input_tokens: 500000, cached_input_tokens: 100000, output_tokens: 10000 };
  const summary = summarizeRolloutLines([{ lines: record("minimax/minimax-m4", raw) }]);
  assert.equal(summary.models[0].inputTokens, 600000);
  assert.equal(summary.estimatedCostUsd, .436);
  for (const model of ["minimax-m4", "minimax-m4-highspeed"]) assert.equal(calculateUsageCost(model, usage), null);
  for (const model of ["gpt-6.3-sol", "gpt-6.3-astra-custom", "minimax-m4.1", "minimax-m4-plus"]) {
    assert.equal(calculateUsageCost(model, m4), null);
  }
});

test("M4 mixed calls with unpublished cache writes stay pending, including weighted units", () => {
  const lines = record("minimax-m4", { input_tokens: 1000, output_tokens: 500 });
  const write = record("minimax-m4", { input_tokens: 5000, cache_creation_input_tokens: 1000, output_tokens: 1000 });
  const result = summarizeRolloutLines([{ lines: [...lines, ...write], appliedTier: "Fast" }]);
  assert.equal(result.hasUnpricedModels, true);
  assert.equal(result.models[0].estimatedCostUsd, null);
  assert.equal(result.models[0].pricingUnits.write, 2000);
  assert.equal(result.models[0].inputTokens, 7000);
});

test("official Claude generations and routed/date aliases keep their own published rates", () => {
  const usage = { inputTokens: 100000, cachedInputTokens: 10000, outputTokens: 1000 };
  const cases = [["claude-sonnet-5-5", .191], ["router/anthropic/claude-sonnet-5.5-20260928-thinking", .191],
    ["gateway-claude-sonnet-5-5", .191],
    ["claude-opus-5-5", .382], ["claude-opus-5-5-fast", .764], ["claude-opus-4-6", .48],
    ["claude-sonnet-4-5-20250929", .288], ["claude-haiku-5-5", .0096], ["claude-fable-5-1", .9525]];
  for (const [model, expected] of cases) assert.ok(Math.abs(calculateUsageCost(model, usage).cost - expected) < 1e-12, model);
  for (const model of ["claude-sonnet-5-50", "claude-sonnet-9", "claude-sonnet-5-5-image", "claude-sonnet-5-5-fast"]) {
    assert.equal(calculateUsageCost(model, usage), null, model);
  }
});

test("Claude cache reads, 5m writes and explicit 1h writes are separate input classes", () => {
  const usage = { input_tokens: 20000, cache_read_input_tokens: 60000, cache_creation_input_tokens: 20000,
    cache_creation: { ephemeral_1h_input_tokens: 10000 }, output_tokens: 1000 };
  const cost = calculateUsageCost("claude-sonnet-5-5", usage);
  assert.equal(cost.cost, .121);
  const summary = summarizeRolloutLines([{ lines: record("claude-sonnet-5-5", usage) }]);
  assert.equal(summary.models[0].inputTokens, 100000);
  assert.equal(summary.models[0].cacheWriteLongInputTokens, 10000);
  assert.equal(summary.estimatedCostUsd, .121);
  assert.equal(calculateUsageCost("gpt-4.1", { inputTokens: 100, cacheWriteInputTokens: 50, cacheWriteLongInputTokens: 50 }), null);
});

test("per-call threshold boundaries differ between Haiku, OpenAI, Gemini and Grok", () => {
  const price = (model, input) => calculateUsageCost(model, { inputTokens: input, outputTokens: 100 });
  assert.equal(price("claude-haiku-5-5", 100000).isLongContext, false);
  assert.equal(price("claude-haiku-5-5", 100001).isLongContext, true);
  assert.equal(price("claude-sonnet-5-5", 900000).isLongContext, false);
  assert.equal(price("gpt-6.1-terra", 272000).isLongContext, false);
  assert.equal(price("gpt-6.1-terra", 272001).isLongContext, true);
  assert.equal(price("gemini-3.1-pro-preview", 200001).isLongContext, true);
  assert.equal(price("grok-4.7", 199999).isLongContext, false);
  assert.equal(price("grok-4.7", 200000).isLongContext, true);
  assert.equal(price("minimax-m3", 512001).isLongContext, true);
});

test("mixed short/long calls preserve numeric pricing weights through an incremental cold restart", async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "quota-pricing-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const file = path.join(root, "rollout-price.jsonl"), model = "claude-haiku-5-5";
  const firstUsage = { input_tokens: 99000, output_tokens: 1000 };
  const nextUsage = { input_tokens: 100001, output_tokens: 1000 };
  fs.writeFileSync(file, record(model, firstUsage).join("\n") + "\n");
  const options = { sessionsRoot: root, cacheMs: 0 };
  const first = await new CodexCostUsageReader(options).read(1000);
  fs.appendFileSync(file, record(model, nextUsage, { input_tokens: 199001, output_tokens: 2000 })[1] + "\n");
  const updated = await new CodexCostUsageReader(options).read(1001, first);
  assert.equal(updated.models[0].inputTokens, 199001);
  assert.equal(updated.models[0].requestCount, 2);
  assert.equal(updated.estimatedCostUsd, .062901);
  const cold = normalizeCodexCostUsageResult(null, { tokenCostSnapshot: updated });
  assert.equal(cold.estimatedCostUsd, .062901);
  assert.equal(cold.models[0].longContextRequests, 1);
  const unchanged = await new CodexCostUsageReader(options).read(1002, updated);
  assert.equal(unchanged.scanProgress.bytesRead, 0);
});

test("new flat Claude prices revalue stored Tokens without a source rescan or generation reset", () => {
  const model = { model: "claude-sonnet-5-5", inputTokens: 1000000, cachedInputTokens: 800000,
    outputTokens: 10000, requestCount: 20, estimatedCostUsd: null, priced: false };
  const result = normalizeCodexCostUsageResult({ scanned: true, schemaVersion: 7, usageAdapterVersion: 2,
    ledgerGeneration: 123, models: [model], dailyUsage: [{date:"2026-10-28",models:[model]}], observedAt: 1000 });
  assert.equal(result.models[0].inputTokens, 1000000);
  assert.equal(result.models[0].priced, true);
  assert.equal(result.estimatedCostUsd, .58);
  assert.equal(result.ledgerGeneration, 123);
  assert.equal(result.persistence.tokenCostSnapshot.usageAdapterVersion, 2);
});

test("new context-tier prices never guess a historical per-call split from aggregate Tokens", () => {
  const model = { model: "claude-haiku-5-5", inputTokens: 400000, outputTokens: 10000,
    requestCount: 10, estimatedCostUsd: null, priced: false };
  const result = normalizeCodexCostUsageResult({ scanned: true, schemaVersion: 7, models: [model], dailyUsage: [], observedAt: 1000 });
  assert.equal(result.models[0].inputTokens, 400000);
  assert.equal(result.persistence.tokenCostSnapshot.models[0].pricingPending, true);
  assert.equal(result.persistence.tokenCostSnapshot.models[0].pricingUnits, null);
  assert.equal(result.models[0].pricingPending, true);
  assert.equal(result.models[0].priced, false);
  assert.equal(result.estimatedCostUsd, null);
});

test("published scheduled Gemini prices change only at their effective UTC dates", () => {
  const rate = ADDITIONAL_MODEL_PRICING["gemini-4-argon"];
  assert.equal(effectivePricing(rate, Date.parse("2026-11-30T23:59:59Z")).input, 2);
  assert.equal(effectivePricing(rate, Date.parse("2026-12-01T00:00:00Z")).input, 4);
});

test("streaming cache TTL counters survive partial reads without retaining unrelated payloads", async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "quota-ttl-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const usage = { input_tokens: 20000, cache_read_input_tokens: 60000, cache_creation_input_tokens: 20000,
    cache_creation: { ephemeral_1h_input_tokens: 10000, ephemeral_5m_input_tokens: 10000, private: "NEVER_RETAIN" }, output_tokens: 1000 };
  fs.writeFileSync(path.join(root, "rollout-ttl.jsonl"), record("claude-sonnet-5-5", usage).join("\n") + "\n");
  let state;
  for (let pass = 0; pass < 40; pass++) {
    state = await new CodexCostUsageReader({ sessionsRoot: root, cacheMs: 0, maxTotalBytes: 37 }).read(1000 + pass, state);
    assert.doesNotMatch(JSON.stringify(state), /NEVER_RETAIN/);
    if (state.indexComplete) break;
  }
  assert.equal(state.indexComplete, true);
  assert.equal(state.models[0].cacheWriteLongInputTokens, 10000);
  assert.equal(state.estimatedCostUsd, .121);
});
