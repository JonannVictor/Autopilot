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
