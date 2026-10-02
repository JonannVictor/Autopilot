// GET /api/publishing/<id> — the state of one publication, polled by the
// /content card while it runs. Read as the user (RLS): another organization's
// id answers 404. Only the view goes out (status, stage, account name,
// permalink, our own error message): never a token, a container or a URL of
// the image.

import { NextResponse } from 'next/server';
import { z } from 'zod';
import { getCurrentOrganization } from '@/lib/organization/current';
import { getPublication } from '@/lib/publishing/repository';
import { publicationView } from '@/lib/publishing/validation';
import { createClient } from '@/lib/supabase/server';

const NO_STORE = { 'cache-control': 'private, no-store' };

export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const current = await getCurrentOrganization();
  if (!current) return NextResponse.json({ message: 'Crie ou selecione uma organização primeiro.' }, { status: 409, headers: NO_STORE });

  const id = z.uuid().safeParse((await params).id);
  if (!id.success) return NextResponse.json({ message: 'Publicação inválida.' }, { status: 400, headers: NO_STORE });

  try {
    const publication = await getPublication(await createClient(), current.organization.id, id.data);
    if (!publication) return NextResponse.json({ message: 'Publicação não encontrada.' }, { status: 404, headers: NO_STORE });
    return NextResponse.json({ publication: publicationView(publication) }, { headers: NO_STORE });
  } catch (error) {
    console.error('[publishing] status failed', error);
    return NextResponse.json({ message: 'Não foi possível consultar a publicação agora.' }, { status: 500, headers: NO_STORE });
  }
}
