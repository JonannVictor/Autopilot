import { requireCurrentOrganization } from '@/lib/organization/current';
import { canManageSettings } from '@/lib/organization/roles';
import { FREQUENCY_KEYS, FREQUENCY_LABELS, weeklyTotal } from '@/lib/settings/frequency';
import { getOrganizationSettings, type OrganizationSettings } from '@/lib/settings/repository';
import { STRATEGY_PERIOD_DAYS } from '@/lib/strategy/constants';
import { createClient } from '@/lib/supabase/server';
import { FrequencyForm } from '@/components/settings/frequency-form';

const CYCLE_WEEKS = STRATEGY_PERIOD_DAYS / 7;

export default async function SettingsPage() {
  // Organization and role come from the server-side membership, never from the URL.
  const { organization, role } = await requireCurrentOrganization();
  const canManage = canManageSettings(role);

  let settings: OrganizationSettings | null = null;
  try {
    settings = await getOrganizationSettings(await createClient(), organization.id);
  } catch (error) {
    console.error('[settings] load failed', error);
  }

  return (
    <main className="main">
      <div className="top">
        <div>
          <div className="eyebrow">AUTOPILOT</div>
          <h1 className="title">Configurações</h1>
          <div className="sub">Quanto conteúdo o Autopilot planeja para a sua marca.</div>
        </div>
      </div>

      <div className="brand-page">
        {!settings ? (
          <div className="alert error" role="alert">
            Não foi possível carregar as configurações agora. Recarregue a página em instantes.
          </div>
        ) : (
          <section className="card" aria-labelledby="frequency-title">
            <h2 id="frequency-title" className="strategy-section-title">
              Frequência semanal
            </h2>
            <p className="hint">
              A Content Engine usa estes números para montar cada semana de conteúdos. A mudança vale para as próximas
              gerações; conteúdos já criados não mudam.
            </p>

            {canManage ? (
              <FrequencyForm frequency={settings.postingFrequency} cycleWeeks={CYCLE_WEEKS} updatedAt={settings.updatedAt} />
            ) : (
              <>
                <div className="alert info" role="note">
                  Você pode consultar as configurações, mas somente proprietários e administradores podem alterá-las.
                </div>
                <dl className="frequency-grid readonly">
                  {FREQUENCY_KEYS.map((key) => (
                    <div className="format-card" key={key}>
                      <dt className="label">{FREQUENCY_LABELS[key]} por semana</dt>
                      <dd className="metric">{settings.postingFrequency[key]}</dd>
                    </div>
                  ))}
                </dl>
                <p className="hint">
                  Total: {weeklyTotal(settings.postingFrequency)} conteúdos por semana.
                </p>
              </>
            )}
          </section>
        )}
      </div>
    </main>
  );
}
