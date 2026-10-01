import { Check } from 'lucide-react';

const STEPS = ['Analisar', 'Sugestões', 'Revisar', 'Aprovar e salvar'];

/** Where the user is in "Preencher com IA" (-1: not started, the steps only explain the flow). */
export function FlowSteps({ current }: { current: number }) {
  return (
    <ol className="flow-steps" aria-label="Etapas do preenchimento com IA">
      {STEPS.map((label, index) => {
        const state = current < 0 ? 'todo' : index < current ? 'done' : index === current ? 'active' : 'todo';
        return (
          <li key={label} className={`flow-step ${state}`} aria-current={state === 'active' ? 'step' : undefined}>
            <span className="flow-step-mark" aria-hidden>
              {state === 'done' ? <Check size={12} /> : index + 1}
            </span>
            {label}
          </li>
        );
      })}
    </ol>
  );
}
