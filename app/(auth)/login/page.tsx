import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { AuthShell } from '@/components/auth/auth-shell';
import { LoginForm } from '@/components/auth/login-form';
import { LOGIN_ERROR_MESSAGES, LOGIN_NOTICE_MESSAGES } from '@/lib/auth/errors';
import { safeNextPath } from '@/lib/auth/redirect';
import { getSessionUser } from '@/lib/auth/session';

export const metadata: Metadata = { title: 'Entrar — Autopilot' };

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

export default async function LoginPage({ searchParams }: { searchParams: SearchParams }) {
  const params = await searchParams;
  const next = safeNextPath(params.next);

  if (await getSessionUser()) redirect(next);

  const errorCode = typeof params.error === 'string' ? params.error : undefined;
  const notice = errorCode ? LOGIN_ERROR_MESSAGES[errorCode] : undefined;
  const successCode = typeof params.notice === 'string' ? params.notice : undefined;
  const success = successCode ? LOGIN_NOTICE_MESSAGES[successCode] : undefined;

  return (
    <AuthShell title="Entrar" subtitle="Acesse o Autopilot da sua empresa.">
      <LoginForm next={next} notice={notice} success={success} />
    </AuthShell>
  );
}
