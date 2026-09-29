// Strategy constants (limits, period, progress stages), shared by the AI
// validation, the edit form validation (server) and the UI (client): no server
// imports here. The database repeats the outer bounds as CHECK constraints
// (migration 0013); these are equal or stricter.

export const STRATEGY_LIMITS = {
  objective: 300,
  summary: 2000,
  pillars: { min: 3, max: 5 },
  pillarName: 60,
  pillarDescription: 400,
  topics: { items: 6, length: 140 },
  /** Services a pillar may be linked to (names of active services). */
  pillarServices: 10,
  formatPurpose: 300,
  warnings: { items: 5, length: 200 },
} as const;

/** How long a generated strategy is planned for. */
export const STRATEGY_PERIOD_DAYS = 28;

/** Progress of a generation shown to the user, in order. */
export const STRATEGY_STAGES = ['preparing', 'planning', 'validating', 'saving'] as const;
export type StrategyStage = (typeof STRATEGY_STAGES)[number];
