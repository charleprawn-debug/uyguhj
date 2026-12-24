-- ============================================================================
-- PRIVA / KUN BROWSER CLOUD SYNC SCHEMA
-- Stores per-user anti-detect browser profiles, locked fingerprints,
-- encrypted proxy credentials, library state (bookmarks/history/tabs/prefs),
-- and encrypted Gecko profile archives (cookies, localStorage, IndexedDB,
-- permissions, site sessions) so signing in on any Android phone restores
-- the complete browser environment identically.
-- ============================================================================

CREATE TABLE IF NOT EXISTS browser_profiles (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    profile_id VARCHAR(128) NOT NULL,
    name VARCHAR(255) NOT NULL,
    group_name VARCHAR(120) NOT NULL DEFAULT '',
    notes TEXT NOT NULL DEFAULT '',
    tags JSONB NOT NULL DEFAULT '[]'::jsonb,

    -- Proxy configuration. Credentials: 'e2e:v2:<base64>' values are
    -- client-side encrypted and stored/returned verbatim (server has no
    -- key); unprefixed values are DEPRECATED legacy plaintext encrypted at
    -- rest with the backend EncryptionService.
    proxy_id VARCHAR(128) NOT NULL DEFAULT 'manual',
    protocol VARCHAR(16) NOT NULL DEFAULT 'socks5',
    host VARCHAR(255) NOT NULL DEFAULT '',
    port INTEGER NOT NULL DEFAULT 0,
    username_encrypted TEXT NOT NULL DEFAULT '',
    password_encrypted TEXT NOT NULL DEFAULT '',

    -- Environment & Geolocation settings
    language_mode VARCHAR(16) NOT NULL DEFAULT 'auto',
    language VARCHAR(255) NOT NULL DEFAULT '',
    time_zone_mode VARCHAR(16) NOT NULL DEFAULT 'auto',
    time_zone VARCHAR(128) NOT NULL DEFAULT '',
    location_mode VARCHAR(16) NOT NULL DEFAULT 'auto',
    latitude VARCHAR(64) NOT NULL DEFAULT '',
    longitude VARCHAR(64) NOT NULL DEFAULT '',
    detected_country VARCHAR(128) NOT NULL DEFAULT '',
    detected_country_code VARCHAR(16) NOT NULL DEFAULT '',
    detected_locale VARCHAR(64) NOT NULL DEFAULT '',
    detected_time_zone VARCHAR(128) NOT NULL DEFAULT '',
    detected_latitude VARCHAR(64) NOT NULL DEFAULT '',
    detected_longitude VARCHAR(64) NOT NULL DEFAULT '',

    -- Locked deterministic device/browser fingerprint (exact match across devices)
    fingerprint JSONB NOT NULL DEFAULT '{}'::jsonb,

    -- Lightweight synced library metadata (bookmarks, history, open tabs,
    -- settings). New clients send an opaque E2E envelope
    -- {"e2e":"v2","data":"<base64>"}; stored/returned as-is, never decrypted
    -- by the server.
    library_json JSONB NOT NULL DEFAULT '{}'::jsonb,

    -- Cloud sync state tracking
    sync_version BIGINT NOT NULL DEFAULT 1,
    state_revision BIGINT NOT NULL DEFAULT 0,
    state_sha256 VARCHAR(64) NOT NULL DEFAULT '',
    state_size_bytes BIGINT NOT NULL DEFAULT 0,
    state_cookie_count INTEGER NOT NULL DEFAULT 0,
    state_synced_at TIMESTAMP WITH TIME ZONE,
    last_opened_at TIMESTAMP WITH TIME ZONE,
    last_device_name VARCHAR(255) NOT NULL DEFAULT '',
    deleted_at TIMESTAMP WITH TIME ZONE,
    created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),

    CONSTRAINT browser_profiles_user_profile_unique UNIQUE (user_id, profile_id),
    CONSTRAINT browser_profiles_protocol_check CHECK (protocol IN ('direct', 'http', 'socks5')),
    CONSTRAINT browser_profiles_port_check CHECK (port >= 0 AND port <= 65535)
);

CREATE INDEX IF NOT EXISTS idx_browser_profiles_user_active
    ON browser_profiles (user_id, updated_at DESC)
    WHERE deleted_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_browser_profiles_user_deleted
    ON browser_profiles (user_id, deleted_at)
    WHERE deleted_at IS NOT NULL;

-- Encrypted Gecko profile archive per (user_id, profile_id).
-- Stored in a dedicated table so listing profiles never fetches multi-megabyte blobs.
-- format 'gecko-zip-v2-e2e': payload_encrypted = 'e2e:v2:' || base64(iv||ct)
-- client-side AES-256-GCM ciphertext, opaque to the server;
-- checksum_sha256 is over the ciphertext bytes.
-- DEPRECATED format 'gecko-zip-v1': payload_encrypted is server-encrypted
-- (backend EncryptionService) plaintext archive from old clients.
CREATE TABLE IF NOT EXISTS browser_profile_states (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    profile_id VARCHAR(128) NOT NULL,
    revision BIGINT NOT NULL DEFAULT 1,
    format VARCHAR(32) NOT NULL DEFAULT 'gecko-zip-v1',
    checksum_sha256 VARCHAR(64) NOT NULL,
    uncompressed_size_bytes BIGINT NOT NULL DEFAULT 0,
    compressed_size_bytes BIGINT NOT NULL DEFAULT 0,
    cookie_count INTEGER NOT NULL DEFAULT 0,
    payload_encrypted TEXT NOT NULL,
    device_name VARCHAR(255) NOT NULL DEFAULT '',
    created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),

    CONSTRAINT browser_profile_states_user_profile_unique UNIQUE (user_id, profile_id),
    CONSTRAINT browser_profile_states_profile_fk
        FOREIGN KEY (user_id, profile_id)
        REFERENCES browser_profiles (user_id, profile_id)
        ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_browser_profile_states_user_profile
    ON browser_profile_states (user_id, profile_id);

-- Row Level Security
ALTER TABLE browser_profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE browser_profile_states ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_policies
        WHERE schemaname = 'public' AND tablename = 'browser_profiles' AND policyname = 'browser_profiles_owner_all'
    ) THEN
        CREATE POLICY browser_profiles_owner_all ON browser_profiles
            FOR ALL
            USING (user_id IN (SELECT id FROM users WHERE auth_id = auth.uid()))
            WITH CHECK (user_id IN (SELECT id FROM users WHERE auth_id = auth.uid()));
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM pg_policies
        WHERE schemaname = 'public' AND tablename = 'browser_profile_states' AND policyname = 'browser_profile_states_owner_all'
    ) THEN
        CREATE POLICY browser_profile_states_owner_all ON browser_profile_states
            FOR ALL
            USING (user_id IN (SELECT id FROM users WHERE auth_id = auth.uid()))
            WITH CHECK (user_id IN (SELECT id FROM users WHERE auth_id = auth.uid()));
    END IF;
END $$;
