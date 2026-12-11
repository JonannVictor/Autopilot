import { describe, expect, it } from 'vitest';
import { parseContentIdForm } from '@/lib/content/validation';

const CONTENT_ID = '550e8400-e29b-41d4-a716-446655440000';

describe('parseContentIdForm field contract', () => {
  it('accepts a valid UUID sent as content_id', () => {
    const formData = new FormData();
    formData.set('content_id', CONTENT_ID);

    expect(parseContentIdForm(formData)).toEqual({ ok: true, data: CONTENT_ID });
  });

  it('rejects the legacy wrong field name id', () => {
    const formData = new FormData();
    formData.set('id', CONTENT_ID);

    expect(parseContentIdForm(formData)).toEqual({
      ok: false,
      fieldErrors: { id: 'Conteúdo inválido.' },
    });
  });
});
