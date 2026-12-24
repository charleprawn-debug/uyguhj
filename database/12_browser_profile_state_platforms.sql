-- ============================================================================
-- BROWSER PROFILE STATE: PER-PLATFORM ARCHIVES (Android + Windows)
-- Apply AFTER 11_browser_cloud_sync.sql and BEFORE deploying a backend that
-- reads/writes browser_profile_states.platform.
--
-- Until now each (user_id, profile_id) had exactly one state archive: the
-- Android Gecko profile zip. The Windows client keeps its own archive
-- (format 'windows-state-v2-e2e', alias 'windows-zip-v2-e2e') for the same
-- profile, so state rows become unique per (user_id, profile_id, platform)
-- with independent revisions. Existing rows are Android archives and get
-- platform = 'android' from the column default; nothing is rewritten.
--
-- The aggregate columns on browser_profiles (state_revision, state_sha256,
-- state_size_bytes, state_cookie_count, state_synced_at) keep describing the
-- ANDROID state only; the backend updates them only on android uploads, so
-- a Windows upload can never corrupt Android's download bookkeeping.
--
-- Idempotent: safe to run more than once.
-- ============================================================================

-- 1. Platform discriminator. Existing rows backfill to 'android' via DEFAULT.
ALTER TABLE browser_profile_states
    ADD COLUMN IF NOT EXISTS platform VARCHAR(16) NOT NULL DEFAULT 'android';

-- 2. Restrict to known platforms (added once; re-runs skip it).
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conname = 'browser_profile_states_platform_check'
          AND conrelid = 'browser_profile_states'::regclass
    ) THEN
        ALTER TABLE browser_profile_states
            ADD CONSTRAINT browser_profile_states_platform_check
            CHECK (platform IN ('android', 'windows'));
    END IF;
END $$;

-- 3. Replace the single-archive unique key with the per-platform one.
--    Dropping the old constraint first is required before a second
--    (windows) row for the same profile can exist. The FK to
--    browser_profiles(user_id, profile_id) is untouched.
ALTER TABLE browser_profile_states
    DROP CONSTRAINT IF EXISTS browser_profile_states_user_profile_unique;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conname = 'browser_profile_states_user_profile_platform_unique'
          AND conrelid = 'browser_profile_states'::regclass
    ) THEN
        ALTER TABLE browser_profile_states
            ADD CONSTRAINT browser_profile_states_user_profile_platform_unique
            UNIQUE (user_id, profile_id, platform);
    END IF;
END $$;

-- 4. Lookup index matching the backend's per-platform state query
--    (user_id, profile_id, platform). The unique constraint above already
--    indexes that exact key, so this is only for clarity/future partial
--    queries; IF NOT EXISTS keeps re-runs no-ops.
CREATE INDEX IF NOT EXISTS idx_browser_profile_states_user_profile_platform
    ON browser_profile_states (user_id, profile_id, platform);

COMMENT ON COLUMN browser_profile_states.platform IS
    'Client platform owning this archive: android (gecko-zip-v1 / gecko-zip-v2-e2e) or windows (windows-state-v2-e2e / windows-zip-v2-e2e). Revisions are per platform.';
