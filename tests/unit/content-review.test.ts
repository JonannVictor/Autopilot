// Content review and calendar rules without a database: approval blockers,
// planned date bounds, history helpers (what the AI wrote vs. what people
// changed), the approval/reschedule forms (crafted fields ignored), roles and
// the calendar view logic (ranges, navigation, URL params, filters).

import { describe, expect, it } from 'vitest';
import {
  calendarHref,
  calendarRange,
  filterCalendarItems,
  parseCalendarParams,
  rangeTitle,
  shiftDate,
  weekday,
  type CalendarFilters,
} from '@/lib/calendar/view';
import {
  addDays,
  approvalBlockers,
  canDeleteContent,
  isApprovedDeleteError,
  isApproved,
  isIsoDate,
  lastAIVersion,
  manualEditsSinceAI,
  manuallyChangedFields,
  plannedDateError,
  type ContentVersion,
} from '@/lib/content/review';
import { parseApprovalForm, parseContentEditForm, parseRescheduleForm } from '@/lib/content/validation';
import { canApproveContent, canWorkOnContentDrafts } from '@/lib/organization/roles';
import type { ContentStatus, ContentType } from '@/types/domain';

const ID = '5d1c3b52-7a0e-4f7e-9c1b-2d3e4f5a6b7c';
const TODAY = '2026-09-29';

function form(fields: Record<string, string>): FormData {
  const data = new FormData();
  for (const [key, value] of Object.entries(fields)) data.append(key, value);
  return data;
}

// -----------------------------------------------------------------------------
// Roles
// -----------------------------------------------------------------------------

describe('roles', () => {
  it('every member works on drafts, only owners and admins approve', () => {
    expect(canWorkOnContentDrafts('member')).toBe(true);
    expect(canApproveContent('owner')).toBe(true);
    expect(canApproveContent('admin')).toBe(true);
    expect(canApproveContent('member')).toBe(false);
  });
});

// -----------------------------------------------------------------------------
// Approval
// -----------------------------------------------------------------------------

describe('approvalBlockers', () => {
  const draft = {
    status: 'draft' as ContentStatus,
    format: 'post' as ContentType,
    title: 'Título',
    caption: 'Legenda',
    script: null,
    plannedDate: '2026-10-01',
    pillar: 'Educação',
    objective: 'authority' as const,
  };

  it('accepts a complete draft', () => {
    expect(approvalBlockers(draft)).toEqual([]);
    expect(approvalBlockers({ ...draft, format: 'reel', script: 'Cena 1' })).toEqual([]);
    expect(approvalBlockers({ ...draft, format: 'story', caption: null, script: 'Tela 1' })).toEqual([]);
  });

  it('only drafts can be approved', () => {
    for (const status of ['approved', 'scheduled', 'published', 'rejected', 'review'] as const) {
      expect(approvalBlockers({ ...draft, status })).toEqual(['Só rascunhos podem ser aprovados.']);
    }
  });

  it('lists what is missing: texts of the format, date, pillar, objective', () => {
    expect(approvalBlockers({ ...draft, format: 'reel', caption: '  ', script: null, plannedDate: null, pillar: null, objective: null })).toEqual([
      'Falta a legenda.',
      'Falta o roteiro.',
      'Falta o pilar.',
      'Falta o objetivo.',
      'Defina a data planejada.',
    ]);
    expect(approvalBlockers({ ...draft, format: 'carousel' })).toEqual(['Formato não suportado pela Content Engine.']);
  });

  it('knows which states carry an approval', () => {
    expect(['approved', 'scheduled', 'published'].every((status) => isApproved(status as ContentStatus))).toBe(true);
    expect(['draft', 'review', 'rejected'].some((status) => isApproved(status as ContentStatus))).toBe(false);
  });
});

// -----------------------------------------------------------------------------
// Deletion (0017)
// -----------------------------------------------------------------------------

describe('deleting content', () => {
  it('drafts (and other working states) can be deleted, approved content never', () => {
    for (const status of ['draft', 'review', 'rejected'] as const) expect(canDeleteContent(status)).toBe(true);
    for (const status of ['approved', 'scheduled', 'published'] as const) expect(canDeleteContent(status)).toBe(false);
  });

  it('recognizes only the database error of a delete hitting approved content', () => {
    expect(isApprovedDeleteError({ code: '23514', hint: 'content_approved_not_deletable', message: 'x' })).toBe(true);
    expect(isApprovedDeleteError({ code: '23514', hint: null, message: 'Approved content cannot be edited' })).toBe(false);
    expect(isApprovedDeleteError({ code: '42501', hint: 'content_approved_not_deletable' })).toBe(false);
    expect(isApprovedDeleteError(null)).toBe(false);
    expect(isApprovedDeleteError(new Error('boom'))).toBe(false);
  });
});

// -----------------------------------------------------------------------------
// Planned date
// -----------------------------------------------------------------------------

describe('planned date', () => {
  it('validates real calendar days', () => {
    expect(isIsoDate('2026-02-28')).toBe(true);
    expect(isIsoDate('2026-02-30')).toBe(false);
    expect(isIsoDate('2026-13-01')).toBe(false);
    expect(isIsoDate('01/10/2026')).toBe(false);
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
  });

  it('accepts today up to a year ahead, keeps the current date, rejects the past', () => {
    expect(plannedDateError(TODAY, { today: TODAY, current: null })).toBeNull();
    expect(plannedDateError('2027-09-29', { today: TODAY, current: null })).toBeNull();
    expect(plannedDateError('2027-09-30', { today: TODAY, current: null })).toBe('Planeje no máximo um ano à frente.');
    expect(plannedDateError('2026-09-28', { today: TODAY, current: null })).toBe('Escolha hoje ou uma data futura.');
    // An old draft keeps its (past) date when edited.
    expect(plannedDateError('2026-09-01', { today: TODAY, current: '2026-09-01' })).toBeNull();
    expect(plannedDateError('amanhã', { today: TODAY, current: null })).toBe('Data inválida.');
  });
});

// -----------------------------------------------------------------------------
// History
// -----------------------------------------------------------------------------

function version(n: number, event: ContentVersion['event'], changedFields: string[] = []): ContentVersion {
  return { id: `v${n}`, contentId: 'c1', version: n, event, status: 'draft', changedFields, createdBy: 'u1', createdAt: `2026-09-29T10:0${n}:00Z` };
}

describe('history helpers', () => {
  it('tells what people changed after the AI last wrote the piece', () => {
    const versions = [version(1, 'generated'), version(2, 'edited', ['title', 'caption']), version(3, 'rescheduled', ['planned_date']), version(4, 'edited', ['cta'])];
    expect(lastAIVersion(versions)?.id).toBe('v1');
    expect(manualEditsSinceAI(versions).map((v) => v.id)).toEqual(['v2', 'v4']);
    expect(manuallyChangedFields(versions)).toEqual(['título', 'legenda', 'CTA']);
  });

  it('a regeneration resets what counts as manual', () => {
    const versions = [version(1, 'generated'), version(2, 'edited', ['title']), version(3, 'regenerated', ['title', 'caption'])];
    expect(lastAIVersion(versions)?.id).toBe('v3');
    expect(manuallyChangedFields(versions)).toEqual([]);
    expect(lastAIVersion([version(1, 'created')])).toBeNull();
  });
});

// -----------------------------------------------------------------------------
// Forms
// -----------------------------------------------------------------------------

describe('parseApprovalForm', () => {
  it('reads only the id and the version the approver saw', () => {
    const parsed = parseApprovalForm(
      form({ content_id: ID, expected_updated_at: '2026-09-30T02:10:11.123456+00:00', status: 'published', approved_by: 'someone', organization_id: 'x' }),
    );
    expect(parsed).toEqual({ ok: true, data: { id: ID, expectedUpdatedAt: '2026-09-30T02:10:11.123456+00:00' } });
  });

  it('rejects a missing or malformed version and a bad id', () => {
    expect(parseApprovalForm(form({ content_id: ID })).ok).toBe(false);
    expect(parseApprovalForm(form({ content_id: ID, expected_updated_at: 'ontem' })).ok).toBe(false);
    expect(parseApprovalForm(form({ content_id: 'x', expected_updated_at: '2026-09-30T02:10:11Z' })).ok).toBe(false);
  });
});

describe('parseRescheduleForm', () => {
  const bounds = { today: TODAY, current: '2026-10-01' };
  it('accepts a valid new date', () => {
    expect(parseRescheduleForm(form({ content_id: ID, planned_date: '2026-10-05' }), bounds)).toEqual({ ok: true, data: { id: ID, plannedDate: '2026-10-05' } });
  });

  it('rejects empty, invalid, past, too far and unchanged dates', () => {
    const error = (planned_date: string) => {
      const parsed = parseRescheduleForm(form({ content_id: ID, planned_date }), bounds);
      return parsed.ok ? null : parsed.fieldErrors.plannedDate;
    };
    expect(error('')).toBe('Escolha a nova data.');
    expect(error('2026-02-31')).toBe('Data inválida.');
    expect(error('2026-09-01')).toBe('Escolha hoje ou uma data futura.');
    expect(error('2028-01-01')).toBe('Planeje no máximo um ano à frente.');
    expect(error('2026-10-01')).toBe('O conteúdo já está planejado para essa data.');
  });
});

describe('parseContentEditForm date bounds', () => {
  const fields = {
    content_id: ID,
    title: 'Título',
    topic: 'Tema',
    concept: 'Ideia.',
    objective: 'engagement',
    pillar: 'Educação',
    service_id: '',
    caption: 'Legenda',
    script: '',
    cta: '',
    visual_brief: '',
  };
  const options = { format: 'post' as const, pillars: ['Educação'], serviceIds: [], dateBounds: { today: TODAY, current: '2026-09-10' } };

  it('keeps an unchanged past date and rejects moving to the past', () => {
    expect(parseContentEditForm(form({ ...fields, planned_date: '2026-09-10' }), options).ok).toBe(true);
    expect(parseContentEditForm(form({ ...fields, planned_date: '2026-09-11' }), options)).toMatchObject({
      ok: false,
      fieldErrors: { plannedDate: 'Escolha hoje ou uma data futura.' },
    });
  });
});

// -----------------------------------------------------------------------------
// Calendar
// -----------------------------------------------------------------------------

describe('calendar view', () => {
  it('reads params from the URL and ignores anything unknown', () => {
    expect(parseCalendarParams({}, TODAY)).toEqual({ view: 'month', date: TODAY, filters: { format: null, pillar: null, status: null } });
    expect(
      parseCalendarParams({ view: 'week', date: '2026-10-07', format: 'reel', pillar: ' Educação ', status: 'approved' }, TODAY),
    ).toEqual({ view: 'week', date: '2026-10-07', filters: { format: 'reel', pillar: 'Educação', status: 'approved' } });
    expect(parseCalendarParams({ view: 'year', date: '2026-02-31', format: 'video', status: 'deleted', pillar: 'x'.repeat(61) }, TODAY)).toEqual({
      view: 'month',
      date: TODAY,
      filters: { format: null, pillar: null, status: null },
    });
    expect(parseCalendarParams({ view: ['day', 'week'] }, TODAY).view).toBe('day');
  });

  it('shows whole weeks (Sunday to Saturday) for a month', () => {
    const october = calendarRange('month', '2026-10-15');
    expect(october.start).toBe('2026-09-27');
    expect(october.end).toBe('2026-10-31');
    expect(october.days).toHaveLength(35);
    expect(weekday(october.start)).toBe(0);
    expect(weekday(october.end)).toBe(6);
    const february = calendarRange('month', '2026-02-10');
    expect(february.days.length % 7).toBe(0);
    expect(february.days).toContain('2026-02-28');
  });

  it('shows the week of the date and a single day', () => {
    expect(calendarRange('week', '2026-10-01')).toMatchObject({ start: '2026-09-27', end: '2026-10-03' });
    expect(calendarRange('week', '2026-10-01').days).toHaveLength(7);
    expect(calendarRange('day', '2026-10-01')).toEqual({ start: '2026-10-01', end: '2026-10-01', days: ['2026-10-01'] });
  });

  it('navigates by month, week and day', () => {
    expect(shiftDate('month', '2026-01-31', 1)).toBe('2026-02-01');
    expect(shiftDate('month', '2026-01-15', -1)).toBe('2025-12-01');
    expect(shiftDate('week', '2026-10-01', 1)).toBe('2026-10-08');
    expect(shiftDate('day', '2026-12-31', 1)).toBe('2027-01-01');
  });

  it('builds URLs without defaults and titles in Portuguese', () => {
    const none: CalendarFilters = { format: null, pillar: null, status: null };
    expect(calendarHref({ view: 'month', date: TODAY, filters: none }, TODAY)).toBe('/calendar');
    expect(calendarHref({ view: 'day', date: '2026-10-02', filters: { format: 'story', pillar: 'Bastidores & cia', status: 'draft' } }, TODAY)).toBe(
      '/calendar?view=day&date=2026-10-02&format=story&pillar=Bastidores+%26+cia&status=draft',
    );
    expect(rangeTitle('month', '2026-10-15')).toBe('outubro de 2026');
    expect(rangeTitle('week', '2026-10-01')).toBe('27/09 a 03/10/2026');
    expect(rangeTitle('day', '2026-10-05')).toBe('segunda-feira, 05/10/2026');
  });

  it('filters by format, pillar and status together', () => {
    const items = [
      { id: '1', format: 'post' as ContentType, pillar: 'Educação', status: 'draft' as ContentStatus },
      { id: '2', format: 'reel' as ContentType, pillar: 'Educação', status: 'approved' as ContentStatus },
      { id: '3', format: 'post' as ContentType, pillar: 'Bastidores', status: 'approved' as ContentStatus },
      { id: '4', format: 'story' as ContentType, pillar: null, status: 'draft' as ContentStatus },
    ];
    const ids = (filters: Partial<CalendarFilters>) =>
      filterCalendarItems(items, { format: null, pillar: null, status: null, ...filters }).map((item) => item.id);
    expect(ids({})).toEqual(['1', '2', '3', '4']);
    expect(ids({ format: 'post' })).toEqual(['1', '3']);
    expect(ids({ pillar: 'Educação' })).toEqual(['1', '2']);
    expect(ids({ status: 'approved' })).toEqual(['2', '3']);
    expect(ids({ format: 'post', status: 'approved' })).toEqual(['3']);
    expect(ids({ format: 'post', pillar: 'Educação', status: 'approved' })).toEqual([]);
  });
});

describe('parseContentEditForm story sequence', () => {
  const fields = {
    content_id: ID,
    title: 'Gancho',
    topic: 'Tema',
    concept: 'Ideia.',
    objective: 'engagement',
    pillar: 'Educação',
    service_id: '',
    planned_date: '',
    caption: '',
    cta: '',
    visual_brief: '',
  };
  const options = { format: 'story' as const, pillars: ['Educação'], serviceIds: [] };
  const valid = 'Contexto da dor.\n---\nInformação de valor.\n---\nE aí, responde ao story?';

  it('accepts a valid 3-screen sequence and a legacy single screen', () => {
    expect(parseContentEditForm(form({ ...fields, script: valid }), options).ok).toBe(true);
    expect(parseContentEditForm(form({ ...fields, script: 'Pergunta antiga? Responde ao story.' }), options).ok).toBe(true);
  });

  it('rejects a broken sequence with a helpful error', () => {
    const broken = parseContentEditForm(form({ ...fields, script: 'Contexto.\n---\nValor.' }), options);
    expect(broken).toMatchObject({ ok: false, fieldErrors: { script: expect.stringContaining('3 telas') } });
    const sticker = parseContentEditForm(
      form({ ...fields, script: 'Contexto.\n---\nValor.\n---\nResponde na enquete.' }),
      options,
    );
    expect(sticker).toMatchObject({ ok: false, fieldErrors: { script: expect.stringContaining('enquete') } });
  });
});
