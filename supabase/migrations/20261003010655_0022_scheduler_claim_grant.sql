-- =============================================================================
-- 0022 — The worker's claim can name why a publication is not ready
--
-- public.claim_due_publications() (0020, security invoker, called by the
-- backend as service_role) turns a refused claim into "failed" with the
-- reason from private.publication_rule_code(); 0020 revoked that function
-- from everyone, so a claim that met a not-ready publication failed as a
-- whole (42501). Same pattern as private.content_snapshot() (0016): execute
-- for the role that calls it, nobody else.
-- =============================================================================

grant execute on function private.publication_rule_code(text) to service_role;