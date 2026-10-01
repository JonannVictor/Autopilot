import { PageHeader } from '@/components/ui/page-header';

export default function StrategyLoading() {
  return (
    <main className="main" aria-busy="true">
      <PageHeader eyebrow="Strategy Engine" title="Estratégia" description="Carregando a estratégia…" />
      <div className="page-stack">
        <div className="skeleton" style={{ height: 96 }} />
        <div className="skeleton" style={{ height: 520 }} />
      </div>
    </main>
  );
}
