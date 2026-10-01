import { PageHeader } from '@/components/ui/page-header';

export default function BrandLoading() {
  return (
    <main className="main" aria-busy="true">
      <PageHeader eyebrow="Brand Brain" title="Minha marca" description="Carregando o Brand Brain…" />
      <div className="page-stack">
        <div className="skeleton" style={{ height: 150 }} />
        <div className="skeleton" style={{ height: 120 }} />
        <div className="skeleton" style={{ height: 320 }} />
      </div>
    </main>
  );
}
