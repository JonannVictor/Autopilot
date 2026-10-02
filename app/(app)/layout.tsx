import Link from 'next/link';
import { Suspense } from 'react';
import { SignOutButton } from '@/components/auth/sign-out-button';
import { LinkPending } from '@/components/app/link-pending';
import { RouteSkeleton } from '@/components/app/route-skeleton';
import { BottomNav, MobileTopbar, SidebarNav } from '@/components/app/sidebar-nav';
import { requireCurrentOrganization } from '@/lib/organization/current';
import { ROLE_LABELS } from '@/lib/organization/roles';

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  // Signed-in user with an organization, or redirect to /login or /onboarding.
  const { organization, role, user } = await requireCurrentOrganization();
  const email = user.email ?? '';

  // Organization, navigation and account: the sidebar on desktop, the drawer on smaller screens.
  const navigation = (
    <>
      <div className="org-card">
        <span className="org-avatar" aria-hidden>
          {organization.name.trim().charAt(0).toUpperCase()}
        </span>
        <div className="org-text">
          <div className="org-name">{organization.name}</div>
          <div className="org-role">{ROLE_LABELS[role]}</div>
        </div>
      </div>
      <SidebarNav />
      <div className="sidebar-footer">
        <span className="user-avatar" aria-hidden>
          {email.charAt(0).toUpperCase()}
        </span>
        <span className="user-email" title={email}>
          {email}
        </span>
        <SignOutButton className="btn ghost small" />
      </div>
    </>
  );

  return (
    <div className="app">
      {/* Shown while a navigation started from a link with <LinkPending /> takes long. */}
      <div className="nav-progress" aria-hidden />
      <aside className="sidebar">
        <Link href="/dashboard" className="brand">
          Auto<span>pilot</span>
          <LinkPending />
        </Link>
        {navigation}
      </aside>
      <div className="app-body">
        <MobileTopbar organizationName={organization.name}>{navigation}</MobileTopbar>
        {/* Opening a URL streams the shell and this skeleton first; moving between
            pages keeps the current page until the next one is ready (no fallback). */}
        <Suspense fallback={<RouteSkeleton />}>{children}</Suspense>
        <BottomNav />
      </div>
    </div>
  );
}
