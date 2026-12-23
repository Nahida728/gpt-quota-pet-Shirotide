const { MODEL_PRICING, PRICING_DATE, getModelPricing, SOURCES } = require("./model-pricing-catalog");
const directory = require("./model-directory.json");

// Model discovery is separate from billing. An unpriced model is searchable
// but cannot supply ledger defaults or open a reseller's pricing page.
const links = new Set(Object.values(SOURCES));
function pricingDirectory() {
  const models = Object.keys(MODEL_PRICING).map(model => ({ model, ...getModelPricing(model) }));
  for (const [vendor, names] of Object.entries(directory)) {
    for (const model of names) {
      if (!Object.hasOwn(MODEL_PRICING, model)) models.push({ model, vendor, pending: true });
    }
  }
  return { date: PRICING_DATE, models };
}

module.exports = { pricingDirectory, isPricingSource: url => links.has(url) };
