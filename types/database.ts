export type Json =
  | string
  | number
  | boolean
  | null
  | { [key: string]: Json | undefined }
  | Json[]

export type Database = {
  // Allows to automatically instantiate createClient with right options
  // instead of createClient<Database, { PostgrestVersion: 'XX' }>(URL, KEY)
  __InternalSupabase: {
    PostgrestVersion: "14.5"
  }
  public: {
    Tables: {
      account_metric_collections: {
        Row: {
          created_at: string
          external_account_id: string
          id: string
          last_attempt_at: string | null
          last_collected_at: string | null
          last_error_code: string | null
          last_platform_code: number | null
          last_platform_status: number | null
          last_platform_subcode: number | null
          last_run_date: string | null
          lock_token: string | null
          locked_at: string | null
          next_due_at: string | null
          organization_id: string
          pause_reason: string | null
          paused_at: string | null
          platform: string
          run_attempts: number
          run_date: string | null
          run_deferrals: number
          social_account_id: string
          status: string
          updated_at: string
        }
        Insert: {
          created_at?: string
          external_account_id: string
          id?: string
          last_attempt_at?: string | null
          last_collected_at?: string | null
          last_error_code?: string | null
          last_platform_code?: number | null
          last_platform_status?: number | null
          last_platform_subcode?: number | null
          last_run_date?: string | null
          lock_token?: string | null
          locked_at?: string | null
          next_due_at?: string | null
          organization_id: string
          pause_reason?: string | null
          paused_at?: string | null
          platform: string
          run_attempts?: number
          run_date?: string | null
          run_deferrals?: number
          social_account_id: string
          status?: string
          updated_at?: string
        }
        Update: {
          created_at?: string
          external_account_id?: string
          id?: string
          last_attempt_at?: string | null
          last_collected_at?: string | null
          last_error_code?: string | null
          last_platform_code?: number | null
          last_platform_status?: number | null
          last_platform_subcode?: number | null
          last_run_date?: string | null
          lock_token?: string | null
          locked_at?: string | null
          next_due_at?: string | null
          organization_id?: string
          pause_reason?: string | null
          paused_at?: string | null
          platform?: string
          run_attempts?: number
          run_date?: string | null
          run_deferrals?: number
          social_account_id?: string
          status?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "account_metric_collections_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "account_metric_collections_social_account_id_organization__fkey"
            columns: ["social_account_id", "organization_id"]
            isOneToOne: false
            referencedRelation: "social_accounts"
            referencedColumns: ["id", "organization_id"]
          },
        ]
      }
      account_metric_snapshots: {
        Row: {
          accounts_engaged: number | null
          api_version: string
          breakdowns: Json
          catalog_version: string
          collected_at: string
          comments: number | null
          counts_collected_at: string | null
          created_at: string
          external_account_id: string
          extra: Json
          followers_count: number | null
          follows: number | null
          follows_count: number | null
          id: string
          insights_collected_at: string | null
          insights_since: string | null
          insights_until: string | null
          likes: number | null
          media_count: number | null
          metric_date: string
          organization_id: string
          platform: string
          profile_links_taps: number | null
          reach: number | null
          replies: number | null
          reposts: number | null
          saves: number | null
          settled: boolean
          settled_at: string | null
          shares: number | null
          social_account_id: string
          timezone: string
          total_interactions: number | null
          unavailable_metrics: Json
          unfollows: number | null
          updated_at: string
          values_hash: string
          views: number | null
        }
        Insert: {
          accounts_engaged?: number | null
          api_version: string
          breakdowns?: Json
          catalog_version: string
          collected_at: string
          comments?: number | null
          counts_collected_at?: string | null
          created_at?: string
          external_account_id: string
          extra?: Json
          followers_count?: number | null
          follows?: number | null
          follows_count?: number | null
          id?: string
          insights_collected_at?: string | null
          insights_since?: string | null
          insights_until?: string | null
          likes?: number | null
          media_count?: number | null
          metric_date: string
          organization_id: string
          platform: string
          profile_links_taps?: number | null
          reach?: number | null
          replies?: number | null
          reposts?: number | null
          saves?: number | null
          settled?: boolean
          settled_at?: string | null
          shares?: number | null
          social_account_id: string
          timezone: string
          total_interactions?: number | null
          unavailable_metrics?: Json
          unfollows?: number | null
          updated_at?: string
          values_hash: string
          views?: number | null
        }
        Update: {
          accounts_engaged?: number | null
          api_version?: string
          breakdowns?: Json
          catalog_version?: string
          collected_at?: string
          comments?: number | null
          counts_collected_at?: string | null
          created_at?: string
          external_account_id?: string
          extra?: Json
          followers_count?: number | null
          follows?: number | null
          follows_count?: number | null
          id?: string
          insights_collected_at?: string | null
          insights_since?: string | null
          insights_until?: string | null
          likes?: number | null
          media_count?: number | null
          metric_date?: string
          organization_id?: string
          platform?: string
          profile_links_taps?: number | null
          reach?: number | null
          replies?: number | null
          reposts?: number | null
          saves?: number | null
          settled?: boolean
          settled_at?: string | null
          shares?: number | null
          social_account_id?: string
          timezone?: string
          total_interactions?: number | null
          unavailable_metrics?: Json
          unfollows?: number | null
          updated_at?: string
          values_hash?: string
          views?: number | null
        }
        Relationships: [
          {
            foreignKeyName: "account_metric_snapshots_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "account_metric_snapshots_social_account_id_organization_id_fkey"
            columns: ["social_account_id", "organization_id"]
            isOneToOne: false
            referencedRelation: "social_accounts"
            referencedColumns: ["id", "organization_id"]
          },
        ]
      }
      ai_generations: {
        Row: {
          created_at: string
          duration_ms: number
          error: string | null
          estimated_cost: number | null
          feature: string
          id: string
          input_tokens: number
          metadata: Json
          model: string
          organization_id: string
          output_tokens: number
          provider: string
          status: string
          task: string
          user_id: string | null
        }
        Insert: {
          created_at?: string
          duration_ms: number
          error?: string | null
          estimated_cost?: number | null
          feature: string
          id?: string
          input_tokens?: number
          metadata?: Json
          model: string
          organization_id: string
          output_tokens?: number
          provider: string
          status: string
          task: string
          user_id?: string | null
        }
        Update: {
          created_at?: string
          duration_ms?: number
          error?: string | null
          estimated_cost?: number | null
          feature?: string
          id?: string
          input_tokens?: number
          metadata?: Json
          model?: string
          organization_id?: string
          output_tokens?: number
          provider?: string
          status?: string
          task?: string
          user_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "ai_generations_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
        ]
      }
      brand_assets: {
        Row: {
          created_at: string
          id: string
          metadata: Json
          name: string | null
          organization_id: string
          type: string
          updated_at: string
          url: string
        }
        Insert: {
          created_at?: string
          id?: string
          metadata?: Json
          name?: string | null
          organization_id: string
          type: string
          updated_at?: string
          url: string
        }
        Update: {
          created_at?: string
          id?: string
          metadata?: Json
          name?: string | null
          organization_id?: string
          type?: string
          updated_at?: string
          url?: string
        }
        Relationships: [
          {
            foreignKeyName: "brand_assets_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
        ]
      }
      brand_profiles: {
        Row: {
          audience: string | null
          brand_context: string | null
          colors: Json
          created_at: string
          differentials: string[]
          forbidden_words: string[]
          id: string
          logo_url: string | null
          objectives: string[]
          organization_id: string
          persona: Json
          tone_of_voice: string | null
          updated_at: string
        }
        Insert: {
          audience?: string | null
          brand_context?: string | null
          colors?: Json
          created_at?: string
          differentials?: string[]
          forbidden_words?: string[]
          id?: string
          logo_url?: string | null
          objectives?: string[]
          organization_id: string
          persona?: Json
          tone_of_voice?: string | null
          updated_at?: string
        }
        Update: {
          audience?: string | null
          brand_context?: string | null
          colors?: Json
          created_at?: string
          differentials?: string[]
          forbidden_words?: string[]
          id?: string
          logo_url?: string | null
          objectives?: string[]
          organization_id?: string
          persona?: Json
          tone_of_voice?: string | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "brand_profiles_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: true
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
        ]
      }
      content_creatives: {
        Row: {
          approved_at: string | null
          approved_by: string | null
          base_storage_path: string | null
          brief: Json | null
          brief_version: number | null
          byte_size: number | null
          completed_at: string | null
          content_id: string
          cost_usd: number | null
          created_at: string
          created_by: string | null
          duration_ms: number | null
          error_code: string | null
          fallbacks: string[]
          height: number | null
          id: string
          is_current: boolean
          mime_type: string | null
          model: string | null
          organization_id: string
          preset: string
          prompt: string | null
          provider: string | null
          quality: string | null
          source_fingerprint: string | null
          status: string
          storage_path: string | null
          updated_at: string
          version: number
          width: number | null
        }
        Insert: {
          approved_at?: string | null
          approved_by?: string | null
          base_storage_path?: string | null
          brief?: Json | null
          brief_version?: number | null
          byte_size?: number | null
          completed_at?: string | null
          content_id: string
          cost_usd?: number | null
          created_at?: string
          created_by?: string | null
          duration_ms?: number | null
          error_code?: string | null
          fallbacks?: string[]
          height?: number | null
          id?: string
          is_current?: boolean
          mime_type?: string | null
          model?: string | null
          organization_id: string
          preset: string
          prompt?: string | null
          provider?: string | null
          quality?: string | null
          source_fingerprint?: string | null
          status?: string
          storage_path?: string | null
          updated_at?: string
          version: number
          width?: number | null
        }
        Update: {
          approved_at?: string | null
          approved_by?: string | null
          base_storage_path?: string | null
          brief?: Json | null
          brief_version?: number | null
          byte_size?: number | null
          completed_at?: string | null
          content_id?: string
          cost_usd?: number | null
          created_at?: string
          created_by?: string | null
          duration_ms?: number | null
          error_code?: string | null
          fallbacks?: string[]
          height?: number | null
          id?: string
          is_current?: boolean
          mime_type?: string | null
          model?: string | null
          organization_id?: string
          preset?: string
          prompt?: string | null
          provider?: string | null
          quality?: string | null
          source_fingerprint?: string | null
          status?: string
          storage_path?: string | null
          updated_at?: string
          version?: number
          width?: number | null
        }
        Relationships: [
          {
            foreignKeyName: "content_creatives_approved_by_fkey"
            columns: ["approved_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "content_creatives_content_id_organization_id_fkey"
            columns: ["content_id", "organization_id"]
            isOneToOne: false
            referencedRelation: "content_items"
            referencedColumns: ["id", "organization_id"]
          },
          {
            foreignKeyName: "content_creatives_created_by_fkey"
            columns: ["created_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "content_creatives_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
        ]
      }
      content_item_versions: {
        Row: {
          changed_fields: string[]
          content_id: string
          created_at: string
          created_by: string | null
          event: string
          id: string
          organization_id: string
          snapshot: Json
          status: string
          version: number
        }
        Insert: {
          changed_fields?: string[]
          content_id: string
          created_at?: string
          created_by?: string | null
          event: string
          id?: string
          organization_id: string
          snapshot: Json
          status: string
          version: number
        }
        Update: {
          changed_fields?: string[]
          content_id?: string
          created_at?: string
          created_by?: string | null
          event?: string
          id?: string
          organization_id?: string
          snapshot?: Json
          status?: string
          version?: number
        }
        Relationships: [
          {
            foreignKeyName: "content_item_versions_content_id_organization_id_fkey"
            columns: ["content_id", "organization_id"]
            isOneToOne: false
            referencedRelation: "content_items"
            referencedColumns: ["id", "organization_id"]
          },
          {
            foreignKeyName: "content_item_versions_created_by_fkey"
            columns: ["created_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "content_item_versions_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
        ]
      }
      content_items: {
        Row: {
          approved_at: string | null
          approved_by: string | null
          caption: string | null
          concept: string | null
          content_hash: string | null
          created_at: string
          created_by: string | null
          cta: string | null
          generation_meta: Json
          id: string
          objective: string | null
          organization_id: string
          pillar: string | null
          planned_date: string | null
          platform: string
          published_at: string | null
          scheduled_at: string | null
          script: string | null
          service_id: string | null
          status: string
          strategy_id: string | null
          title: string
          topic: string | null
          type: string
          updated_at: string
          visual_brief: string | null
        }
        Insert: {
          approved_at?: string | null
          approved_by?: string | null
          caption?: string | null
          concept?: string | null
          content_hash?: string | null
          created_at?: string
          created_by?: string | null
          cta?: string | null
          generation_meta?: Json
          id?: string
          objective?: string | null
          organization_id: string
          pillar?: string | null
          planned_date?: string | null
          platform?: string
          published_at?: string | null
          scheduled_at?: string | null
          script?: string | null
          service_id?: string | null
          status?: string
          strategy_id?: string | null
          title: string
          topic?: string | null
          type: string
          updated_at?: string
          visual_brief?: string | null
        }
        Update: {
          approved_at?: string | null
          approved_by?: string | null
          caption?: string | null
          concept?: string | null
          content_hash?: string | null
          created_at?: string
          created_by?: string | null
          cta?: string | null
          generation_meta?: Json
          id?: string
          objective?: string | null
          organization_id?: string
          pillar?: string | null
          planned_date?: string | null
          platform?: string
          published_at?: string | null
          scheduled_at?: string | null
          script?: string | null
          service_id?: string | null
          status?: string
          strategy_id?: string | null
          title?: string
          topic?: string | null
          type?: string
          updated_at?: string
          visual_brief?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "content_items_approved_by_fkey"
            columns: ["approved_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "content_items_created_by_fkey"
            columns: ["created_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "content_items_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "content_items_service_fk"
            columns: ["service_id", "organization_id"]
            isOneToOne: false
            referencedRelation: "services"
            referencedColumns: ["id", "organization_id"]
          },
          {
            foreignKeyName: "content_items_strategy_id_organization_id_fkey"
            columns: ["strategy_id", "organization_id"]
            isOneToOne: false
            referencedRelation: "content_strategies"
            referencedColumns: ["id", "organization_id"]
          },
        ]
      }
      content_strategies: {
        Row: {
          created_at: string
          created_by: string | null
          formats: Json
          frequency: Json
          generation_meta: Json
          id: string
          objective: string
          organization_id: string
          period_end: string | null
          period_start: string | null
          pillars: Json
          status: string
          strategy_context: string | null
          updated_at: string
          version: number
        }
        Insert: {
          created_at?: string
          created_by?: string | null
          formats?: Json
          frequency?: Json
          generation_meta?: Json
          id?: string
          objective: string
          organization_id: string
          period_end?: string | null
          period_start?: string | null
          pillars?: Json
          status?: string
          strategy_context?: string | null
          updated_at?: string
          version?: number
        }
        Update: {
          created_at?: string
          created_by?: string | null
          formats?: Json
          frequency?: Json
          generation_meta?: Json
          id?: string
          objective?: string
          organization_id?: string
          period_end?: string | null
          period_start?: string | null
          pillars?: Json
          status?: string
          strategy_context?: string | null
          updated_at?: string
          version?: number
        }
        Relationships: [
          {
            foreignKeyName: "content_strategies_created_by_fkey"
            columns: ["created_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "content_strategies_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
        ]
      }
      organization_members: {
        Row: {
          created_at: string
          id: string
          organization_id: string
          role: string
          user_id: string
        }
        Insert: {
          created_at?: string
          id?: string
          organization_id: string
          role?: string
          user_id: string
        }
        Update: {
          created_at?: string
          id?: string
          organization_id?: string
          role?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "organization_members_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "organization_members_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      organization_settings: {
        Row: {
          autonomy_level: string
          created_at: string
          organization_id: string
          posting_frequency: Json
          timezone: string
          updated_at: string
        }
        Insert: {
          autonomy_level?: string
          created_at?: string
          organization_id: string
          posting_frequency?: Json
          timezone?: string
          updated_at?: string
        }
        Update: {
          autonomy_level?: string
          created_at?: string
          organization_id?: string
          posting_frequency?: Json
          timezone?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "organization_settings_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: true
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
        ]
      }
      organizations: {
        Row: {
          city: string | null
          created_at: string
          created_by: string | null
          description: string | null
          id: string
          name: string
          plan: string
          segment: string | null
          slug: string
          updated_at: string
        }
        Insert: {
          city?: string | null
          created_at?: string
          created_by?: string | null
          description?: string | null
          id?: string
          name: string
          plan?: string
          segment?: string | null
          slug: string
          updated_at?: string
        }
        Update: {
          city?: string | null
          created_at?: string
          created_by?: string | null
          description?: string | null
          id?: string
          name?: string
          plan?: string
          segment?: string | null
          slug?: string
          updated_at?: string
        }
        Relationships: []
      }
      profiles: {
        Row: {
          avatar_url: string | null
          created_at: string
          id: string
          name: string | null
          updated_at: string
        }
        Insert: {
          avatar_url?: string | null
          created_at?: string
          id: string
          name?: string | null
          updated_at?: string
        }
        Update: {
          avatar_url?: string | null
          created_at?: string
          id?: string
          name?: string | null
          updated_at?: string
        }
        Relationships: []
      }
      publication_attempts: {
        Row: {
          attempt: number
          created_at: string
          error_code: string | null
          finished_at: string
          id: string
          next_retry_at: string | null
          organization_id: string
          platform_code: number | null
          platform_status: number | null
          platform_subcode: number | null
          platform_trace: string | null
          publication_id: string
          result: string
          social_account_id: string | null
          started_at: string
          trigger: string
        }
        Insert: {
          attempt: number
          created_at?: string
          error_code?: string | null
          finished_at: string
          id?: string
          next_retry_at?: string | null
          organization_id: string
          platform_code?: number | null
          platform_status?: number | null
          platform_subcode?: number | null
          platform_trace?: string | null
          publication_id: string
          result: string
          social_account_id?: string | null
          started_at: string
          trigger: string
        }
        Update: {
          attempt?: number
          created_at?: string
          error_code?: string | null
          finished_at?: string
          id?: string
          next_retry_at?: string | null
          organization_id?: string
          platform_code?: number | null
          platform_status?: number | null
          platform_subcode?: number | null
          platform_trace?: string | null
          publication_id?: string
          result?: string
          social_account_id?: string | null
          started_at?: string
          trigger?: string
        }
        Relationships: [
          {
            foreignKeyName: "publication_attempts_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "publication_attempts_publication_id_organization_id_fkey"
            columns: ["publication_id", "organization_id"]
            isOneToOne: false
            referencedRelation: "publications"
            referencedColumns: ["id", "organization_id"]
          },
        ]
      }
      publication_metric_snapshots: {
        Row: {
          age_seconds: number
          api_version: string
          catalog_version: string
          checkpoint: string
          collected_at: string
          complete: boolean
          created_at: string
          due_at: string
          id: string
          media_id: string
          media_kind: string
          metric_values: Json
          organization_id: string
          publication_id: string
          publication_metric_id: string
          requested_metrics: string[]
          unsupported_metrics: string[]
          values_hash: string
        }
        Insert: {
          age_seconds: number
          api_version: string
          catalog_version: string
          checkpoint: string
          collected_at: string
          complete: boolean
          created_at?: string
          due_at: string
          id?: string
          media_id: string
          media_kind: string
          metric_values: Json
          organization_id: string
          publication_id: string
          publication_metric_id: string
          requested_metrics: string[]
          unsupported_metrics?: string[]
          values_hash: string
        }
        Update: {
          age_seconds?: number
          api_version?: string
          catalog_version?: string
          checkpoint?: string
          collected_at?: string
          complete?: boolean
          created_at?: string
          due_at?: string
          id?: string
          media_id?: string
          media_kind?: string
          metric_values?: Json
          organization_id?: string
          publication_id?: string
          publication_metric_id?: string
          requested_metrics?: string[]
          unsupported_metrics?: string[]
          values_hash?: string
        }
        Relationships: [
          {
            foreignKeyName: "publication_metric_snapshots_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "publication_metric_snapshots_publication_metric_id_organiz_fkey"
            columns: ["publication_metric_id", "organization_id"]
            isOneToOne: false
            referencedRelation: "publication_metrics"
            referencedColumns: ["id", "organization_id"]
          },
        ]
      }
      publication_metrics: {
        Row: {
          attempts_total: number
          checkpoints: Json
          completed_at: string | null
          created_at: string
          external_account_id: string
          id: string
          last_attempt_at: string | null
          last_error_code: string | null
          last_platform_code: number | null
          last_platform_status: number | null
          last_platform_subcode: number | null
          lock_token: string | null
          locked_at: string | null
          media_id: string
          media_kind: string
          next_checkpoint: string | null
          next_due_at: string | null
          organization_id: string
          pause_reason: string | null
          paused_at: string | null
          platform: string
          publication_id: string
          published_at: string
          social_account_id: string
          source: string
          status: string
          updated_at: string
        }
        Insert: {
          attempts_total?: number
          checkpoints?: Json
          completed_at?: string | null
          created_at?: string
          external_account_id: string
          id?: string
          last_attempt_at?: string | null
          last_error_code?: string | null
          last_platform_code?: number | null
          last_platform_status?: number | null
          last_platform_subcode?: number | null
          lock_token?: string | null
          locked_at?: string | null
          media_id: string
          media_kind: string
          next_checkpoint?: string | null
          next_due_at?: string | null
          organization_id: string
          pause_reason?: string | null
          paused_at?: string | null
          platform: string
          publication_id: string
          published_at: string
          social_account_id: string
          source: string
          status?: string
          updated_at?: string
        }
        Update: {
          attempts_total?: number
          checkpoints?: Json
          completed_at?: string | null
          created_at?: string
          external_account_id?: string
          id?: string
          last_attempt_at?: string | null
          last_error_code?: string | null
          last_platform_code?: number | null
          last_platform_status?: number | null
          last_platform_subcode?: number | null
          lock_token?: string | null
          locked_at?: string | null
          media_id?: string
          media_kind?: string
          next_checkpoint?: string | null
          next_due_at?: string | null
          organization_id?: string
          pause_reason?: string | null
          paused_at?: string | null
          platform?: string
          publication_id?: string
          published_at?: string
          social_account_id?: string
          source?: string
          status?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "publication_metrics_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "publication_metrics_publication_id_organization_id_fkey"
            columns: ["publication_id", "organization_id"]
            isOneToOne: false
            referencedRelation: "publications"
            referencedColumns: ["id", "organization_id"]
          },
          {
            foreignKeyName: "publication_metrics_social_account_id_organization_id_fkey"
            columns: ["social_account_id", "organization_id"]
            isOneToOne: false
            referencedRelation: "social_accounts"
            referencedColumns: ["id", "organization_id"]
          },
        ]
      }
      publications: {
        Row: {
          account_name: string | null
          attempts: number
          completed_at: string | null
          container_id: string | null
          content_id: string
          created_at: string
          creative_id: string
          external_account_id: string | null
          format: string
          frame_media_ids: string[]
          id: string
          last_error_code: string | null
          last_error_message: string | null
          lock_token: string | null
          locked_at: string | null
          media_id: string | null
          next_retry_at: string | null
          organization_id: string
          permalink: string | null
          platform: string
          requested_by: string | null
          scheduled_for: string | null
          social_account_id: string
          started_at: string | null
          status: string
          updated_at: string
        }
        Insert: {
          account_name?: string | null
          attempts?: number
          completed_at?: string | null
          container_id?: string | null
          content_id: string
          created_at?: string
          creative_id: string
          external_account_id?: string | null
          format: string
          frame_media_ids?: string[]
          id?: string
          last_error_code?: string | null
          last_error_message?: string | null
          lock_token?: string | null
          locked_at?: string | null
          media_id?: string | null
          next_retry_at?: string | null
          organization_id: string
          permalink?: string | null
          platform: string
          requested_by?: string | null
          scheduled_for?: string | null
          social_account_id: string
          started_at?: string | null
          status?: string
          updated_at?: string
        }
        Update: {
          account_name?: string | null
          attempts?: number
          completed_at?: string | null
          container_id?: string | null
          content_id?: string
          created_at?: string
          creative_id?: string
          external_account_id?: string | null
          format?: string
          frame_media_ids?: string[]
          id?: string
          last_error_code?: string | null
          last_error_message?: string | null
          lock_token?: string | null
          locked_at?: string | null
          media_id?: string | null
          next_retry_at?: string | null
          organization_id?: string
          permalink?: string | null
          platform?: string
          requested_by?: string | null
          scheduled_for?: string | null
          social_account_id?: string
          started_at?: string | null
          status?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "publications_content_id_organization_id_fkey"
            columns: ["content_id", "organization_id"]
            isOneToOne: false
            referencedRelation: "content_items"
            referencedColumns: ["id", "organization_id"]
          },
          {
            foreignKeyName: "publications_creative_id_organization_id_fkey"
            columns: ["creative_id", "organization_id"]
            isOneToOne: false
            referencedRelation: "content_creatives"
            referencedColumns: ["id", "organization_id"]
          },
          {
            foreignKeyName: "publications_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "publications_requested_by_fkey"
            columns: ["requested_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "publications_social_account_id_organization_id_fkey"
            columns: ["social_account_id", "organization_id"]
            isOneToOne: false
            referencedRelation: "social_accounts"
            referencedColumns: ["id", "organization_id"]
          },
        ]
      }
      services: {
        Row: {
          active: boolean
          created_at: string
          description: string | null
          id: string
          name: string
          organization_id: string
          price: number | null
          updated_at: string
        }
        Insert: {
          active?: boolean
          created_at?: string
          description?: string | null
          id?: string
          name: string
          organization_id: string
          price?: number | null
          updated_at?: string
        }
        Update: {
          active?: boolean
          created_at?: string
          description?: string | null
          id?: string
          name?: string
          organization_id?: string
          price?: number | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "services_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
        ]
      }
      social_account_tokens: {
        Row: {
          auth_tag: string
          ciphertext: string
          created_at: string
          expires_at: string | null
          issued_at: string
          iv: string
          key_version: number
          organization_id: string
          social_account_id: string
          updated_at: string
        }
        Insert: {
          auth_tag: string
          ciphertext: string
          created_at?: string
          expires_at?: string | null
          issued_at?: string
          iv: string
          key_version?: number
          organization_id: string
          social_account_id: string
          updated_at?: string
        }
        Update: {
          auth_tag?: string
          ciphertext?: string
          created_at?: string
          expires_at?: string | null
          issued_at?: string
          iv?: string
          key_version?: number
          organization_id?: string
          social_account_id?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "social_account_tokens_social_account_id_organization_id_fkey"
            columns: ["social_account_id", "organization_id"]
            isOneToOne: false
            referencedRelation: "social_accounts"
            referencedColumns: ["id", "organization_id"]
          },
        ]
      }
      social_accounts: {
        Row: {
          account_name: string
          account_type: string | null
          connected_at: string
          connected_by: string | null
          created_at: string
          expires_at: string | null
          external_account_id: string
          id: string
          last_error_code: string | null
          last_error_message: string | null
          last_verified_at: string | null
          organization_id: string
          permissions: string[]
          platform: string
          status: string
          token_refresh_attempted_at: string | null
          token_refresh_failures: number
          token_refreshed_at: string | null
          updated_at: string
        }
        Insert: {
          account_name: string
          account_type?: string | null
          connected_at?: string
          connected_by?: string | null
          created_at?: string
          expires_at?: string | null
          external_account_id: string
          id?: string
          last_error_code?: string | null
          last_error_message?: string | null
          last_verified_at?: string | null
          organization_id: string
          permissions?: string[]
          platform: string
          status?: string
          token_refresh_attempted_at?: string | null
          token_refresh_failures?: number
          token_refreshed_at?: string | null
          updated_at?: string
        }
        Update: {
          account_name?: string
          account_type?: string | null
          connected_at?: string
          connected_by?: string | null
          created_at?: string
          expires_at?: string | null
          external_account_id?: string
          id?: string
          last_error_code?: string | null
          last_error_message?: string | null
          last_verified_at?: string | null
          organization_id?: string
          permissions?: string[]
          platform?: string
          status?: string
          token_refresh_attempted_at?: string | null
          token_refresh_failures?: number
          token_refreshed_at?: string | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "social_accounts_connected_by_fkey"
            columns: ["connected_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "social_accounts_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
        ]
      }
    }
    Views: {
      [_ in never]: never
    }
    Functions: {
      activate_content_strategy: {
        Args: { p_strategy_id: string }
        Returns: {
          created_at: string
          created_by: string | null
          formats: Json
          frequency: Json
          generation_meta: Json
          id: string
          objective: string
          organization_id: string
          period_end: string | null
          period_start: string | null
          pillars: Json
          status: string
          strategy_context: string | null
          updated_at: string
          version: number
        }
        SetofOptions: {
          from: "*"
          to: "content_strategies"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      backfill_publication_metrics: {
        Args: { p_limit?: number; p_organization_id?: string }
        Returns: number
      }
      claim_due_account_metrics: {
        Args: {
          p_limit?: number
          p_organization_id?: string
          p_required_permission?: string
          p_stale_after?: string
        }
        Returns: {
          created_at: string
          external_account_id: string
          id: string
          last_attempt_at: string | null
          last_collected_at: string | null
          last_error_code: string | null
          last_platform_code: number | null
          last_platform_status: number | null
          last_platform_subcode: number | null
          last_run_date: string | null
          lock_token: string | null
          locked_at: string | null
          next_due_at: string | null
          organization_id: string
          pause_reason: string | null
          paused_at: string | null
          platform: string
          run_attempts: number
          run_date: string | null
          run_deferrals: number
          social_account_id: string
          status: string
          updated_at: string
        }[]
        SetofOptions: {
          from: "*"
          to: "account_metric_collections"
          isOneToOne: false
          isSetofReturn: true
        }
      }
      claim_due_publication_metrics: {
        Args: {
          p_feed_horizon?: string
          p_limit?: number
          p_organization_id?: string
          p_required_permission?: string
          p_stale_after?: string
          p_story_horizon?: string
        }
        Returns: {
          attempts_total: number
          checkpoints: Json
          completed_at: string | null
          created_at: string
          external_account_id: string
          id: string
          last_attempt_at: string | null
          last_error_code: string | null
          last_platform_code: number | null
          last_platform_status: number | null
          last_platform_subcode: number | null
          lock_token: string | null
          locked_at: string | null
          media_id: string
          media_kind: string
          next_checkpoint: string | null
          next_due_at: string | null
          organization_id: string
          pause_reason: string | null
          paused_at: string | null
          platform: string
          publication_id: string
          published_at: string
          social_account_id: string
          source: string
          status: string
          updated_at: string
        }[]
        SetofOptions: {
          from: "*"
          to: "publication_metrics"
          isOneToOne: false
          isSetofReturn: true
        }
      }
      claim_due_publications: {
        Args: {
          p_limit?: number
          p_max_late?: string
          p_organization_id?: string
          p_stale_after?: string
        }
        Returns: {
          claimed_from: string
          publication: Json
        }[]
      }
      claim_token_refresh: {
        Args: {
          p_limit?: number
          p_min_age?: string
          p_organization_id?: string
          p_retry_after?: string
          p_window?: string
        }
        Returns: {
          account_name: string
          account_type: string | null
          connected_at: string
          connected_by: string | null
          created_at: string
          expires_at: string | null
          external_account_id: string
          id: string
          last_error_code: string | null
          last_error_message: string | null
          last_verified_at: string | null
          organization_id: string
          permissions: string[]
          platform: string
          status: string
          token_refresh_attempted_at: string | null
          token_refresh_failures: number
          token_refreshed_at: string | null
          updated_at: string
        }[]
        SetofOptions: {
          from: "*"
          to: "social_accounts"
          isOneToOne: false
          isSetofReturn: true
        }
      }
      create_organization: {
        Args: {
          p_city?: string
          p_description?: string
          p_name: string
          p_segment?: string
          p_slug: string
        }
        Returns: {
          city: string | null
          created_at: string
          created_by: string | null
          description: string | null
          id: string
          name: string
          plan: string
          segment: string | null
          slug: string
          updated_at: string
        }
        SetofOptions: {
          from: "*"
          to: "organizations"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      record_account_metric_run: {
        Args: {
          p_id: string
          p_lock_token: string
          p_snapshots?: Json
          p_state: Json
        }
        Returns: boolean
      }
      record_publication_metric_checkpoint: {
        Args: {
          p_id: string
          p_lock_token: string
          p_snapshot?: Json
          p_state: Json
        }
        Returns: boolean
      }
      reserve_publication: {
        Args: {
          p_content_id: string
          p_creative_id: string
          p_format: string
          p_organization_id: string
          p_platform: string
          p_requested_by: string
          p_social_account_id: string
          p_stale_after?: string
        }
        Returns: {
          account_name: string | null
          attempts: number
          completed_at: string | null
          container_id: string | null
          content_id: string
          created_at: string
          creative_id: string
          external_account_id: string | null
          format: string
          frame_media_ids: string[]
          id: string
          last_error_code: string | null
          last_error_message: string | null
          lock_token: string | null
          locked_at: string | null
          media_id: string | null
          next_retry_at: string | null
          organization_id: string
          permalink: string | null
          platform: string
          requested_by: string | null
          scheduled_for: string | null
          social_account_id: string
          started_at: string | null
          status: string
          updated_at: string
        }[]
        SetofOptions: {
          from: "*"
          to: "publications"
          isOneToOne: false
          isSetofReturn: true
        }
      }
      schedule_publication: {
        Args: {
          p_content_id: string
          p_creative_id: string
          p_format: string
          p_organization_id: string
          p_platform: string
          p_requested_by: string
          p_scheduled_for: string
          p_social_account_id: string
        }
        Returns: {
          account_name: string | null
          attempts: number
          completed_at: string | null
          container_id: string | null
          content_id: string
          created_at: string
          creative_id: string
          external_account_id: string | null
          format: string
          frame_media_ids: string[]
          id: string
          last_error_code: string | null
          last_error_message: string | null
          lock_token: string | null
          locked_at: string | null
          media_id: string | null
          next_retry_at: string | null
          organization_id: string
          permalink: string | null
          platform: string
          requested_by: string | null
          scheduled_for: string | null
          social_account_id: string
          started_at: string | null
          status: string
          updated_at: string
        }[]
        SetofOptions: {
          from: "*"
          to: "publications"
          isOneToOne: false
          isSetofReturn: true
        }
      }
    }
    Enums: {
      [_ in never]: never
    }
    CompositeTypes: {
      [_ in never]: never
    }
  }
}

type DatabaseWithoutInternals = Omit<Database, "__InternalSupabase">

type DefaultSchema = DatabaseWithoutInternals[Extract<keyof Database, "public">]

export type Tables<
  DefaultSchemaTableNameOrOptions extends
    | keyof (DefaultSchema["Tables"] & DefaultSchema["Views"])
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
        DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
      DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])[TableName] extends {
      Row: infer R
    }
    ? R
    : never
  : DefaultSchemaTableNameOrOptions extends keyof (DefaultSchema["Tables"] &
        DefaultSchema["Views"])
    ? (DefaultSchema["Tables"] &
        DefaultSchema["Views"])[DefaultSchemaTableNameOrOptions] extends {
        Row: infer R
      }
      ? R
      : never
    : never

export type TablesInsert<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Insert: infer I
    }
    ? I
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Insert: infer I
      }
      ? I
      : never
    : never

export type TablesUpdate<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Update: infer U
    }
    ? U
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Update: infer U
      }
      ? U
      : never
    : never

export type Enums<
  DefaultSchemaEnumNameOrOptions extends
    | keyof DefaultSchema["Enums"]
    | { schema: keyof DatabaseWithoutInternals },
  EnumName extends (DefaultSchemaEnumNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"]
    : never) = never,
> = DefaultSchemaEnumNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"][EnumName]
  : DefaultSchemaEnumNameOrOptions extends keyof DefaultSchema["Enums"]
    ? DefaultSchema["Enums"][DefaultSchemaEnumNameOrOptions]
    : never

export type CompositeTypes<
  PublicCompositeTypeNameOrOptions extends
    | keyof DefaultSchema["CompositeTypes"]
    | { schema: keyof DatabaseWithoutInternals },
  CompositeTypeName extends (PublicCompositeTypeNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"]
    : never) = never,
> = PublicCompositeTypeNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"][CompositeTypeName]
  : PublicCompositeTypeNameOrOptions extends keyof DefaultSchema["CompositeTypes"]
    ? DefaultSchema["CompositeTypes"][PublicCompositeTypeNameOrOptions]
    : never

export const Constants = {
  public: {
    Enums: {},
  },
} as const
