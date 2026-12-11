import type { ContentStatus } from '@/types/domain';

/** Published is recorded by publications; content_items keeps approved/scheduled. */
export function canArchivePublishedContent(status: ContentStatus, hasPublishedPublication: boolean): boolean {
  return (status === 'approved' || status === 'scheduled') && hasPublishedPublication;
}

/** Archived content returns to the approved workflow state, never to published. */
export function restoredArchivedContentStatus(status: ContentStatus): 'approved' | null {
  return status === 'archived' ? 'approved' : null;
}
