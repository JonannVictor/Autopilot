-- =============================================================================
-- 0024 — The backend can write metric snapshots
--
-- publication_metric_snapshots.metric_values is checked by
-- private.is_metric_values() (0023), which 0023 revoked from everyone: every
-- snapshot insert by the backend (service_role, through
-- public.record_publication_metric_checkpoint, security invoker) failed with
-- 42501. Same pattern as 0022: execute for the role that writes, nobody else.
-- =============================================================================

grant execute on function private.is_metric_values(jsonb) to service_role;
