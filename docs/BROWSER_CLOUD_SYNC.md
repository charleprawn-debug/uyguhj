# Priva Browser Cloud Sync & AdsPower-Grade Profile Architecture

## Overview
Priva now synchronizes complete anti-detect browser profiles across Android devices through the user's KUN account:

1. **Profile Metadata & Organization**:
   - Name, group (`groupName`), notes, tags, proxy settings (credentials encrypted at rest with backend `EncryptionService`), language, timezone, and geolocation preferences.
2. **Cloud-Locked Fingerprint (`ProfileFingerprint`)**:
   - Each profile persists its exact deterministic Android device identity (`version`, `seed`, `devicePresetId`, `deviceLabel`, `userAgent`, `vendor`, `renderer`, `width`, `height`, `pixelRatio`, `platform`) in `browser_profiles.fingerprint`.
   - When opened on any phone, `BrowserIdentity.load(dir, profileId, fingerprint)` applies the identical native Gecko runtime preferences (`general.useragent.override`, `webgl.vendor-string-override`, `webgl.renderer-string-override`, etc.) without page-realm JS spoofing.
3. **Portable Gecko Session Archive (`ProfileStateArchive`, `gecko-zip-v1`)**:
   - Synchronizes `cookies.sqlite` (+ WAL/SHM), `storage/` (`ls/`, `idb/`, `.metadata*`, `storage/permanent/`, `storage.sqlite`, `storage/ls-archive.sqlite`), `webappsstore.sqlite`, `permissions.sqlite`, `content-prefs.sqlite`, `SiteSecurityServiceState.*`, `cert9.db`, `key4.db`, `pkcs11.txt`, `sessionstore*`, and `privacy-identity-v2.properties`.
   - Excludes device-Keystore-bound `browser-library-v2.enc`, disk caches, `gecko-runtime.yaml`, and lock files.
   - Embeds `browser-library-sync.json` (bookmarks, history, open tabs, theme, search engine) inside the encrypted archive, which is re-encrypted with the target phone's Android Keystore on restore.
   - Enforces SHA-256 integrity checks, zip-slip protection, entry allowlisting, and bounded sizes (15 MB compressed / 64 MB uncompressed).

## Database Migration
Apply `database/11_browser_cloud_sync.sql` in Supabase SQL Editor. It creates:
- `browser_profiles` (per-user profiles, locked fingerprint JSONB, encrypted proxy credentials, sync metadata, soft-delete tombstones).
- `browser_profile_states` (per-profile encrypted `gecko-zip-v1` archive blobs with SHA-256 checksums and revision counters).

## Backend API Endpoints (`/api/v1/me/browser-profiles`)
- `GET /api/v1/me/browser-profiles` — List active synced profiles and deleted tombstones.
- `PUT /api/v1/me/browser-profiles/:profileId` — Create/update profile metadata, encrypted proxy credentials, and locked fingerprint.
- `DELETE /api/v1/me/browser-profiles/:profileId` — Soft-delete profile and purge its cloud state archive.
- `PUT /api/v1/me/browser-profiles/:profileId/state` — Upload verified encrypted Gecko state archive (up to 15 MB compressed).
- `GET /api/v1/me/browser-profiles/:profileId/state?knownRevision=<n>` — Download encrypted Gecko state archive (short-circuits when unchanged).
