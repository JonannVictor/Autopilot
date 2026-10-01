// GET /api/content/<id>/history — the history of one piece, read when its
// card's "Histórico" is opened on /content (the list only carries how many
// records there are). Every member sees it, like the page. The id is only used
// together with the organization resolved on the server; RLS is the final
// check, so another organization's id answers an empty history.

import { NextResponse } from 'next/server';
import { z } from 'zod';
import { loadContentItemHistory } from '@/lib/content/repository';
import { getCurrentOrganization } from '@/lib/organization/current';
import { createClient } from '@/lib/supabase/server';

const NO_STORE = { 'cache-control': 'private, no-store' };

export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const current = await getCurrentOrganization();
  if (!current) return NextResponse.json({ message: 'Crie ou selecione uma organização primeiro.' }, { status: 409, headers: NO_STORE });

  const id = z.uuid().safeParse((await params).id);
  if (!id.success) return NextResponse.json({ message: 'Conteúdo inválido.' }, { status: 400, headers: NO_STORE });

  try {
    const history = await loadContentItemHistory(await createClient(), current.organization.id, id.data);
    return NextResponse.json(history, { headers: NO_STORE });
  } catch (error) {
    console.error('[content] history failed', error);
    return NextResponse.json({ message: 'Não foi possível carregar o histórico agora.' }, { status: 500, headers: NO_STORE });
  }
}
