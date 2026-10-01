import { Database } from 'lucide-react';
import { BrandAutofill } from '@/components/brand/brand-autofill';
import { BrandBrainForm } from '@/components/brand/brand-brain-form';
import { ServicesPanel } from '@/components/brand/services-panel';
import { PageHeader } from '@/components/ui/page-header';
import { GAP_LABELS } from '@/lib/brand/context';
import { ensureBrandProfile, getBrandProfile, listServices, toBrandProfile } from '@/lib/brand/repository';
import { getBrandContext } from '@/lib/brand/server';
import { requireCurrentOrganization } from '@/lib/organization/current';
import { canEditBrand } from '@/lib/organization/roles';
import { createClient } from '@/lib/supabase/server';

export default async function BrandPage() {
  // Organization and role come from the server-side membership, never from the URL.
  const { organization, role } = await requireCurrentOrganization();
  const canEdit = canEditBrand(role);
  const supabase = await createClient();

  const [profileRow, services, context] = await Promise.all([
    // Owners/admins get the brand profile created if it is missing; members only read.
    canEdit ? ensureBrandProfile(supabase, organization.id) : getBrandProfile(supabase, organization.id),
    listServices(supabase, organization.id),
    getBrandContext(),
  ]);
  const { score, missing } = context.completeness;
  const { brand } = context;

  const manual = (
    <>
      <BrandBrainForm
        version={`${organization.updated_at}|${profileRow?.updated_at ?? ''}`}
        canEdit={canEdit}
        organization={{
          name: organization.name,
          segment: organization.segment ?? '',
          city: organization.city ?? '',
          description: organization.description ?? '',
        }}
        profile={toBrandProfile(profileRow)}
      />

      <ServicesPanel services={services} canEdit={canEdit} />

      <details className="card disclosure context-preview">
        <summary>
          <Database size={16} aria-hidden /> Contexto estruturado para a IA
        </summary>
        <p className="hint">
          Exatamente o que os módulos de estratégia e conteúdo vão receber desta organização. Só dados cadastrados aqui;
          nada é inventado.
        </p>
        <pre>{JSON.stringify(context, null, 2)}</pre>
      </details>
    </>
  );

  return (
    <main className="main">
      <PageHeader eyebrow="Brand Brain" title="Minha marca" description="O contexto que a IA usa antes de tomar decisões." />

      <div className="page-stack brand-page">
        <section className="card brand-overview" aria-label="Resumo do Brand Brain">
          <div className="completeness">
            <div className="completeness-head">
              <span className="label">Brand Brain preenchido</span>
              <strong>{score}%</strong>
            </div>
            <div className="progress" role="progressbar" aria-valuenow={score} aria-valuemin={0} aria-valuemax={100} aria-label="Brand Brain preenchido">
              <span style={{ width: `${score}%` }} />
            </div>
            {missing.length > 0 ? (
              <div className="completeness-missing">
                <span className="hint">Falta:</span>
                {missing.map((gap) => (
                  <span className="pill" key={gap}>
                    {GAP_LABELS[gap]}
                  </span>
                ))}
              </div>
            ) : (
              <p className="hint">Tudo o que a IA precisa está cadastrado.</p>
            )}
          </div>

          <dl className="brand-facts">
            <div>
              <dt>Empresa</dt>
              <dd>
                {organization.name}
                {(organization.segment || organization.city) && (
                  <span className="hint"> · {[organization.segment, organization.city].filter(Boolean).join(' · ')}</span>
                )}
              </dd>
            </div>
            <div className="fact-secondary">
              <dt>Público</dt>
              <dd className="clamp-2">{brand.audience || <span className="hint">Não informado</span>}</dd>
            </div>
            <div className="fact-secondary">
              <dt>Tom de voz</dt>
              <dd className="clamp-2">{brand.toneOfVoice || <span className="hint">Não informado</span>}</dd>
            </div>
            <div>
              <dt>Identidade visual</dt>
              <dd>
                {brand.visualIdentity.colors.length > 0 ? (
                  <span className="swatches">
                    {brand.visualIdentity.colors.map((color) => (
                      <span key={`${color.hex}${color.name}`} className="swatch-lg" style={{ background: color.hex }} title={`${color.name || 'Cor'} · ${color.hex}`} />
                    ))}
                  </span>
                ) : (
                  <span className="hint">Sem cores</span>
                )}
              </dd>
            </div>
            <div>
              <dt>Serviços ativos</dt>
              <dd>{context.services.length}</dd>
            </div>
            <div>
              <dt>Objetivo principal</dt>
              <dd className="clamp-2">{brand.objectives[0] || <span className="hint">Não informado</span>}</dd>
            </div>
          </dl>
        </section>

        {!canEdit && (
          <div className="alert info" role="note">
            Você pode consultar o Brand Brain, mas somente proprietários e administradores podem alterá-lo.
          </div>
        )}

        {canEdit ? (
          // "Preencher com IA" first; the manual Brand Brain stays available underneath.
          <BrandAutofill>{manual}</BrandAutofill>
        ) : (
          manual
        )}
      </div>
    </main>
  );
}
