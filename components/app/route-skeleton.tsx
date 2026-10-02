'use client';

import { usePathname } from 'next/navigation';
import { PageHeader } from '@/components/ui/page-header';

/**
 * Skeleton of the page being loaded, for the <Suspense> around the pages in
 * app/(app)/layout.tsx. It only shows while a page is first streamed by the
 * server (opening or reloading a URL): moving between pages is a transition,
 * which keeps the current page on screen until the next one is ready (see
 * LinkPending) instead of flashing this for at least 300 ms.
 */
export function RouteSkeleton() {
  const pathname = usePathname();
  const route = Object.keys(SKELETONS).find((path) => pathname === path || pathname.startsWith(`${path}/`));
  const { eyebrow, title, description, blocks } = SKELETONS[route ?? '/dashboard'];
  return (
    <main className="main" aria-busy="true">
      <PageHeader eyebrow={eyebrow} title={title} description={description} />
      <div className="page-stack">{blocks}</div>
    </main>
  );
}

const block = (height: number, key?: number) => <div className="skeleton" style={{ height }} key={key} />;

const SKELETONS: Record<string, { eyebrow: string; title: string; description: string; blocks: React.ReactNode }> = {
  '/dashboard': {
    eyebrow: 'Autopilot Brain',
    title: 'Dashboard',
    description: 'Carregando o painel…',
    blocks: (
      <>
        <div className="stat-grid">{[0, 1, 2, 3].map((i) => block(116, i))}</div>
        {block(360)}
      </>
    ),
  },
  '/brand': {
    eyebrow: 'Brand Brain',
    title: 'Minha marca',
    description: 'Carregando o Brand Brain…',
    blocks: [150, 120, 320].map(block),
  },
  '/strategy': {
    eyebrow: 'Strategy Engine',
    title: 'Estratégia',
    description: 'Carregando a estratégia…',
    blocks: [96, 520].map(block),
  },
  '/content': {
    eyebrow: 'Content Engine',
    title: 'Conteúdos',
    description: 'Carregando os conteúdos…',
    blocks: [240, 96, 150, 150, 150].map(block),
  },
  '/calendar': {
    eyebrow: 'Content Planner',
    title: 'Calendário',
    description: 'Carregando o calendário…',
    blocks: [64, 620].map(block),
  },
  '/settings': {
    eyebrow: 'Autopilot',
    title: 'Configurações',
    description: 'Carregando as configurações…',
    blocks: [420].map(block),
  },
};
