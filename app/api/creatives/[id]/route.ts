// GET /api/creatives/<id> — the state of one creative version, polled by the
// /content card while it is generating. Read as the user (RLS): another
// organization's id answers 404. A version left "generating" by a stopped
// function is failed here ("timeout"), so the card can offer a new attempt.

import { NextResponse } from 'next/server';
import { z } from 'zod';
import { creativeErrorMessage } from '@/lib/creative/errors';
import { expireStaleGenerations, getCreative, isStaleGeneration } from '@/lib/creative/repository';
import { getCurrentOrganization } from '@/lib/organization/current';
import { createAdminClient } from '@/lib/supabase/admin';
import { createClient } from '@/lib/supabase/server';

const NO_STORE = { 'cache-control': 'private, no-store' };

export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const current = await getCurrentOrganization();
  if (!current) return NextResponse.json({ message: 'Crie ou selecione uma organização primeiro.' }, { status: 409, headers: NO_STORE });

  const id = z.uuid().safeParse((await params).id);
  if (!id.success) return NextResponse.json({ message: 'Criativo inválido.' }, { status: 400, headers: NO_STORE });

  try {
    const creative = await getCreative(await createClient(), current.organization.id, id.data);
    if (!creative) return NextResponse.json({ message: 'Criativo não encontrado.' }, { status: 404, headers: NO_STORE });

    let { status, errorCode } = creative;
    if (isStaleGeneration(creative)) {
      const admin = createAdminClient();
      if (admin) await expireStaleGenerations(admin, creative.organizationId, creative.contentId);
      status = 'failed';
      errorCode = 'timeout';
    }
    return NextResponse.json(
      { id: creative.id, contentId: creative.contentId, version: creative.version, status, errorCode, message: status === 'failed' ? creativeErrorMessage(errorCode) : null },
      { headers: NO_STORE },
    );
  } catch (error) {
    console.error('[creative] status failed', error);
    return NextResponse.json({ message: 'Não foi possível consultar o criativo agora.' }, { status: 500, headers: NO_STORE });
  }
}
