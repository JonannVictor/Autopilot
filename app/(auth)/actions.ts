'use server';

import { redirect } from 'next/navigation';
import { ACCOUNT_EXISTS_MESSAGE, authErrorMessage } from '@/lib/auth/errors';
import type { FormState } from '@/lib/auth/form-state';
import { safeNextPath } from '@/lib/auth/redirect';
import { requireUser } from '@/lib/auth/session';
import { getSiteUrl } from '@/lib/auth/site-url';
import {
  compact,
  normalizeEmail,
  readString,
  validateEmail,
  validateNewPassword,
  validateSignUp,
} from '@/lib/auth/validation';
import { createClient } from '@/lib/supabase/server';

export async function signIn(_prev: FormState<'email' | 'password'>, formData: FormData): Promise<FormState<'email' | 'password'>> {
  const email = normalizeEmail(readString(formData, 'email'));
  const password = readString(formData, 'password');
  const next = safeNextPath(readString(formData, 'next'));

  const fieldErrors = compact({
    email: validateEmail(email),
    password: password ? undefined : 'Informe sua senha.',
  });
  if (Object.keys(fieldErrors).length > 0) return { fieldErrors, values: { email } };

  const supabase = await createClient();
  const { error } = await supabase.auth.signInWithPassword({ email, password });
  if (error) {
    if (error.code !== 'invalid_credentials') console.error('[auth] signIn failed', error.code, error.message);
    return { error: authErrorMessage(error), values: { email } };
  }

  redirect(next);
}

export async function signUp(_prev: FormState<'name' | 'email' | 'password'>, formData: FormData): Promise<FormState<'name' | 'email' | 'password'>> {
  const name = readString(formData, 'name').trim();
  const email = normalizeEmail(readString(formData, 'email'));
  const password = readString(formData, 'password');

  const fieldErrors = validateSignUp({ name, email, password });
  if (Object.keys(fieldErrors).length > 0) return { fieldErrors, values: { name, email } };

  const supabase = await createClient();
  const { data, error } = await supabase.auth.signUp({
    email,
    password,
    options: {
      // Copied into profiles.name by the handle_new_user trigger (display only).
      data: { name },
      emailRedirectTo: `${await getSiteUrl()}/auth/callback?next=/onboarding`,
    },
  });
  if (error) {
    console.error('[auth] signUp failed', error.code, error.message);
    return { error: authErrorMessage(error), values: { name, email } };
  }

  // Email confirmation disabled: the user is already signed in.
  if (data.session) redirect('/onboarding');

  // A confirmed account with this email comes back as a user without identities and no email
  // is sent. Product decision: say so, instead of pretending a link was sent.
  // (An unconfirmed account keeps identities and gets the confirmation email again.)
  if (data.user && data.user.identities?.length === 0) {
    return { error: ACCOUNT_EXISTS_MESSAGE, values: { name, email } };
  }

  return {
    message: `Enviamos um link de confirmação para ${email}. Abra o email para ativar sua conta.`,
  };
}

export async function requestPasswordReset(_prev: FormState<'email'>, formData: FormData): Promise<FormState<'email'>> {
  const email = normalizeEmail(readString(formData, 'email'));
  const emailError = validateEmail(email);
  if (emailError) return { fieldErrors: { email: emailError }, values: { email } };

  const supabase = await createClient();
  const { error } = await supabase.auth.resetPasswordForEmail(email, {
    redirectTo: `${await getSiteUrl()}/auth/callback?next=/reset-password`,
  });
  if (error) {
    console.error('[auth] resetPasswordForEmail failed', error.code, error.message);
    // Only surface errors that say nothing about whether the account exists.
    const safeToShow = ['email_address_invalid', 'email_address_not_authorized'];
    if (error.status === 429 || error.code?.startsWith('over_') || (error.code && safeToShow.includes(error.code))) {
      return { error: authErrorMessage(error), values: { email } };
    }
  }

  return {
    message: 'Se existir uma conta com esse email, você vai receber um link para criar uma nova senha.',
  };
}

export async function updatePassword(_prev: FormState<'password' | 'confirmation'>, formData: FormData): Promise<FormState<'password' | 'confirmation'>> {
  await requireUser('/reset-password');

  const password = readString(formData, 'password');
  const confirmation = readString(formData, 'confirmation');
  const passwordError = validateNewPassword(password, confirmation);
  if (passwordError) return { fieldErrors: { password: passwordError } };

  const supabase = await createClient();
  const { error } = await supabase.auth.updateUser({ password });
  if (error) {
    console.error('[auth] updateUser(password) failed', error.code, error.message);
    return { error: authErrorMessage(error) };
  }

  redirect('/dashboard');
}
