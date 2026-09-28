import Link from 'next/link';
import { SignOutButton } from '@/components/auth/sign-out-button';
import { SidebarNav } from '@/components/app/sidebar-nav';
import { requireCurrentOrganization } from '@/lib/organization/current';
import { ROLE_LABELS } from '@/lib/organization/roles';

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  // Signed-in user with an organization, or redirect to /login or /onboarding.
  const { organization, role, user } = await requireCurrentOrganization();

  return (
    <div className="app">
      <aside className="sidebar">
        <Link href="/dashboard" className="brand">
          Auto<span>pilot</span>
        </Link>
        <div className="org-card">
          <div className="org-name">{organization.name}</div>
          <div className="org-role">{ROLE_LABELS[role]}</div>
        </div>
        <SidebarNav />
        <div className="sidebar-footer">
          <span>{user.email}</span>
          <SignOutButton />
        </div>
      </aside>
      {children}
    </div>
  );
}
