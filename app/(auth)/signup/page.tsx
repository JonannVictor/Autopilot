import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { AuthShell } from '@/components/auth/auth-shell';
import { SignUpForm } from '@/components/auth/signup-form';
import { getSessionUser } from '@/lib/auth/session';

export const metadata: Metadata = { title: 'Criar conta — Autopilot' };

export default async function SignUpPage() {
  if (await getSessionUser()) redirect('/dashboard');

  return (
    <AuthShell title="Criar conta" subtitle="Comece a colocar o marketing da sua empresa no automático.">
      <SignUpForm />
    </AuthShell>
  );
}
