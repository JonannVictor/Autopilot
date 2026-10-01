import { PageHeader } from '@/components/ui/page-header';

export default function DashboardLoading() {
  return (
    <main className="main" aria-busy="true">
      <PageHeader eyebrow="Autopilot Brain" title="Dashboard" description="Carregando o painel…" />
      <div className="page-stack">
        <div className="stat-grid">
          {[0, 1, 2, 3].map((i) => (
            <div className="skeleton" style={{ height: 116 }} key={i} />
          ))}
        </div>
        <div className="skeleton" style={{ height: 360 }} />
      </div>
    </main>
  );
}
