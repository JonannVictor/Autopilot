import type { Metadata } from 'next';
import { AuthShell } from '@/components/auth/auth-shell';
import { ResetPasswordForm } from '@/components/auth/reset-password-form';
import { requireUser } from '@/lib/auth/session';

export const metadata: Metadata = { title: 'Nova senha — Autopilot' };

// Reached through the recovery link (/auth/callback or /auth/confirm), which
// signs the user in with a recovery session before redirecting here.
export default async function ResetPasswordPage() {
  const user = await requireUser('/reset-password');

  return (
    <AuthShell title="Criar nova senha" subtitle={user.email ?? undefined}>
      <ResetPasswordForm />
    </AuthShell>
  );
}
