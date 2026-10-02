// "Pronto para publicação": text approval and creative approval are separate
// decisions; a piece is ready only with both, and with the approved creative
// composed from the CURRENT text (the text on the image is the content's).
// Pure: the /content page, the Server Actions and the tests use the same rule.
// The future Publishing Engine (Etapa 2) checks it again on the server.

import type { ContentStatus } from '@/types/domain';
import type { CreativeStatus } from './types';

export type ReadinessCheckKey = 'content_approved' | 'creative_approved' | 'creative_up_to_date';

export type ReadinessCheck = { key: ReadinessCheckKey; ok: boolean; label: string };

export type PublishingReadiness = { ready: boolean; checks: ReadinessCheck[]; missing: string[] };

/** What readiness reads of the current creative (null: no current version). */
export type CurrentCreative = { status: CreativeStatus; sourceFingerprint: string | null } | null;

const CONTENT_APPROVED: readonly ContentStatus[] = ['approved', 'scheduled', 'published'];

export function publishingReadiness({
  contentStatus,
  contentFingerprint,
  creative,
}: {
  contentStatus: ContentStatus;
  /** creativeFingerprint() of the content as it is now. */
  contentFingerprint: string;
  creative: CurrentCreative;
}): PublishingReadiness {
  const contentApproved = CONTENT_APPROVED.includes(contentStatus);
  const creativeApproved = creative?.status === 'approved';
  const upToDate = Boolean(creative && creative.sourceFingerprint === contentFingerprint);

  const checks: ReadinessCheck[] = [
    { key: 'content_approved', ok: contentApproved, label: contentApproved ? 'Conteúdo aprovado' : 'Aprovar o conteúdo (texto)' },
    {
      key: 'creative_approved',
      ok: creativeApproved,
      label: creativeApproved ? 'Criativo atual aprovado' : creative ? 'Aprovar o criativo atual' : 'Gerar e aprovar um criativo',
    },
  ];
  // Only meaningful once there is a creative: then a text change must reach the image.
  if (creative) {
    checks.push({
      key: 'creative_up_to_date',
      ok: upToDate,
      label: upToDate ? 'Texto da arte igual ao do conteúdo' : 'Recompor o criativo com o texto atual do conteúdo',
    });
  }

  const missing = checks.filter((check) => !check.ok).map((check) => check.label);
  return { ready: missing.length === 0, checks, missing };
}
