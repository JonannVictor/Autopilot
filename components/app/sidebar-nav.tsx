'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';

const NAV_ITEMS = [
  { href: '/dashboard', label: 'Dashboard' },
  { href: '/brand', label: 'Minha marca' },
  { href: '/strategy', label: 'Estratégia' },
  { href: '/content', label: 'Conteúdos' },
  { href: '/calendar', label: 'Calendário' },
  { href: '/settings', label: 'Configurações' },
];

export function SidebarNav() {
  const pathname = usePathname();

  return (
    <nav className="nav">
      {NAV_ITEMS.map(({ href, label }) => {
        const active = pathname === href || pathname.startsWith(`${href}/`);
        return (
          <Link key={href} href={href} className={active ? 'active' : undefined} aria-current={active ? 'page' : undefined}>
            {label}
          </Link>
        );
      })}
    </nav>
  );
}
