import { ArrowRight } from 'lucide-react';
import Link from 'next/link';
import { LinkPending } from '@/components/app/link-pending';
import { SignOutButton } from '@/components/auth/sign-out-button';
import { DeleteAccount } from '@/components/settings/delete-account';
import { FrequencyForm } from '@/components/settings/frequency-form';
import { SocialAccounts } from '@/components/settings/social-accounts';
import { TimeZoneForm } from '@/components/settings/timezone-form';
import { PageHeader } from '@/components/ui/page-header';
import { FORMAT_ICONS } from '@/components/ui/visuals';
import { getSoleOwnedOrganizations } from '@/lib/account/deletion';
import { accountMetricsStatusView, getAccountMetricsCollection } from '@/lib/insights/account-repository';
import type { AccountMetricsStatusView } from '@/lib/insights/account-types';
import { requireCurrentOrganization } from '@/lib/organization/current';
import { canEditBrand, canManageSettings, canManageSocialAccounts, ROLE_LABELS } from '@/lib/organization/roles';
import { isPublishingErrorCode, publishingErrorMessage } from '@/lib/publishing/errors';
import { getSocialAccount } from '@/lib/publishing/repository';
import { isInstagramConfigured } from '@/lib/publishing/server';
import type { SocialAccountView } from '@/lib/publishing/types';
import { socialAccountView } from '@/lib/publishing/validation';
import { timeZoneLabel, timeZoneOptionLabel, timeZoneOptions } from '@/lib/scheduler/validation';
import { FREQUENCY_KEYS, FREQUENCY_LABELS, weeklyTotal } from '@/lib/settings/frequency';
import { getOrganizationSettings, type OrganizationSettings } from '@/lib/settings/repository';
import { STRATEGY_PERIOD_DAYS } from '@/lib/strategy/constants';
import { createClient } from '@/lib/supabase/server';

const CYCLE_WEEKS = STRATEGY_PERIOD_DAYS / 7;
const FREQUENCY_ICON = { posts: FORMAT_ICONS.post, stories: FORMAT_ICONS.story, reels: FORMAT_ICONS.reel };

/** What the OAuth callback says (?instagram=…): our own messages only. */
function connectionNotice(result: string | undefined): { tone: 'success' | 'error'; text: string } | null {
  if (!result) return null;
  if (result === 'connected') return { tone: 'success', text: 'Instagram conectado. A conta já pode receber publicações.' };
  return isPublishingErrorCode(result) ? { tone: 'error', text: publishingErrorMessage(result) } : null;
}

export default async function SettingsPage({ searchParams }: { searchParams: Promise<{ instagram?: string | string[] }> }) {
  // Organization and role come from the server-side membership, never from the URL.
  const { organization, role, user } = await requireCurrentOrganization();
  const canManage = canManageSettings(role);
  const { instagram } = await searchParams;
  const notice = connectionNotice(typeof instagram === 'string' ? instagram : undefined);

  const supabase = await createClient();
  let settings: OrganizationSettings | null = null;
  let soleOwned: string[] | null = null;
  let socialAccount: SocialAccountView | null = null;
  const [settingsResult, soleOwnedResult, socialResult] = await Promise.allSettled([
    getOrganizationSettings(supabase, organization.id),
    getSoleOwnedOrganizations(supabase, user.id),
    getSocialAccount(supabase, organization.id, 'instagram'),
  ]);
  if (settingsResult.status === 'fulfilled') settings = settingsResult.value;
  else console.error('[settings] load failed', settingsResult.reason);
  if (soleOwnedResult.status === 'fulfilled') soleOwned = soleOwnedResult.value.map((o) => o.name);
  else console.error('[settings] sole-owned organizations load failed', soleOwnedResult.reason);
  if (socialResult.status === 'fulfilled') socialAccount = socialAccountView(socialResult.value);
  else console.error('[settings] social accounts load failed', socialResult.reason);
  // The daily account metrics (Etapa 4.3): one status line, no dashboard.
  let accountMetrics: AccountMetricsStatusView | null = null;
  if (socialResult.status === 'fulfilled' && socialResult.value) {
    try {
      accountMetrics = accountMetricsStatusView(await getAccountMetricsCollection(supabase, organization.id, socialResult.value.id));
    } catch (error) {
      console.error('[settings] account metrics load failed', error);
    }
  }

  return (
    <main className="main">
      <PageHeader eyebrow="Autopilot" title="Configurações" description="Como o Autopilot trabalha para a sua organização." />

      <div className="settings-panel card">
        <section className="settings-section" aria-labelledby="frequency-title">
          <div className="settings-section-head">
            <h2 id="frequency-title">Frequência semanal</h2>
            <p className="hint">
              A Content Engine usa estes números para montar cada semana de conteúdos. A mudança vale para as próximas
              gerações; conteúdos já criados não mudam.
            </p>
          </div>
          <div className="settings-section-body">
            {!settings ? (
              <div className="alert error" role="alert">
                Não foi possível carregar as configurações agora. Recarregue a página em instantes.
              </div>
            ) : canManage ? (
              <FrequencyForm frequency={settings.postingFrequency} cycleWeeks={CYCLE_WEEKS} updatedAt={settings.updatedAt} />
            ) : (
              <>
                <div className="alert info" role="note">
                  Você pode consultar as configurações, mas somente proprietários e administradores podem alterá-las.
                </div>
                <dl className="frequency-list readonly">
                  {FREQUENCY_KEYS.map((key) => {
                    const Icon = FREQUENCY_ICON[key];
                    return (
                      <div className="frequency-row" key={key}>
                        <span className="frequency-icon" aria-hidden>
                          <Icon size={16} />
                        </span>
                        <dt>{FREQUENCY_LABELS[key]} por semana</dt>
                        <dd className="frequency-value">{settings.postingFrequency[key]}</dd>
                      </div>
                    );
                  })}
                </dl>
                <p className="hint">Total: {weeklyTotal(settings.postingFrequency)} conteúdos por semana.</p>
              </>
            )}
          </div>
        </section>

        <section className="settings-section" id="fuso-horario" aria-labelledby="timezone-title">
          <div className="settings-section-head">
            <h2 id="timezone-title">Fuso horário</h2>
            <p className="hint">
              Os horários de publicação são escolhidos e mostrados neste fuso. Mudar o fuso não muda quando uma publicação
              agendada sai, só como o horário aparece.
            </p>
          </div>
          <div className="settings-section-body">
            {!settings ? (
              <div className="alert error" role="alert">
                Não foi possível carregar as configurações agora. Recarregue a página em instantes.
              </div>
            ) : canManage ? (
              <TimeZoneForm
                timeZone={settings.timeZone}
                options={timeZoneOptions().map((zone) => ({ value: zone, label: timeZoneOptionLabel(zone) }))}
              />
            ) : (
              <dl className="info-list">
                <div>
                  <dt>Fuso horário</dt>
                  <dd>
                    {timeZoneOptionLabel(settings.timeZone)} · {timeZoneLabel(settings.timeZone)}
                  </dd>
                </div>
              </dl>
            )}
          </div>
        </section>

        <section className="settings-section" id="redes-sociais" aria-labelledby="social-title">
          <div className="settings-section-head">
            <h2 id="social-title">Redes sociais</h2>
            <p className="hint">
              Contas onde o Autopilot publica conteúdos aprovados. Nesta etapa: Instagram (conta profissional), post e story com
              imagem única, publicados na hora (&quot;Publicar agora&quot;) ou no horário agendado.
            </p>
          </div>
          <div className="settings-section-body">
            {notice && (
              <div className={`alert ${notice.tone}`} role={notice.tone === 'error' ? 'alert' : 'status'}>
                {notice.text}
              </div>
            )}
            {socialAccount ? (
              <SocialAccounts
                account={socialAccount}
                accountMetrics={accountMetrics}
                canManage={canManageSocialAccounts(role)}
                configured={isInstagramConfigured()}
              />
            ) : (
              <div className="alert error" role="alert">
                Não foi possível carregar as contas conectadas agora. Recarregue a página em instantes.
              </div>
            )}
          </div>
        </section>

        <section className="settings-section" aria-labelledby="organization-title">
          <div className="settings-section-head">
            <h2 id="organization-title">Organização</h2>
            <p className="hint">Os dados da empresa ficam no Brand Brain, junto com o restante do contexto da marca.</p>
          </div>
          <div className="settings-section-body">
            <dl className="info-list">
              <div>
                <dt>Nome</dt>
                <dd>{organization.name}</dd>
              </div>
              <div>
                <dt>Segmento</dt>
                <dd>{organization.segment || '—'}</dd>
              </div>
              <div>
                <dt>Cidade</dt>
                <dd>{organization.city || '—'}</dd>
              </div>
              <div>
                <dt>Seu papel</dt>
                <dd>{ROLE_LABELS[role]}</dd>
              </div>
            </dl>
            {canEditBrand(role) && (
              <Link className="link-arrow" href="/brand">
                Editar em Minha marca <ArrowRight size={14} aria-hidden />
                <LinkPending />
              </Link>
            )}
          </div>
        </section>

        <section className="settings-section" aria-labelledby="account-title">
          <div className="settings-section-head">
            <h2 id="account-title">Conta</h2>
            <p className="hint">A sessão deste navegador.</p>
          </div>
          <div className="settings-section-body settings-account">
            <span>
              Conectado como <strong>{user.email}</strong>
            </span>
            <SignOutButton className="btn small" />
          </div>
        </section>

        <section className="settings-section" aria-labelledby="account-delete-section-title">
          <div className="settings-section-head">
            <h2 id="account-delete-section-title">Excluir conta</h2>
            <p className="hint">Remove seu login de forma permanente. Pedimos sua senha antes de concluir.</p>
          </div>
          <div className="settings-section-body settings-account">
            {soleOwned === null ? (
              <div className="alert error" role="alert">
                Não foi possível carregar os dados da conta agora. Recarregue a página em instantes.
              </div>
            ) : (
              <>
                <span>
                  {soleOwned.length > 0
                    ? `${soleOwned.length === 1 ? 'A organização' : 'As organizações'} ${soleOwned.join(', ')} e todos os dados ${soleOwned.length === 1 ? 'dela' : 'delas'} também serão excluídos.`
                    : 'Você sai das organizações; os dados delas continuam com os proprietários.'}
                </span>
                <DeleteAccount ownedOrganizations={soleOwned} />
              </>
            )}
          </div>
        </section>
      </div>
    </main>
  );
}
