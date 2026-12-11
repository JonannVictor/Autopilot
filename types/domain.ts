// Domain value sets enforced by CHECK constraints in supabase/migrations.
// `supabase gen types` types these columns as plain `string` (they are text +
// CHECK, not Postgres enums), so the literal unions live here. Keep them in
// sync with the migrations. types/database.ts is generated — never edit it.

export type OrgRole = 'owner' | 'admin' | 'member';
export type AutonomyLevel = 'assisted' | 'autonomous';
export type ContentPlatform = 'instagram' | 'facebook' | 'linkedin' | 'tiktok';
export type ContentType = 'post' | 'carousel' | 'story' | 'reel';
export type ContentStatus = 'draft' | 'review' | 'approved' | 'scheduled' | 'published' | 'archived' | 'rejected';
export type StrategyStatus = 'draft' | 'active' | 'archived';
export type BrandAssetType = 'logo' | 'image' | 'font' | 'document' | 'other';
