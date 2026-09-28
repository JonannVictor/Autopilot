import { BrandAutofill } from '@/components/brand/brand-autofill';
import { BrandBrainForm } from '@/components/brand/brand-brain-form';
import { ServicesPanel } from '@/components/brand/services-panel';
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

      <details className="card context-preview">
        <summary>Contexto estruturado para a IA</summary>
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
      <div className="top">
        <div>
          <div className="eyebrow">BRAND BRAIN</div>
          <h1 className="title">Minha marca</h1>
          <div className="sub">O contexto que a IA usa antes de tomar decisões.</div>
        </div>
      </div>

      <div className="brand-page">
        <div className="card completeness">
          <div className="completeness-head">
            <span className="label">Brand Brain preenchido</span>
            <strong>{score}%</strong>
          </div>
          <div className="progress" role="progressbar" aria-valuenow={score} aria-valuemin={0} aria-valuemax={100}>
            <span style={{ width: `${score}%` }} />
          </div>
          {missing.length > 0 && (
            <div className="completeness-missing">
              <span className="label">Falta:</span>
              {missing.map((gap) => (
                <span className="pill" key={gap}>
                  {GAP_LABELS[gap]}
                </span>
              ))}
            </div>
          )}
        </div>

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
