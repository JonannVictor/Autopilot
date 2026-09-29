-- =============================================================================
-- 0012 — ai_generations.task: which AI task each model call served
--
-- With the AI Router (lib/ai), a feature asks for a task (e.g. brand_analysis)
-- and the router picks provider/model; each provider attempt is one row.
-- `feature` stays the product feature that asked (e.g. brand_extraction);
-- `task` is the routed AI task, so cost and fallbacks can be read per task.
-- Complexity, attempt number and fallback chain go in metadata.
--
-- Additive: no grant or RLS change (still written only by service_role).
-- =============================================================================

alter table public.ai_generations
  add column task text check (task ~ '^[a-z][a-z0-9_]{1,63}$');

-- Rows written before the router: the Brand Brain extraction was brand_analysis.
update public.ai_generations
   set task = case feature when 'brand_extraction' then 'brand_analysis' else feature end
 where task is null;

alter table public.ai_generations alter column task set not null;

comment on column public.ai_generations.task is
  'AI task routed by lib/ai (e.g. brand_analysis). feature is the product feature that asked for it.';
