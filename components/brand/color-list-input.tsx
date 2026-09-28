'use client';

import { Plus, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { BRAND_LIMITS } from '@/lib/brand/limits';
import type { BrandColor } from '@/lib/brand/types';

type Row = BrandColor & { key: number };

const HEX = /^#[0-9a-fA-F]{6}$/;

/** Brand colors, submitted as parallel `color_hex` / `color_name` fields. */
export function ColorListInput({
  initial,
  error,
  onChange,
  idPrefix = 'field',
}: {
  initial: BrandColor[];
  error?: string;
  onChange?: () => void;
  /** Prefix of the element ids, for pages with two forms sharing field names. */
  idPrefix?: string;
}) {
  const labelId = `${idPrefix}-colors-label`;
  const [rows, setRows] = useState<Row[]>(() => initial.map((color, key) => ({ ...color, key })));
  const nextKey = useRef(initial.length);
  const mounted = useRef(false);
  const full = rows.length >= BRAND_LIMITS.colors;

  useEffect(() => {
    if (!mounted.current) {
      mounted.current = true;
      return;
    }
    onChange?.();
  }, [rows, onChange]);

  const update = (key: number, patch: Partial<BrandColor>) =>
    setRows((current) => current.map((row) => (row.key === key ? { ...row, ...patch } : row)));

  return (
    <div className="field">
      <span className="field-label" id={labelId}>
        Cores da marca
      </span>
      {rows.length === 0 && <span className="hint">Nenhuma cor cadastrada.</span>}
      <ul className="color-list" aria-labelledby={labelId}>
        {rows.map((row, index) => (
          <li className="color-row" key={row.key}>
            <input
              type="color"
              className="color-swatch"
              aria-label={`Selecionar cor ${index + 1}`}
              value={HEX.test(row.hex) ? row.hex.toLowerCase() : '#000000'}
              onChange={(event) => update(row.key, { hex: event.target.value.toUpperCase() })}
            />
            <input
              name="color_hex"
              className="mono"
              aria-label={`Código da cor ${index + 1}`}
              value={row.hex}
              maxLength={7}
              onChange={(event) => update(row.key, { hex: event.target.value })}
              aria-invalid={Boolean(error) && !HEX.test(row.hex)}
            />
            <input
              name="color_name"
              aria-label={`Nome da cor ${index + 1}`}
              placeholder="Uso (ex.: primária, fundo)"
              value={row.name}
              maxLength={BRAND_LIMITS.colorName}
              onChange={(event) => update(row.key, { name: event.target.value })}
            />
            <button
              type="button"
              className="btn icon"
              aria-label={`Remover cor ${index + 1}`}
              onClick={() => setRows((current) => current.filter((other) => other.key !== row.key))}
            >
              <X size={16} aria-hidden />
            </button>
          </li>
        ))}
      </ul>
      <div>
        <button
          type="button"
          className="btn"
          disabled={full}
          onClick={() => {
            const key = nextKey.current++;
            setRows((current) => [...current, { key, hex: '#000000', name: '' }]);
          }}
        >
          <Plus size={16} aria-hidden /> Adicionar cor
        </button>
      </div>
      {error ? (
        <span className="field-error">{error}</span>
      ) : (
        <span className="hint">
          Formato #RRGGBB · {rows.length}/{BRAND_LIMITS.colors}
        </span>
      )}
    </div>
  );
}
