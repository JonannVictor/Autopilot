import type { BrandContext } from '@/lib/ai/types';
import type { Organization } from '@/lib/organization/repository';

/**
 * Brand context for the (still deterministic) AI engine, built from the
 * current organization. Fields the onboarding does not collect yet stay empty
 * until the Brand Brain is persisted (brand_profiles).
 */
export function brandContextFromOrganization(
  organization: Pick<Organization, 'name' | 'segment' | 'city' | 'description'>,
): BrandContext {
  return {
    companyName: organization.name,
    segment: organization.segment ?? '',
    city: organization.city ?? '',
    description: organization.description ?? '',
    services: [],
    audience: '',
    objective: 'fortalecer a presença digital e gerar oportunidades',
    tone: '',
    colors: [],
  };
}
