import type { OrgRole } from '@/types/domain';

export const ROLE_LABELS: Record<OrgRole, string> = {
  owner: 'Proprietário',
  admin: 'Administrador',
  member: 'Membro',
};

/**
 * Who may change the Brand Brain (organization details, brand profile, services).
 * Mirrors the RLS policies of migrations 0001/0002, which remain the final check.
 */
export function canEditBrand(role: OrgRole): boolean {
  return role === 'owner' || role === 'admin';
}

/**
 * Who may generate, edit and activate the content strategy. Mirrors the RLS
 * policies of migration 0013 (members only read strategies).
 */
export function canManageStrategy(role: OrgRole): boolean {
  return role === 'owner' || role === 'admin';
}

/**
 * Who may change the organization settings (weekly frequency). Mirrors the RLS
 * policies of migration 0004 (members only read settings).
 */
export function canManageSettings(role: OrgRole): boolean {
  return role === 'owner' || role === 'admin';
}

/**
 * Who may generate, edit, regenerate, reschedule and delete content drafts.
 * Drafts are working state: every member works on them (RLS of migration 0007).
 */
export function canWorkOnContentDrafts(role: OrgRole): boolean {
  return role === 'owner' || role === 'admin' || role === 'member';
}

/**
 * Who may approve content and reopen approved content for review. Mirrors the
 * RLS of migration 0007 (members only work in draft/review).
 */
export function canApproveContent(role: OrgRole): boolean {
  return role === 'owner' || role === 'admin';
}

/**
 * Who may connect, verify and disconnect social accounts (owner/admin). Every
 * member sees the connection status (RLS of migration 0019).
 */
export function canManageSocialAccounts(role: OrgRole): boolean {
  return role === 'owner' || role === 'admin';
}

/**
 * Who may publish approved content now (owner/admin). Publishing is a decision
 * like approving; members follow the status.
 */
export function canPublish(role: OrgRole): boolean {
  return role === 'owner' || role === 'admin';
}
