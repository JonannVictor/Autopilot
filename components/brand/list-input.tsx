'use client';

import { X } from 'lucide-react';
import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import type { ListLimit } from '@/lib/brand/limits';

type ListInputProps = {
  name: string;
  label: string;
  hint?: string;
  initial: string[];
  limit: ListLimit;
  placeholder?: string;
  /** Shortcuts shown as clickable pills (still free text). */
  suggestions?: readonly string[];
  /** Also split pasted/typed text on commas (short terms such as forbidden words). */
  splitOnComma?: boolean;
  error?: string;
  /** Called after the list changes (hidden inputs do not fire input events). */
  onChange?: () => void;
  /** Prefix of the element ids, for pages with two forms sharing field names. */
  idPrefix?: string;
};

const sameItem = (a: string, b: string) => a.toLocaleLowerCase('pt-BR') === b.toLocaleLowerCase('pt-BR');

/**
 * Editable list of short texts, submitted as repeated form fields (`name`).
 * The draft input shares the name, so text typed but not yet added is saved
 * too (the server drops empty values and duplicates).
 */
export function ListInput({
  name,
  label,
  hint,
  initial,
  limit,
  placeholder,
  suggestions,
  splitOnComma,
  error,
  onChange,
  idPrefix = 'field',
}: ListInputProps) {
  const [items, setItems] = useState(initial);
  const [draft, setDraft] = useState('');
  const mounted = useRef(false);
  const id = `${idPrefix}-${name}`;
  const describedBy = error ? `${id}-error` : `${id}-hint`;
  const full = items.length >= limit.items;

  useEffect(() => {
    if (!mounted.current) {
      mounted.current = true;
      return;
    }
    onChange?.();
  }, [items, onChange]);

  function add(raw: string) {
    const parts = raw
      .split(splitOnComma ? /[,\n]/ : /\n/)
      .map((part) => part.trim().replace(/\s+/g, ' ').slice(0, limit.length))
      .filter(Boolean);
    setItems((current) => {
      const next = [...current];
      for (const part of parts) {
        if (next.length >= limit.items) break;
        if (!next.some((item) => sameItem(item, part))) next.push(part);
      }
      return next;
    });
    setDraft('');
  }

  function onKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === 'Enter') {
      event.preventDefault();
      add(draft);
    } else if (event.key === 'Backspace' && !draft && items.length > 0) {
      setItems((current) => current.slice(0, -1));
    }
  }

  const available = suggestions?.filter((suggestion) => !items.some((item) => sameItem(item, suggestion))) ?? [];

  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      {items.length > 0 && (
        <ul className="chips" aria-label={label}>
          {items.map((item) => (
            <li className="chip" key={item}>
              <span>{item}</span>
              <input type="hidden" name={name} value={item} />
              <button
                type="button"
                className="chip-remove"
                aria-label={`Remover ${item}`}
                onClick={() => setItems((current) => current.filter((other) => other !== item))}
              >
                <X size={14} aria-hidden />
              </button>
            </li>
          ))}
        </ul>
      )}
      <div className="chip-input">
        <input
          id={id}
          name={name}
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={onKeyDown}
          maxLength={splitOnComma ? undefined : limit.length}
          placeholder={full ? `Limite de ${limit.items} itens atingido` : placeholder}
          disabled={full}
          aria-invalid={Boolean(error)}
          aria-describedby={describedBy}
        />
        <button type="button" className="btn" onClick={() => add(draft)} disabled={full || !draft.trim()}>
          Adicionar
        </button>
      </div>
      {available.length > 0 && !full && (
        <div className="suggestions">
          {available.map((suggestion) => (
            <button type="button" className="pill suggestion" key={suggestion} onClick={() => add(suggestion)}>
              + {suggestion}
            </button>
          ))}
        </div>
      )}
      {error ? (
        <span id={`${id}-error`} className="field-error">
          {error}
        </span>
      ) : (
        <span id={`${id}-hint`} className="hint">
          {hint ? `${hint} · ` : ''}
          {items.length}/{limit.items}
        </span>
      )}
    </div>
  );
}
