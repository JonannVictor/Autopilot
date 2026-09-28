// Public Supabase configuration. Only NEXT_PUBLIC_* values belong here: this
// module is imported by the browser client. Never read a secret/service key here.

// Direct property access is required so Next.js can inline these at build time.
const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const publishableKey = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;

export function getSupabaseEnv(): { url: string; publishableKey: string } {
  if (!url || !publishableKey) {
    throw new Error(
      'Supabase não configurado: defina NEXT_PUBLIC_SUPABASE_URL e NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY (veja .env.example).',
    );
  }
  return { url, publishableKey };
}
