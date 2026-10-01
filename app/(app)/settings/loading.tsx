import { PageHeader } from '@/components/ui/page-header';

export default function SettingsLoading() {
  return (
    <main className="main" aria-busy="true">
      <PageHeader eyebrow="Autopilot" title="Configurações" description="Carregando as configurações…" />
      <div className="page-stack">
        <div className="skeleton" style={{ height: 420 }} />
      </div>
    </main>
  );
}
