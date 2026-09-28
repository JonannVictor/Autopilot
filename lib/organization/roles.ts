import type { OrgRole } from '@/types/domain';

export const ROLE_LABELS: Record<OrgRole, string> = {
  owner: 'Proprietário',
  admin: 'Administrador',
  member: 'Membro',
};
