import type { Metadata } from 'next';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { SignOutButton } from '@/components/auth/sign-out-button';
import { OrganizationForm } from '@/components/onboarding/organization-form';
import { requireUser } from '@/lib/auth/session';
import { getCurrentOrganization } from '@/lib/organization/current';

export const metadata: Metadata = { title: 'Criar organização — Autopilot' };

export default async function OnboardingPage() {
  const user = await requireUser('/onboarding');
  if (await getCurrentOrganization()) redirect('/dashboard');

  return (
    <main className="main wizard">
      <div className="wizard-head">
        <Link href="/" className="brand" style={{ padding: '0 0 18px' }}>
          Auto<span>pilot</span>
        </Link>
        <div className="eyebrow">PRIMEIRO ACESSO</div>
        <h1 className="title">Crie a organização da sua empresa</h1>
        <div className="sub">
          Esses dados são o ponto de partida do Autopilot. Você será o proprietário da organização.
        </div>
      </div>
      <OrganizationForm />
      <div className="auth-links">
        <span>Conectado como {user.email}</span>
        <SignOutButton className="btn ghost" />
      </div>
    </main>
  );
}
