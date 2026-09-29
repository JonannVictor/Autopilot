// Model catalog: which models the router may pick, how good (tier) and how
// expensive each one is. Plain data, no SDK and no secrets: safe anywhere.
//
// Sources (checked 2026-09-28 — review when adding or changing a model):
//  - model ids: the id unions published by the official AI SDK adapters
//    (@ai-sdk/anthropic 4.0.68, @ai-sdk/openai 4.0.80, @ai-sdk/google 4.0.85)
//    and, for Anthropic, the Claude API model table;
//  - prices: public list prices (USD per million tokens) from the providers,
//    as published in the Vercel AI Gateway model catalog.
// A model without a price still works; its cost is recorded as null.

export const PROVIDERS = ['anthropic', 'openai', 'google'] as const;
export type ProviderId = (typeof PROVIDERS)[number];

/** Quality/cost level, cheapest first. */
export const MODEL_TIERS = ['economy', 'standard', 'advanced', 'flagship'] as const;
export type ModelTier = (typeof MODEL_TIERS)[number];

/** USD per million tokens. Cache prices are omitted when the provider has none. */
export type ModelPrice = { input: number; output: number; cacheRead?: number; cacheWrite?: number };

export type ModelSpec = {
  provider: ProviderId;
  /** Exact id sent to the provider API. */
  id: string;
  /** null: priced (for cost records and pins) but never chosen by the router. */
  tier: ModelTier | null;
  price: ModelPrice | null;
  /** Accepts a reasoning-effort setting (sent only when true). */
  effort: boolean;
  /** Anthropic server-side refusal fallback (`fallbacks: "default"`). */
  serverSideFallback?: boolean;
};

export const MODEL_CATALOG: readonly ModelSpec[] = [
  // Anthropic
  { provider: 'anthropic', id: 'claude-haiku-4-5', tier: 'economy', effort: false, price: { input: 1, output: 5, cacheRead: 0.1, cacheWrite: 1.25 } },
  { provider: 'anthropic', id: 'claude-sonnet-5', tier: 'standard', effort: true, price: { input: 2, output: 10, cacheRead: 0.2, cacheWrite: 2.5 } },
  { provider: 'anthropic', id: 'claude-opus-5', tier: 'advanced', effort: true, serverSideFallback: true, price: { input: 5, output: 25, cacheRead: 0.5, cacheWrite: 6.25 } },
  { provider: 'anthropic', id: 'claude-fable-5-1', tier: 'flagship', effort: true, serverSideFallback: true, price: { input: 10, output: 50, cacheRead: 0.25, cacheWrite: 12.5 } },
  { provider: 'anthropic', id: 'claude-opus-5-5', tier: null, effort: true, price: { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5 } },
  { provider: 'anthropic', id: 'claude-opus-4-8', tier: null, effort: true, price: { input: 5, output: 25, cacheRead: 0.5, cacheWrite: 6.25 } },
  { provider: 'anthropic', id: 'claude-opus-4-7', tier: null, effort: true, price: { input: 5, output: 25, cacheRead: 0.5, cacheWrite: 6.25 } },
  { provider: 'anthropic', id: 'claude-sonnet-4-6', tier: null, effort: true, price: { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 } },
  // OpenAI (Responses API; all reasoning models)
  { provider: 'openai', id: 'gpt-6-luna', tier: 'economy', effort: true, price: { input: 0.1, output: 0.5, cacheRead: 0.01 } },
  { provider: 'openai', id: 'gpt-5.4-mini', tier: 'standard', effort: true, price: { input: 0.75, output: 4.5, cacheRead: 0.075 } },
  { provider: 'openai', id: 'gpt-6-sol', tier: 'advanced', effort: true, price: { input: 2, output: 10, cacheRead: 0.2 } },
  { provider: 'openai', id: 'gpt-6-astra', tier: 'flagship', effort: true, price: { input: 10, output: 50, cacheRead: 1 } },
  // Google (Gemini API). No flagship tier yet: the best Gemini is "advanced".
  // Thinking level is left at the model default until validated with a real key.
  { provider: 'google', id: 'gemini-3.5-flash-lite', tier: 'economy', effort: false, price: { input: 0.3, output: 2.5, cacheRead: 0.03 } },
  { provider: 'google', id: 'gemini-3.8-flash', tier: 'standard', effort: false, price: { input: 0.75, output: 3.75, cacheRead: 0.075 } },
  { provider: 'google', id: 'gemini-3.1-pro-preview', tier: 'advanced', effort: false, price: { input: 2, output: 12, cacheRead: 0.2 } },
];

export function tierRank(tier: ModelTier): number {
  return MODEL_TIERS.indexOf(tier);
}

/**
 * Catalog entry for a model id. Served ids may carry a snapshot suffix
 * (e.g. "claude-opus-5-20260724"): matched by prefix.
 */
export function findModel(id: string, catalog: readonly ModelSpec[] = MODEL_CATALOG): ModelSpec | undefined {
  return catalog.find((model) => model.id === id) ?? catalog.find((model) => id.startsWith(`${model.id}-2`));
}

/** Rough price of a model for ranking (input + output per million tokens). */
export function relativeCost(model: ModelSpec): number {
  return model.price ? model.price.input + model.price.output : Number.POSITIVE_INFINITY;
}
