// Guard against repeated AI analyses (each one costs money): per organization,
// one at a time and at most MAX_PER_WINDOW per WINDOW_MS. In-memory, so it is
// per server instance — a cost brake, not a billing control. A shared store
// (database or Redis) replaces it when billing exists.

const WINDOW_MS = 15 * 60 * 1000;
const MAX_PER_WINDOW = 5;

export function createAnalysisLimiter({ windowMs = WINDOW_MS, max = MAX_PER_WINDOW, now = () => Date.now() } = {}) {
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

export const analysisLimiter = createAnalysisLimiter();
