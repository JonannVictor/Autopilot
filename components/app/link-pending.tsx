'use client';

import { useLinkStatus } from 'next/link';

/**
 * Put inside a <Link>: marks the link while its navigation is pending. Moving
 * between pages shows no skeleton (a route loading.tsx held every navigation
 * for at least 300 ms), so the current page stays on screen until the next
 * one is ready; this mark is the feedback meanwhile. CSS styles the pending
 * link at once and shows the top progress bar (.nav-progress) only when the
 * navigation takes longer than that. Always rendered and zero-sized, so it
 * never shifts the layout.
 */
export function LinkPending() {
  const { pending } = useLinkStatus();
  return <span aria-hidden className="link-pending" data-pending={pending ? '' : undefined} />;
}
