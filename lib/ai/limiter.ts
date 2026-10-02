// Guard against repeated AI generations (each one costs money): per
// organization, at most `concurrency` at a time (one by default) and at most
// `max` per `windowMs`. In-memory, so it is per server instance — a cost
// brake, not a billing control. A shared store (database or Redis) replaces it
// when billing exists. Each feature has its own limiter (Brand Brain analysis,
// strategy generation…).

const WINDOW_MS = 15 * 60 * 1000;
const MAX_PER_WINDOW = 5;

export function createGenerationLimiter({ windowMs = WINDOW_MS, max = MAX_PER_WINDOW, concurrency = 1, now = () => Date.now() } = {}) {
  const started = new Map<string, number[]>();
  const running = new Map<string, number>();

  return {
    /** Reserves a slot; returns a release function, or null when the organization must wait. */
    acquire(organizationId: string): (() => void) | null {
      const recent = (started.get(organizationId) ?? []).filter((time) => now() - time < windowMs);
      if ((running.get(organizationId) ?? 0) >= concurrency || recent.length >= max) {
        started.set(organizationId, recent);
        return null;
      }
      recent.push(now());
      started.set(organizationId, recent);
      running.set(organizationId, (running.get(organizationId) ?? 0) + 1);
      let released = false;
      return () => {
        if (released) return;
        released = true;
        const left = (running.get(organizationId) ?? 1) - 1;
        if (left > 0) running.set(organizationId, left);
        else running.delete(organizationId);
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
/**
 * Creative Engine: one image per call. A few at once (different contents: the
 * database allows one generation per content), so the team keeps working
 * while images are produced.
 */
export const creativeLimiter = createGenerationLimiter({ max: 20, concurrency: 3 });
