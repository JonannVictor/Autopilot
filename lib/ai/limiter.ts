// Guard against repeated AI generations (each one costs money): per
// organization, one at a time and at most `max` per `windowMs`. In-memory, so
// it is per server instance — a cost brake, not a billing control. A shared
// store (database or Redis) replaces it when billing exists. Each feature has
// its own limiter (Brand Brain analysis, strategy generation…).

const WINDOW_MS = 15 * 60 * 1000;
const MAX_PER_WINDOW = 5;

export function createGenerationLimiter({ windowMs = WINDOW_MS, max = MAX_PER_WINDOW, now = () => Date.now() } = {}) {
  const started = new Map<string, number[]>();
  const running = new Set<string>();

  return {
    /** Reserves a slot; returns a release function, or null when the organization must wait. */
    acquire(organizationId: string): (() => void) | null {
      const recent = (started.get(organizationId) ?? []).filter((time) => now() - time < windowMs);
      if (running.has(organizationId) || recent.length >= max) {
        started.set(organizationId, recent);
        return null;
      }
      recent.push(now());
      started.set(organizationId, recent);
      running.add(organizationId);
      let released = false;
      return () => {
        if (released) return;
        released = true;
        running.delete(organizationId);
      };
    },
  };
}

export type GenerationLimiter = ReturnType<typeof createGenerationLimiter>;

/** "Preencher com IA" of the Brand Brain. */
export const brandAnalysisLimiter = createGenerationLimiter();
/** Strategy Engine. */
export const strategyLimiter = createGenerationLimiter();
/** Content Engine: a week of content per generation. */
export const contentLimiter = createGenerationLimiter();
/** Content Engine: one draft rewritten per call (cheaper, used more often). */
export const contentRegenerationLimiter = createGenerationLimiter({ max: 20 });
