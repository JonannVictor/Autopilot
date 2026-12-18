'use client';

import { Pencil, Plus, Power, Trash2 } from 'lucide-react';
import { useActionState, useEffect, useRef, useState } from 'react';
import {
  createServiceAction,
  deleteServiceAction,
  setServiceActiveAction,
  updateServiceAction,
} from '@/app/(app)/brand/actions';
import { Field, FormAlert } from '@/components/auth/form-parts';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { initialFormState, type FormState } from '@/lib/auth/form-state';
import { BRAND_LIMITS } from '@/lib/brand/limits';
import type { Service } from '@/lib/brand/types';
import type { ServiceField } from '@/lib/brand/validation';
import { useSubmitWithoutReset } from './use-submit';

type ServiceAction = (state: FormState<ServiceField>, formData: FormData) => Promise<FormState<ServiceField>>;

const currency = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' });

/** 1500.5 → "1500,50" (what the price input accepts back). */
function priceInputValue(price: number | null): string {
  return price === null ? '' : price.toFixed(2).replace('.', ',');
}

export function ServicesPanel({ services, canEdit }: { services: Service[]; canEdit: boolean }) {
  const activeCount = services.filter((service) => service.active).length;

  return (
    <section className="card form-section split services" aria-labelledby="services-title">
      <div className="form-section-head">
        <h2 id="services-title">Serviços</h2>
        <p className="hint">
          O que a empresa vende. A IA só usa os serviços <strong>ativos</strong> e nunca inventa outros.
          {services.length > 0 && ` ${activeCount} de ${services.length} ativos.`}
        </p>
      </div>

      <div className="form-section-body">
        {services.length === 0 ? (
          <div className="empty">
            Nenhum serviço cadastrado ainda.
            {canEdit ? ' Adicione o primeiro abaixo.' : ' Um proprietário ou administrador pode cadastrá-los.'}
          </div>
        ) : (
          <ul className="service-list">
            {services.map((service) => (
              <ServiceItem key={service.id} service={service} canEdit={canEdit} />
            ))}
          </ul>
        )}

        {canEdit && (
          <ServiceEditor
            action={createServiceAction}
            summary={
              <>
                <Plus size={16} aria-hidden /> Novo serviço
              </>
            }
            summaryClassName="btn primary"
            formId="service-create-form"
            submitLabel="Criar serviço"
          />
        )}
      </div>
    </section>
  );
}

function ServiceItem({ service, canEdit }: { service: Service; canEdit: boolean }) {
  return (
    <li className={`service-item${service.active ? '' : ' inactive'}`}>
      <div className="service-main">
        <div className="service-title">
          <strong>{service.name}</strong>
          <span className={`badge ${service.active ? 'on' : 'off'}`}>{service.active ? 'Ativo' : 'Inativo'}</span>
        </div>
        <div className="service-price">{service.price === null ? 'Preço não informado' : currency.format(service.price)}</div>
        {service.description && <p className="service-description">{service.description}</p>}
      </div>
      {canEdit && (
        <div className="service-actions">
          <ServiceEditor
            action={updateServiceAction}
            service={service}
            summary={
              <>
                <Pencil size={14} aria-hidden /> Editar
              </>
            }
            summaryClassName="btn small"
            formId={`service-edit-${service.id}`}
            submitLabel="Salvar serviço"
          />
          <div className="service-buttons">
            <ServiceStatusButton service={service} />
            <ServiceDeleteButton service={service} />
          </div>
        </div>
      )}
    </li>
  );
}

/** Create (no `service`) or edit form inside a <details>, so it also works without JS. */
function ServiceEditor({
  action,
  service,
  summary,
  summaryClassName,
  formId,
  submitLabel,
}: {
  action: ServiceAction;
  service?: Service;
  summary: React.ReactNode;
  summaryClassName: string;
  formId: string;
  submitLabel: string;
}) {
  const [state, dispatch, pending] = useActionState(action, initialFormState);
  const onSubmit = useSubmitWithoutReset(dispatch);
  const details = useRef<HTMLDetailsElement>(null);
  const [formKey, setFormKey] = useState(0);
  const errors = state.fieldErrors ?? {};

  // Saved: the next edit starts from the saved values (new form key)...
  const [handledState, setHandledState] = useState(state);
  if (state !== handledState) {
    setHandledState(state);
    if (state.message) setFormKey((key) => key + 1);
  }
  // ...and the editor closes.
  useEffect(() => {
    if (state.message && details.current) details.current.open = false;
  }, [state]);

  return (
    <div className="service-editor">
      <details ref={details}>
        <summary className={summaryClassName}>{summary}</summary>
        {/* Remount on save/cancel and whenever the saved service changes (e.g. toggled elsewhere). */}
        <form
          key={`${formKey}:${JSON.stringify(service ?? null)}`}
          id={formId}
          action={dispatch}
          onSubmit={onSubmit}
          className="service-form"
          noValidate
        >
          {service && <input type="hidden" name="id" value={service.id} />}
          {state.error && <FormAlert state={{ error: state.error }} />}
          <Field
            name="name"
            label="Nome do serviço"
            required
            maxLength={BRAND_LIMITS.serviceName}
            defaultValue={service?.name}
            error={errors.name}
          />
          <Field
            name="price"
            label="Preço (opcional)"
            inputMode="decimal"
            placeholder="Ex.: 1.500,00 — deixe vazio se não se aplica"
            maxLength={20}
            defaultValue={priceInputValue(service?.price ?? null)}
            error={errors.price}
          />
          <Field
            name="description"
            label="Descrição (opcional)"
            multiline
            maxLength={BRAND_LIMITS.serviceDescription}
            defaultValue={service?.description ?? ''}
            error={errors.description}
          />
          <label className="checkbox">
            <input type="checkbox" name="active" defaultChecked={service?.active ?? true} /> Ativo (a IA pode divulgar)
          </label>
          <div className="cta">
            <button className="btn primary" disabled={pending}>
              {pending ? 'Salvando…' : submitLabel}
            </button>
            <button
              type="button"
              className="btn ghost"
              onClick={() => {
                if (details.current) details.current.open = false;
                setFormKey((key) => key + 1);
              }}
            >
              Cancelar
            </button>
          </div>
        </form>
      </details>
      {state.message && (
        <span className="saved-note" role="status">
          ✓ {state.message}
        </span>
      )}
    </div>
  );
}

function ServiceStatusButton({ service }: { service: Service }) {
  const [state, dispatch, pending] = useActionState(setServiceActiveAction, initialFormState);
  return (
    <form id={`service-toggle-${service.id}`} action={dispatch}>
      <input type="hidden" name="id" value={service.id} />
      <input type="hidden" name="active" value={String(!service.active)} />
      <button className="btn small" disabled={pending}>
        <Power size={14} aria-hidden /> {pending ? '…' : service.active ? 'Desativar' : 'Ativar'}
      </button>
      {state.error && <span className="field-error">{state.error}</span>}
    </form>
  );
}

function ServiceDeleteButton({ service }: { service: Service }) {
  const [state, dispatch, pending] = useActionState(deleteServiceAction, initialFormState);
  const [confirming, setConfirming] = useState(false);
  const form = useRef<HTMLFormElement | null>(null);
  const confirmed = useRef(false);
  return (
    <>
      <form
        id={`service-delete-${service.id}`}
        ref={form}
        action={dispatch}
        onSubmit={(event) => {
          if (!confirmed.current) {
            event.preventDefault();
            setConfirming(true);
          }
          confirmed.current = false;
        }}
      >
        <input type="hidden" name="id" value={service.id} />
        <button className="btn small danger" disabled={pending}>
          <Trash2 size={14} aria-hidden /> {pending ? 'Excluindo…' : 'Excluir'}
        </button>
        {state.error && <span className="field-error">{state.error}</span>}
      </form>
      <ConfirmDialog
        open={confirming}
        title={`Excluir o serviço "${service.name}"?`}
        message="Esta ação não pode ser desfeita."
        confirmLabel="Excluir"
        tone="danger"
        pending={pending}
        onCancel={() => setConfirming(false)}
        onConfirm={() => {
          setConfirming(false);
          confirmed.current = true;
          form.current?.requestSubmit();
        }}
      />
    </>
  );
}
