import { describe, expect, it } from 'vitest';
import { canArchivePublishedContent, restoredArchivedContentStatus } from '@/lib/content/archive';

describe('published content archive transitions', () => {
  it('archives approved content only when a published publication exists', () => {
    expect(canArchivePublishedContent('approved', true)).toBe(true);
  });

  it('rejects approved content without a published publication', () => {
    expect(canArchivePublishedContent('approved', false)).toBe(false);
  });

  it('rejects drafts even if a publication lookup says published', () => {
    expect(canArchivePublishedContent('draft', true)).toBe(false);
  });

  it('restores archived content to approved, not published', () => {
    expect(restoredArchivedContentStatus('archived')).toBe('approved');
  });

  it('does not produce a restore transition for non-archived content', () => {
    expect(restoredArchivedContentStatus('approved')).toBeNull();
  });
});
