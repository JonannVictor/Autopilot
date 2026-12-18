-- =============================================================================
-- 0029 — Story sequences: frame progress on publications
--
-- A story is now a sequence of 3 screens (one content item, one creative
-- version with 3 frames over the same base image). Publishing posts the
-- frames in order inside one publication attempt and saves progress after
-- each frame, so a retry/recovery never republishes a screen that already
-- went out. frame_media_ids holds the media ids already published, in
-- order; media_id/permalink keep pointing at the first frame.
--
-- Grants are unchanged: publications is written by the backend
-- (service_role) and read by members (0019), table-level grants cover the
-- new column.
-- =============================================================================

alter table public.publications
  add column frame_media_ids text[] not null default '{}'
  check (cardinality(frame_media_ids) <= 3);

comment on column public.publications.frame_media_ids is
  'Media ids of the story frames already published, in order (progress of a sequence; a retry skips them).';
