import { PageHeader } from '@/components/ui/page-header';

export default function ContentLoading() {
  return (
    <main className="main" aria-busy="true">
      <PageHeader eyebrow="Content Engine" title="Conteúdos" description="Carregando os conteúdos…" />
      <div className="page-stack">
        <div className="skeleton" style={{ height: 240 }} />
        <div className="skeleton" style={{ height: 96 }} />
        {[0, 1, 2].map((i) => (
          <div className="skeleton" style={{ height: 150 }} key={i} />
        ))}
      </div>
    </main>
  );
}
