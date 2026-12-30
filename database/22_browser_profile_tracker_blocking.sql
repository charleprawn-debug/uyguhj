-- Optional per-profile local tracker blocking. Existing and legacy profiles stay off.
ALTER TABLE browser_profiles
    ADD COLUMN IF NOT EXISTS tracker_blocking_enabled BOOLEAN NOT NULL DEFAULT FALSE;
