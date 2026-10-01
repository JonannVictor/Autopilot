import { PageHeader } from '@/components/ui/page-header';

export default function CalendarLoading() {
  return (
    <main className="main" aria-busy="true">
      <PageHeader eyebrow="Content Planner" title="Calendário" description="Carregando o calendário…" />
      <div className="page-stack">
        <div className="skeleton" style={{ height: 64 }} />
        <div className="skeleton" style={{ height: 620 }} />
      </div>
    </main>
  );
}
