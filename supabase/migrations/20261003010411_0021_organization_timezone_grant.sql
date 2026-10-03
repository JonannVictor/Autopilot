-- =============================================================================
-- 0021 — Owners/admins can change the organization's time zone
--
-- 0004 grants UPDATE on organization_settings column by column
-- (autonomy_level, posting_frequency); 0020 added timezone without its grant,
-- so saving it from /settings was refused (42501). Same rule as the other
-- settings: the RLS policy "Owners and admins can update settings" (0004)
-- still decides who; the trigger of 0020 still checks the zone name.
-- =============================================================================

grant update (timezone) on public.organization_settings to authenticated;