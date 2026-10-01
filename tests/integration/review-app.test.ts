// Content review and calendar end-to-end over HTTP against the running app
// (TEST_APP_URL), which must be serving the current build
// (`npm run build && npx next start -p 3100`).
//
// - /content: review fields, approval confirmation, approve and reopen Server
//   Actions (owner), refused for members and for stale or foreign content. The
//   list mounts editors, dialogs and history records on demand; the server
//   renders them for the piece opened with /content?item=<id> (the
//   no-JavaScript path), where the forms are read. The history is read from
//   GET /api/content/<id>/history.
// - /calendar: drafts and approved content by day, filters, organization only,
//   the "move to another day" Server Action validated on the server.
// Forms are posted like a browser without JavaScript, including crafted
// requests a UI would never send (another organization's id, extra fields,
// an action taken from a page the user is not allowed to see).

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { getContentItem, insertContentDrafts } from '@/lib/content/repository';
import { addDays } from '@/lib/content/plan';
import type { ContentItem } from '@/lib/content/types';
import { createOrganization, type Organization } from '@/lib/organization/repository';
import { activateStrategy, createStrategyDraft } from '@/lib/strategy/repository';
import { activeStrategyInput, batch, TODAY, writtenDraft } from './content-fixtures';
import { appConfigured, appFetch, CookieJar, deleteOwnedOrganizations, env, postForm, readFormFields, redirectPath, signIn, submitForm } from './helpers';

type SignedIn = Awaited<ReturnType<typeof signIn>>;

const DAY = addDays(TODAY, 3);
const LATER = addDays(TODAY, 10);

const FORBIDDEN_APPROVAL = 'Somente proprietários e administradores podem aprovar ou reabrir conteúdos.';
const CHANGED = 'Este conteúdo mudou desde que você abriu a página';
const GONE = 'Este conteúdo não é mais um rascunho desta organização';
const NOT_DRAFT = 'Só rascunhos desta organização podem mudar de data.';

/** /content with one piece opened: its editor, dialogs and history are rendered by the server. */
const opened = (contentId: string) => `/content?item=${contentId}`;

describe.skipIf(!appConfigured)('App: content review and calendar over HTTP', () => {
  let a: SignedIn;
  let b: SignedIn;
  let orgA: Organization;
  let orgB: Organization;
  let strategyA: string;
  let strategyB: string;
  const jarA = new CookieJar();
  /** A's session working in B's organization (as a member). */
  let jarAinB: CookieJar;

  async function draftA(overrides: Parameters<typeof writtenDraft>[0] = {}): Promise<ContentItem> {
    const [item] = await insertContentDrafts(a.client, orgA.id, strategyA, batch([writtenDraft({ plannedDate: DAY, ...overrides })]));
    return item;
  }

  async function draftB(overrides: Parameters<typeof writtenDraft>[0] = {}): Promise<ContentItem> {
    const [item] = await insertContentDrafts(b.client, orgB.id, strategyB, batch([writtenDraft({ plannedDate: DAY, ...overrides })]));
    return item;
  }

  async function approveAsOwner(item: ContentItem, fields: Record<string, string> = {}) {
    return submitForm(opened(item.id), jarA, { content_id: item.id, expected_updated_at: item.updatedAt, ...fields }, `content-approve-${item.id}`);
  }

  beforeAll(async () => {
    a = await signIn(env.a);
    b = await signIn(env.b);
    await deleteOwnedOrganizations(a.client, a.user.id);
    await deleteOwnedOrganizations(b.client, b.user.id);
    orgA = await createOrganization(a.client, { name: 'Org A Review App', segment: 'Estética', city: 'Recife', description: 'Clínica.' });
    orgB = await createOrganization(b.client, { name: 'Org B Review App', segment: 'S', city: 'C', description: 'D' });
    const membership = await b.client.from('organization_members').insert({ organization_id: orgB.id, user_id: a.user.id, role: 'member' });
    if (membership.error) throw membership.error;
    strategyA = (await activateStrategy(a.client, orgA.id, (await createStrategyDraft(a.client, orgA.id, activeStrategyInput('Estratégia A'))).id)).id;
    strategyB = (await activateStrategy(b.client, orgB.id, (await createStrategyDraft(b.client, orgB.id, activeStrategyInput('Estratégia B'))).id)).id;

    await submitForm('/login', jarA, { email: env.a.email, password: env.a.password });
    jarA.set('autopilot_org', orgA.id);
    jarAinB = jarA.clone();
    jarAinB.set('autopilot_org', orgB.id);
  });

  afterAll(async () => {
    if (a) await deleteOwnedOrganizations(a.client, a.user.id);
    if (b) await deleteOwnedOrganizations(b.client, b.user.id);
  });

  // ---------------------------------------------------------------------------
  // /content review
  // ---------------------------------------------------------------------------

  describe('/content review', () => {
    it('shows what is reviewed, the validation warnings and a confirmation before approving', async () => {
      const item = await draftA({ title: 'Gancho para revisar', cta: 'Agende sua avaliação', warnings: ['CTA ajustado pela validação.'] });
      const html = await (await appFetch('/content', { jar: jarA })).text();
      expect(html).toContain('Gancho para revisar');
      expect(html).toMatch(/class="format-badge post"[^>]*>Post</);
      expect(html).toMatch(/Pilar: (<!-- -->)?Educação/);
      expect(html).toContain('Autoridade');
      expect(html).toContain('Agende sua avaliação');
      expect(html).toContain('Avisos da validação');
      expect(html).toContain('CTA ajustado pela validação.');
      expect(html).toMatch(/class="pill status-draft"[^>]*>Rascunho</);
      // The list mounts the confirmation dialog when "Aprovar" is used: none is sent with it.
      expect(html).not.toContain('<dialog class="confirm-dialog"');
      expect(html).not.toContain(`content-approve-${item.id}`);
      // The approval form lives in a confirmation dialog, rendered by the server for the piece opened from the URL.
      const page = await (await appFetch(opened(item.id), { jar: jarA })).text();
      expect(page).toContain(`<dialog class="confirm-dialog" aria-labelledby="content-approve-${item.id}-title">`);
      expect(page).toMatch(new RegExp(`<form[^>]*id="content-approve-${item.id}"`));
      expect(page).toContain('Aprovar este conteúdo?');
      expect(page).toContain('Confirmar aprovação');
    });

    it('sends no editor, dialog or history record with the list: they load on demand', async () => {
      const item = await draftA({ title: 'Rascunho com histórico' });
      const html = await (await appFetch('/content', { jar: jarA })).text();
      expect(html).toContain('Rascunho com histórico');
      expect(html).not.toMatch(/<form[^>]*id="content-(edit|approve|reopen)-/);
      expect(html).not.toContain('<dialog class="confirm-dialog"');
      // The history shows its size; its records are not in the page.
      expect(html).toMatch(/Histórico · (<!-- -->)?1(<!-- -->)? (<!-- -->)?registro/);
      expect(html).not.toContain('class="history-item');
      // The piece opened from the URL comes with its history.
      const page = await (await appFetch(opened(item.id), { jar: jarA })).text();
      expect(page).toContain('class="history-item event-generated"');
    });

    it('reads the history of one piece on demand, for members of its organization only', async () => {
      const own = await draftA({ title: 'Histórico sob demanda' });
      const other = await draftB({ title: 'Histórico da B' });
      const history = (path: string, jar?: CookieJar) => appFetch(`/api/content/${path}/history`, { jar });

      expect(redirectPath(await history(own.id))).toMatch(/^\/login/);
      expect((await history('not-a-uuid', jarA)).status).toBe(400);

      const response = await history(own.id, jarA);
      expect(response.status).toBe(200);
      expect(response.headers.get('cache-control')).toContain('no-store');
      const body = await response.json();
      expect(body.versions).toEqual([expect.objectContaining({ contentId: own.id, version: 1, event: 'generated' })]);
      expect(body.aiSnapshot).toBeNull();

      // Another organization's piece through the current one: nothing.
      expect((await (await history(other.id, jarA)).json()).versions).toEqual([]);
      // A member of B reads B's history.
      expect((await (await history(other.id, jarAinB)).json()).versions).toEqual([expect.objectContaining({ contentId: other.id, event: 'generated' })]);
    });

    it('a member reviews and edits, but gets no approval form', async () => {
      const item = await draftB({ title: 'Rascunho da B para o membro' });
      const html = await (await appFetch(opened(item.id), { jar: jarAinB })).text();
      expect(html).toContain('Rascunho da B para o membro');
      expect(html).toContain(`content-edit-${item.id}`);
      expect(html).not.toContain(`content-approve-${item.id}`);
      expect(html).toContain('A aprovação é feita por um proprietário ou administrador.');
    });

    it('the owner approves: the draft becomes approved, frozen and reopenable', async () => {
      const item = await draftA({ title: 'Conteúdo para aprovar' });
      expect(await (await approveAsOwner(item)).text()).toContain('Conteúdo aprovado.');
      expect(await getContentItem(a.client, orgA.id, item.id)).toMatchObject({ status: 'approved', approvedBy: a.user.id });

      const html = await (await appFetch(opened(item.id), { jar: jarA })).text();
      expect(html).not.toContain(`content-edit-${item.id}`);
      expect(html).not.toContain(`content-delete-${item.id}`);
      expect(html).toContain(`content-reopen-${item.id}`);
      expect(html).toMatch(/Aprovado(<!-- -->)? por Teste A/);
    });

    it('ignores approval fields crafted into the form', async () => {
      const item = await draftA();
      const response = await approveAsOwner(item, { status: 'published', approved_by: b.user.id, organization_id: orgB.id });
      expect(await response.text()).toContain('Conteúdo aprovado.');
      expect(await getContentItem(a.client, orgA.id, item.id)).toMatchObject({ status: 'approved', approvedBy: a.user.id });
    });

    it('does not approve a draft changed after the page was opened', async () => {
      const item = await draftA();
      const hidden = await readFormFields(opened(item.id), jarA, `content-approve-${item.id}`);
      const edited = await a.client.from('content_items').update({ cta: 'Mudou' }).eq('id', item.id);
      if (edited.error) throw edited.error;
      expect(await (await postForm(opened(item.id), jarA, hidden, {})).text()).toContain(CHANGED);
      expect((await getContentItem(a.client, orgA.id, item.id))?.status).toBe('draft');
    });

    it('refuses the approval action to a member, even with an action taken from an owner page (server-side role check)', async () => {
      const own = await draftA();
      const target = await draftB({ title: 'Não aprovar pelo membro' });
      const hidden = await readFormFields(opened(own.id), jarA, `content-approve-${own.id}`);
      const response = await postForm('/content', jarAinB, hidden, { content_id: target.id, expected_updated_at: target.updatedAt });
      expect(await response.text()).toContain(FORBIDDEN_APPROVAL);
      expect((await getContentItem(b.client, orgB.id, target.id))?.status).toBe('draft');
    });

    it("never approves another organization's content through the current one", async () => {
      const own = await draftA();
      const target = await draftB();
      const hidden = await readFormFields(opened(own.id), jarA, `content-approve-${own.id}`);
      const response = await postForm(opened(own.id), jarA, hidden, { content_id: target.id, expected_updated_at: target.updatedAt });
      expect(await response.text()).toContain(GONE);
      expect((await getContentItem(b.client, orgB.id, target.id))?.status).toBe('draft');
    });

    it('approved content is not edited through the edit action, even by the owner', async () => {
      const item = await draftA({ title: 'Aprovado, não editar' });
      await approveAsOwner(item);
      const other = await draftA();
      const hidden = (await readFormFields(opened(other.id), jarA, `content-edit-${other.id}`)).filter(([name]) => name !== 'content_id');
      const response = await postForm(opened(other.id), jarA, hidden, {
        content_id: item.id,
        title: 'Editado depois de aprovado',
        topic: 'Tema',
        concept: 'Ideia.',
        objective: 'authority',
        pillar: 'Educação',
        service_id: '',
        planned_date: DAY,
        caption: 'Legenda.',
        script: '',
        cta: '',
        visual_brief: '',
      });
      expect(await response.text()).toContain(GONE);
      expect((await getContentItem(a.client, orgA.id, item.id))?.title).toBe('Aprovado, não editar');
    });

    it('refuses to delete approved content through the delete action, with a clear message', async () => {
      const item = await draftA({ title: 'Aprovado, não excluir' });
      await approveAsOwner(item);
      const other = await draftA();
      const hidden = (await readFormFields('/content', jarA, `content-delete-${other.id}`)).filter(([name]) => name !== 'content_id');
      const response = await postForm('/content', jarA, hidden, { content_id: item.id });
      expect(await response.text()).toContain('Conteúdo aprovado não pode ser excluído.');
      expect(await getContentItem(a.client, orgA.id, item.id)).toMatchObject({ status: 'approved', title: 'Aprovado, não excluir' });
    });

    it('the owner reopens approved content for review (after a confirmation)', async () => {
      const item = await draftA();
      await approveAsOwner(item);
      const page = await (await appFetch(opened(item.id), { jar: jarA })).text();
      expect(page).toContain('Reabrir para revisão?');
      const response = await submitForm(opened(item.id), jarA, {}, `content-reopen-${item.id}`);
      expect(await response.text()).toContain('Conteúdo reaberto para revisão.');
      expect(await getContentItem(a.client, orgA.id, item.id)).toMatchObject({ status: 'draft', approvedBy: null });
    });

    it('a member cannot reopen approved content', async () => {
      const [item] = await insertContentDrafts(b.client, orgB.id, strategyB, batch([writtenDraft({ plannedDate: DAY })]));
      const approved = await b.client.from('content_items').update({ status: 'approved' }).eq('id', item.id);
      if (approved.error) throw approved.error;
      const own = await draftA();
      await approveAsOwner(own);
      const hidden = await readFormFields(opened(own.id), jarA, `content-reopen-${own.id}`);
      const response = await postForm('/content', jarAinB, hidden, { content_id: item.id });
      expect(await response.text()).toContain(FORBIDDEN_APPROVAL);
      expect((await getContentItem(b.client, orgB.id, item.id))?.status).toBe('approved');
    });
  });

  // ---------------------------------------------------------------------------
  // /calendar
  // ---------------------------------------------------------------------------

  describe('/calendar', () => {
    const dayView = (date: string, query = '') => `/calendar?view=day&date=${date}${query}`;

    it('requires a session', async () => {
      expect(redirectPath(await appFetch('/calendar'))).toMatch(/^\/login/);
    });

    it('shows drafts and approved content of the organization by day, with format and status', async () => {
      const date = addDays(TODAY, 5);
      const reel = await draftA({ plannedDate: date, format: 'reel', script: 'Cena 1', title: 'Reel no calendário', pillar: 'Bastidores' });
      const post = await draftA({ plannedDate: date, title: 'Post aprovado no calendário' });
      await approveAsOwner(post);
      await draftB({ plannedDate: date, title: 'Conteúdo da B no mesmo dia' });

      const month = await (await appFetch(`/calendar?date=${date}`, { jar: jarA })).text();
      expect(month).toContain('Reel no calendário');
      expect(month).toContain('Post aprovado no calendário');
      expect(month).not.toContain('Conteúdo da B no mesmo dia');

      const html = await (await appFetch(dayView(date), { jar: jarA })).text();
      expect(html).toMatch(new RegExp(`class="calendar-entry full status-draft format-reel"[^>]*data-content-id="${reel.id}"`));
      expect(html).toMatch(new RegExp(`class="calendar-entry full status-approved format-post"[^>]*data-content-id="${post.id}"`));
      expect(html).toMatch(/calendar-entry-status status-approved">Aprovado</);
      expect(html).toMatch(/calendar-entry-status status-draft">Rascunho</);
      // Drafts can move; approved content cannot.
      expect(html).toContain(`calendar-move-${reel.id}`);
      expect(html).not.toContain(`calendar-move-${post.id}`);
      expect(html).toContain('O calendário não publica nada.');
    });

    it('filters by format, pillar and status', async () => {
      const date = addDays(TODAY, 6);
      const reel = await draftA({ plannedDate: date, format: 'reel', script: 'Cena 1', title: 'Filtro reel', pillar: 'Bastidores' });
      const post = await draftA({ plannedDate: date, title: 'Filtro post aprovado' });
      await approveAsOwner(post);
      const shows = async (query: string) => {
        const html = await (await appFetch(dayView(date, query), { jar: jarA })).text();
        return [reel, post].filter((item) => html.includes(`data-content-id="${item.id}"`)).map((item) => item.id);
      };
      expect(await shows('')).toEqual([reel.id, post.id]);
      expect(await shows('&format=reel')).toEqual([reel.id]);
      expect(await shows('&status=approved')).toEqual([post.id]);
      expect(await shows('&pillar=Educa%C3%A7%C3%A3o')).toEqual([post.id]);
      expect(await shows('&format=post&status=draft')).toEqual([]);
      // Unknown values are ignored, never an error.
      expect(await shows('&format=video&status=deleted')).toEqual([reel.id, post.id]);
    });

    it('moves a draft to another day, validated on the server', async () => {
      const item = await draftA({ title: 'Mover no calendário' });
      const form = `calendar-move-${item.id}`;
      const moved = await submitForm(dayView(DAY), jarA, { planned_date: LATER }, form);
      expect(await moved.text()).toContain('Data alterada.');
      expect((await getContentItem(a.client, orgA.id, item.id))?.plannedDate).toBe(LATER);
      // The new day shows it at once.
      expect(await (await appFetch(dayView(LATER), { jar: jarA })).text()).toContain(`data-content-id="${item.id}"`);

      const hidden = await readFormFields(dayView(LATER), jarA, form);
      expect(await (await postForm(dayView(LATER), jarA, hidden, { planned_date: addDays(TODAY, -1) })).text()).toContain(
        'Escolha hoje ou uma data futura.',
      );
      expect(await (await postForm(dayView(LATER), jarA, hidden, { planned_date: '2026-02-31' })).text()).toContain('Data inválida.');
      expect(await (await postForm(dayView(LATER), jarA, hidden, { planned_date: addDays(TODAY, 400) })).text()).toContain(
        'Planeje no máximo um ano à frente.',
      );
      expect((await getContentItem(a.client, orgA.id, item.id))?.plannedDate).toBe(LATER);
    });

    it('a member moves drafts of the organization', async () => {
      const item = await draftB({ title: 'Membro move' });
      const response = await submitForm(dayView(DAY), jarAinB, { planned_date: LATER }, `calendar-move-${item.id}`);
      expect(await response.text()).toContain('Data alterada.');
      expect((await getContentItem(b.client, orgB.id, item.id))?.plannedDate).toBe(LATER);
    });

    it("refuses to move approved content or another organization's draft (crafted requests)", async () => {
      const own = await draftA();
      const hidden = (await readFormFields(dayView(DAY), jarA, `calendar-move-${own.id}`)).filter(([name]) => name !== 'content_id');

      const approved = await draftA({ title: 'Aprovado não muda de data' });
      await approveAsOwner(approved);
      expect(await (await postForm(dayView(DAY), jarA, hidden, { content_id: approved.id, planned_date: LATER })).text()).toContain(NOT_DRAFT);
      expect((await getContentItem(a.client, orgA.id, approved.id))?.plannedDate).toBe(DAY);

      const foreign = await draftB();
      expect(await (await postForm(dayView(DAY), jarA, hidden, { content_id: foreign.id, planned_date: LATER })).text()).toContain(NOT_DRAFT);
      expect((await getContentItem(b.client, orgB.id, foreign.id))?.plannedDate).toBe(DAY);
    });
  });
});
