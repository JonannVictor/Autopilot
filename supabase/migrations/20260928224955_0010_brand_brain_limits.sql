-- =============================================================================
-- 0010 — Brand Brain limits
--
-- The app validates every Brand Brain write (lib/brand/validation.ts), but any
-- signed-in user can also call the Data API directly with the publishable key.
-- These CHECKs are the database-side bound on size and shape, so no client can
-- store oversized or malformed brand data. Per-item limits of the text[]
-- columns are enforced by the app; here each array is bounded by item count
-- and total length. Keep in sync with lib/brand/validation.ts (app limits are
-- equal or stricter).
-- =============================================================================

alter table public.organizations
  add constraint organizations_segment_length check (char_length(segment) <= 120),
  add constraint organizations_city_length check (char_length(city) <= 120),
  add constraint organizations_description_length check (char_length(description) <= 1000);

alter table public.brand_profiles
  add constraint brand_profiles_tone_of_voice_length check (char_length(tone_of_voice) <= 500),
  add constraint brand_profiles_audience_length check (char_length(audience) <= 1000),
  add constraint brand_profiles_brand_context_length check (char_length(brand_context) <= 4000),
  add constraint brand_profiles_logo_url_format
    check (char_length(logo_url) <= 2048 and logo_url ~ '^https://[^[:space:]]+$'),
  add constraint brand_profiles_objectives_size
    check (cardinality(objectives) <= 10
           and array_position(objectives, null) is null
           and char_length(array_to_string(objectives, '')) <= 10 * 80),
  add constraint brand_profiles_differentials_size
    check (cardinality(differentials) <= 12
           and array_position(differentials, null) is null
           and char_length(array_to_string(differentials, '')) <= 12 * 200),
  add constraint brand_profiles_forbidden_words_size
    check (cardinality(forbidden_words) <= 50
           and array_position(forbidden_words, null) is null
           and char_length(array_to_string(forbidden_words, '')) <= 50 * 60),
  add constraint brand_profiles_persona_size check (octet_length(persona::text) <= 8192),
  add constraint brand_profiles_colors_size
    check (jsonb_array_length(colors) <= 10 and octet_length(colors::text) <= 2048);

alter table public.services
  add constraint services_description_length check (char_length(description) <= 1000);
