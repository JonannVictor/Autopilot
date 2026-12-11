'use client';

import { BrainCircuit, CalendarDays, ChartLine, Layers, LayoutDashboard, Menu, Settings, Target, X, type LucideIcon } from 'lucide-react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useEffect, useRef, type MouseEvent, type ReactNode } from 'react';
import { LinkPending } from './link-pending';

type NavItem = { href: string; label: string; short: string; icon: LucideIcon };

const NAV_GROUPS: { label: string; items: NavItem[] }[] = [
  { label: 'Visão geral', items: [{ href: '/dashboard', label: 'Dashboard', short: 'Início', icon: LayoutDashboard }] },
  {
    label: 'Marketing',
    items: [
      { href: '/brand', label: 'Minha marca', short: 'Marca', icon: BrainCircuit },
      { href: '/strategy', label: 'Estratégia', short: 'Estratégia', icon: Target },
      { href: '/content', label: 'Conteúdos', short: 'Conteúdos', icon: Layers },
      { href: '/calendar', label: 'Calendário', short: 'Calendário', icon: CalendarDays },
      { href: '/insights', label: 'Insights', short: 'Insights', icon: ChartLine },
    ],
  },
  { label: 'Organização', items: [{ href: '/settings', label: 'Configurações', short: 'Ajustes', icon: Settings }] },
];

/** The five sections of the phone tab bar; settings stay in the menu. */
const TAB_ITEMS = NAV_GROUPS.flatMap((group) => group.items).filter((item) => item.href !== '/settings' && item.href !== '/insights');

function useIsActive() {
  const pathname = usePathname();
  return (href: string) => pathname === href || pathname.startsWith(`${href}/`);
}

export function SidebarNav() {
  const isActive = useIsActive();
  return (
    <nav className="nav" aria-label="Navegação principal">
      {NAV_GROUPS.map((group) => (
        <div className="nav-group" key={group.label}>
          <div className="nav-label">{group.label}</div>
          {group.items.map(({ href, label, icon: Icon }) => {
            const active = isActive(href);
            return (
              <Link key={href} href={href} className={active ? 'active' : undefined} aria-current={active ? 'page' : undefined}>
                <Icon size={16} aria-hidden /> {label}
                <LinkPending />
              </Link>
            );
          })}
        </div>
      ))}
    </nav>
  );
}

/** Phones: the main sections within thumb reach. */
export function BottomNav() {
  const isActive = useIsActive();
  return (
    <nav className="bottom-nav" aria-label="Seções">
      {TAB_ITEMS.map(({ href, short, icon: Icon }) => {
        const active = isActive(href);
        return (
          <Link key={href} href={href} className={active ? 'active' : undefined} aria-current={active ? 'page' : undefined}>
            <Icon size={20} aria-hidden />
            <span>{short}</span>
            <LinkPending />
          </Link>
        );
      })}
    </nav>
  );
}

/**
 * Tablets and phones: a top bar with the organization and a menu button that
 * opens the full navigation (children) in a drawer. A native <dialog> gives
 * focus trapping and Esc for free; the drawer closes after any navigation.
 */
export function MobileTopbar({ organizationName, children }: { organizationName: string; children: ReactNode }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const pathname = usePathname();

  useEffect(() => {
    dialog.current?.close();
  }, [pathname]);

  function onDrawerClick(event: MouseEvent<HTMLDialogElement>) {
    // A click on the backdrop (the dialog itself) or on a link closes the drawer.
    if (event.target === event.currentTarget || (event.target as HTMLElement).closest('a')) dialog.current?.close();
  }

  return (
    <>
      <header className="topbar">
        <Link href="/dashboard" className="brand">
          Auto<span>pilot</span>
          <LinkPending />
        </Link>
        <span className="topbar-org" title={organizationName}>
          {organizationName}
        </span>
        <button type="button" className="btn ghost icon" aria-label="Abrir menu" aria-haspopup="dialog" onClick={() => dialog.current?.showModal()}>
          <Menu size={20} aria-hidden />
        </button>
      </header>
      <dialog ref={dialog} className="nav-drawer" aria-label="Menu" onClick={onDrawerClick}>
        <div className="nav-drawer-panel">
          <div className="nav-drawer-head">
            <span className="brand">
              Auto<span>pilot</span>
            </span>
            <button type="button" className="btn ghost icon" aria-label="Fechar menu" onClick={() => dialog.current?.close()}>
              <X size={20} aria-hidden />
            </button>
          </div>
          {children}
        </div>
      </dialog>
    </>
  );
}
