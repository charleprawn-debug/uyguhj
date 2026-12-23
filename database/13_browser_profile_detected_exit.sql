-- privA desktop: persist detected proxy-exit city/IP with the profile so a
-- second device shows the last known exit before its first probe.
-- Idempotent; safe to re-run. Apply before deploying the backend build that
-- selects these columns.
ALTER TABLE browser_profiles
  ADD COLUMN IF NOT EXISTS detected_city VARCHAR(128) NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS detected_ip VARCHAR(64) NOT NULL DEFAULT '';
