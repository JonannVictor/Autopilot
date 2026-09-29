// AI Router: picks the provider/model sequence for a task. Pure (no SDK, no
// env, no network) so the whole policy is unit-tested and easy to change.
//
// Strategy (explicit on purpose, meant to evolve):
//  1. complexity = the request's, or the task's default;
//  2. the complexity policy lists acceptable model tiers, preferred first,
//     and whether to optimize for cost or for quality; a request may raise
//     the minimum tier (`minTier`, "quality needed");
//  3. only models of available providers (API key configured) are kept;
//  4. order: preferred tier first; then, when optimizing for cost, the
//     cheapest model; when optimizing for quality, the task's provider
//     preference (then the cheapest);
//  5. one model per provider, at most `maxAttempts`: the first is the primary,
//     the others are the fallback chain (provider A fails → B → C).

import { findModel, MODEL_CATALOG, PROVIDERS, relativeCost, tierRank, type ModelSpec, type ModelTier, type ProviderId } from './models';
import { taskDefinition, type AITask, type TaskComplexity } from './tasks';

export type ComplexityPolicy = {
  /** Acceptable tiers, most suitable first. */
  tiers: readonly ModelTier[];
  optimizeFor: 'cost' | 'quality';
};

export const COMPLEXITY_POLICY: Record<TaskComplexity, ComplexityPolicy> = {
  simple: { tiers: ['economy', 'standard'], optimizeFor: 'cost' },
  standard: { tiers: ['standard', 'advanced'], optimizeFor: 'cost' },
  complex: { tiers: ['advanced', 'flagship'], optimizeFor: 'quality' },
  // Best model first; an advanced model only if no flagship can answer.
  critical: { tiers: ['flagship', 'advanced'], optimizeFor: 'quality' },
};

export const DEFAULT_PROVIDER_ORDER: readonly ProviderId[] = ['anthropic', 'openai', 'google'];
export const DEFAULT_MAX_ATTEMPTS = 3;

export type RouteRequest = {
  task: AITask;
  complexity?: TaskComplexity;
  /** Minimum quality needed; raises the policy's tiers, never lowers them. */
  minTier?: ModelTier;
};

export type RouterConfig = {
  /** Providers that can be called (API key configured). */
  available: ReadonlySet<ProviderId>;
  /** Global provider preference; the task's own preference wins. */
  providerOrder?: readonly ProviderId[];
  /** Model to try first for a task (must be in the catalog). */
  pins?: Partial<Record<AITask, string>>;
  maxAttempts?: number;
  catalog?: readonly ModelSpec[];
};

export type RoutePlan = {
  task: AITask;
  complexity: TaskComplexity;
  /** Primary model first, then the fallbacks. Empty: nothing can serve the task. */
  candidates: ModelSpec[];
  /** Providers skipped because no API key is configured. */
  unavailable: ProviderId[];
};

function acceptableTiers(policy: ComplexityPolicy, minTier: ModelTier | undefined): readonly ModelTier[] {
  if (!minTier) return policy.tiers;
  const raised = policy.tiers.filter((tier) => tierRank(tier) >= tierRank(minTier));
  return raised.length > 0 ? raised : [minTier];
}

export function planRoute(request: RouteRequest, config: RouterConfig): RoutePlan {
  const definition = taskDefinition(request.task);
  const complexity = request.complexity ?? definition.complexity;
  const policy = COMPLEXITY_POLICY[complexity];
  const tiers = acceptableTiers(policy, request.minTier);
  const catalog = config.catalog ?? MODEL_CATALOG;
  const order = definition.preferredProviders ?? config.providerOrder ?? DEFAULT_PROVIDER_ORDER;
  const providerRank = (provider: ProviderId) => {
    const index = order.indexOf(provider);
    return index === -1 ? order.length + PROVIDERS.indexOf(provider) : index;
  };

  const eligible = catalog.filter(
    (model) => model.tier !== null && tiers.includes(model.tier) && config.available.has(model.provider),
  );
  const sorted = [...eligible].sort((a, b) => {
    const byTier = tiers.indexOf(a.tier!) - tiers.indexOf(b.tier!);
    if (byTier !== 0) return byTier;
    const byCost = relativeCost(a) - relativeCost(b);
    const byProvider = providerRank(a.provider) - providerRank(b.provider);
    return policy.optimizeFor === 'cost' ? byCost || byProvider : byProvider || byCost;
  });

  const pinnedId = config.pins?.[request.task];
  const pinned = pinnedId ? findModel(pinnedId, catalog) : undefined;
  if (pinned && config.available.has(pinned.provider)) {
    sorted.unshift({ ...pinned, id: pinnedId! });
  }

  const candidates: ModelSpec[] = [];
  const used = new Set<ProviderId>();
  for (const model of sorted) {
    if (used.has(model.provider)) continue;
    used.add(model.provider);
    candidates.push(model);
    if (candidates.length >= (config.maxAttempts ?? DEFAULT_MAX_ATTEMPTS)) break;
  }

  return {
    task: request.task,
    complexity,
    candidates,
    unavailable: PROVIDERS.filter((provider) => !config.available.has(provider)),
  };
}

/** "openai, google" → ['openai', 'google']; unknown names are ignored. */
export function parseProviderOrder(value: string | undefined): ProviderId[] | undefined {
  if (!value) return undefined;
  const order = value
    .split(',')
    .map((name) => name.trim().toLowerCase())
    .filter((name): name is ProviderId => (PROVIDERS as readonly string[]).includes(name));
  return order.length > 0 ? [...new Set(order)] : undefined;
}
