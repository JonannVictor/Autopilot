-- =============================================================================
-- 0025 — Remove the legacy content_metrics (0003)
--
-- Replaced by publication_metrics + publication_metric_snapshots (0023). It was
-- never written: checked on 2026-10-05 before this migration — 0 rows, no
-- inbound foreign key, view, function, trigger (other than its own foreign-key
-- triggers), cron job or test, and no code beyond the generated types.
-- The guard below repeats the checks: if anything appeared since, the
-- migration fails instead of dropping data or breaking a dependent object.
-- =============================================================================

do $$
declare
  v_problem text;
begin
  if exists (select 1 from public.content_metrics) then
    v_problem := 'content_metrics has rows';
  elsif exists (select 1 from pg_constraint where confrelid = 'public.content_metrics'::regclass) then
    v_problem := 'a foreign key references content_metrics';
  elsif exists (
    select 1 from pg_depend d join pg_rewrite r on r.oid = d.objid
     where d.refobjid = 'public.content_metrics'::regclass and r.ev_class <> 'public.content_metrics'::regclass
  ) then
    v_problem := 'a view depends on content_metrics';
  elsif exists (
    select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname in ('public', 'private') and p.prosrc ilike '%content_metrics%'
  ) then
    v_problem := 'a function mentions content_metrics';
  elsif exists (select 1 from pg_trigger where tgrelid = 'public.content_metrics'::regclass and not tgisinternal) then
    v_problem := 'a trigger is defined on content_metrics';
  elsif exists (select 1 from cron.job where command ilike '%content_metrics%') then
    v_problem := 'a cron job mentions content_metrics';
  end if;
  if v_problem is not null then
    raise exception 'Not dropping content_metrics: %', v_problem;
  end if;
end;
$$;

drop policy if exists "Members can view metrics" on public.content_metrics;
drop table public.content_metrics;
