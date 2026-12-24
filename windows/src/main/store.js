'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { emailHash, isObject, str } = require('./util');

/**
 * Local persistence under Electron userData.
 *
 * - data.json    : settings + per-account profiles (WITHOUT proxy credentials),
 *                  libraries, site permissions, sync metadata, download records.
 * - secrets.bin  : account tokens, the E2E sync key and proxy credentials,
 *                  encrypted with Electron safeStorage (DPAPI on Windows,
 *                  Keychain on macOS, gnome-libsecret/kwallet keyring on
 *                  Linux).
 *
 * If safeStorage is unavailable we deliberately keep secrets in memory only:
 * nothing secret is written to disk in plaintext, and the user must sign in
 * again on every launch. The portal shows a clear warning in that case.
 * On Linux, safeStorage can silently fall back to the "basic_text" backend
 * (a hardcoded password — effectively plaintext) when no keyring is
 * available; getSelectedStorageBackend() exposes that, and basic_text is
 * treated as NO encryption here: secrets are neither read nor written.
 */
class Store {
  constructor(userDataDir, safeStorage, options) {
    this.dir = userDataDir;
    this.safeStorage = safeStorage || null;
    // Injectable for tests; production always uses the host platform.
    this.platform = (options && options.platform) || process.platform;
    this.dataPath = path.join(userDataDir, 'data.json');
    this.secretsPath = path.join(userDataDir, 'secrets.bin');
    this.data = { version: 1, settings: { theme: 'system' }, lastEmail: '', accounts: {} };
    this.secrets = null; // { email, accessToken, refreshToken, syncKeyB64, proxyCreds: {} }
    this.secretsPersisted = false;
    this.secretsWarning = '';
  }

  /** Selected safeStorage backend on Linux ('basic_text', 'gnome_libsecret', …), '' elsewhere. */
  storageBackend() {
    try {
      if (this.safeStorage && typeof this.safeStorage.getSelectedStorageBackend === 'function') {
        return String(this.safeStorage.getSelectedStorageBackend() || '');
      }
    } catch (_) { /* fall through: unknown backend */ }
    return '';
  }

  get encryptionAvailable() {
    try {
      if (!this.safeStorage || !this.safeStorage.isEncryptionAvailable()) return false;
    } catch (_) {
      return false;
    }
    // basic_text encrypts with a hardcoded password: anyone can decrypt the
    // file. Refuse to persist (or trust) secrets under it, on any platform
    // that reports it. Real keyrings (gnome_libsecret, kwallet*) pass.
    return this.storageBackend() !== 'basic_text';
  }

  /** Arabic warning for memory-only secrets mode, specific per platform. */
  encryptionWarning() {
    if (this.platform === 'linux') {
      return 'لا يتوفر keyring آمن على لينكس (gnome-libsecret/kwallet) أو أن مخزن كلمات المرور مقفل: ' +
        'لن تُحفظ التوكنات أو كلمات مرور البروكسي على القرص أبدًا بنص صريح أو بتشفير وهمي (basic_text)، ' +
        'وستحتاج تسجيل الدخول عند كل تشغيل. فعّل وافتح الـ keyring (مثل GNOME Keyring) ثم أعد تشغيل privA لحفظ الجلسة.';
    }
    return 'تشفير نظام التشغيل (safeStorage) غير متاح: لن تُحفظ التوكنات أو كلمات مرور البروكسي على القرص، وستحتاج تسجيل الدخول عند كل تشغيل.';
  }

  load() {
    fs.mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    try {
      const parsed = JSON.parse(fs.readFileSync(this.dataPath, 'utf8'));
      if (isObject(parsed)) {
        this.data = Object.assign(this.data, parsed);
        if (!isObject(this.data.accounts)) this.data.accounts = {};
        if (!isObject(this.data.settings)) this.data.settings = { theme: 'system' };
      }
    } catch (error) {
      if (error.code !== 'ENOENT') {
        // Never silently wipe a corrupt store: keep a copy for recovery.
        try { fs.renameSync(this.dataPath, this.dataPath + '.corrupt-' + Date.now()); } catch (_) {}
        this.secretsWarning = 'تعذّرت قراءة البيانات المحلية؛ نُقلت نسخة منها جانبًا ولم تُحذف.';
      }
    }
    if (this.encryptionAvailable) {
      try {
        const raw = fs.readFileSync(this.secretsPath);
        const json = this.safeStorage.decryptString(raw);
        const parsed = JSON.parse(json);
        if (isObject(parsed)) {
          this.secrets = parsed;
          this.secretsPersisted = true;
        }
      } catch (error) {
        if (error.code !== 'ENOENT') {
          this.secretsWarning = 'تعذّر فك تشفير الأسرار المحفوظة على هذا الجهاز؛ سجّل الدخول من جديد.';
        }
      }
    } else if (fs.existsSync(this.secretsPath) && this.platform !== 'linux') {
      this.secretsWarning = 'تشفير نظام التشغيل غير متاح حاليًا، فلا يمكن قراءة الأسرار المحفوظة؛ سجّل الدخول من جديد.';
    }
    // Tighten permissions on pre-existing files where the OS supports it
    // (POSIX modes; a no-op on Windows). data.json holds profile metadata
    // and libraries, secrets.bin the encrypted tokens/credentials.
    for (const file of [this.dataPath, this.secretsPath]) {
      try { fs.chmodSync(file, 0o600); } catch (_) {}
    }
    if (!this.encryptionAvailable) {
      // Always surface why secrets are memory-only (on Linux: no keyring),
      // even alongside another warning such as a corrupt data.json.
      const warning = this.encryptionWarning();
      if (!this.secretsWarning) this.secretsWarning = warning;
      else if (!this.secretsWarning.includes(warning)) {
        this.secretsWarning += ' ' + warning;
      }
    }
    return this;
  }

  writeAtomic(file, contents) {
    const tmp = file + '.tmp-' + process.pid;
    // 0600 from creation (not just after rename) so the temp file is never
    // world-readable; chmod after rename covers a pre-existing tmp file
    // whose mode writeFileSync would otherwise keep. POSIX only in effect.
    try { fs.unlinkSync(tmp); } catch (_) {}
    fs.writeFileSync(tmp, contents, { mode: 0o600 });
    try { fs.chmodSync(tmp, 0o600); } catch (_) {}
    fs.renameSync(tmp, file);
    try { fs.chmodSync(file, 0o600); } catch (_) {}
  }

  /** Removes secrets.bin unconditionally, even in basic_text/memory-only mode. */
  deleteSecretsFile() {
    try { fs.unlinkSync(this.secretsPath); } catch (_) {}
    this.secretsPersisted = false;
  }

  saveData() {
    this.writeAtomic(this.dataPath, JSON.stringify(this.data, null, 2));
  }

  saveSecrets() {
    if (!this.secrets) {
      this.secretsPersisted = false;
      try { fs.unlinkSync(this.secretsPath); } catch (_) {}
      return;
    }
    if (!this.encryptionAvailable) {
      // Memory-only mode: refuse to persist secrets in plaintext (or under
      // Linux basic_text, which is plaintext-equivalent). Keep the reason
      // visible in the portal even if it appeared after load().
      this.secretsPersisted = false;
      this.secretsWarning = this.encryptionWarning();
      return;
    }
    const encrypted = this.safeStorage.encryptString(JSON.stringify(this.secrets));
    this.writeAtomic(this.secretsPath, encrypted);
    this.secretsPersisted = true;
    // A successful encrypted save resolves the encryption warnings (but not
    // unrelated ones, e.g. a corrupt data.json kept aside for recovery).
    if (/keyring|safeStorage|فك تشفير الأسرار/.test(this.secretsWarning)) {
      this.secretsWarning = '';
    }
  }

  setSecrets(patch) {
    const patchObj = patch || {};
    const nextEmail = typeof patchObj.email === 'string'
      ? patchObj.email.trim().toLowerCase() : '';
    const currentEmail = this.secrets && typeof this.secrets.email === 'string'
      ? this.secrets.email.trim().toLowerCase() : '';
    if (nextEmail && nextEmail !== currentEmail) {
      // Account switch (including a fresh launch where a previous account's
      // secrets.bin exists but could not be read, e.g. Linux basic_text):
      // the old file must not survive with the previous account's tokens,
      // sync key and proxy credentials. Delete it before saving the new
      // session; in memory-only mode it then stays deleted.
      this.deleteSecretsFile();
      // Proxy credentials are keyed by account hash; keep only the signing-in
      // account's, never carry another account's credentials into its session.
      const prefix = emailHash(nextEmail) + ':';
      const carried = isObject(patchObj.proxyCreds)
        ? patchObj.proxyCreds
        : ((this.secrets && this.secrets.proxyCreds) || {});
      const filtered = {};
      for (const [key, value] of Object.entries(carried)) {
        if (key.startsWith(prefix)) filtered[key] = value;
      }
      patchObj.proxyCreds = filtered;
      if (!currentEmail) this.secrets = { proxyCreds: filtered };
    }
    this.secrets = Object.assign({}, this.secrets || {}, patchObj);
    if (!isObject(this.secrets.proxyCreds)) this.secrets.proxyCreds = {};
    this.saveSecrets();
  }

  clearSecrets() {
    this.secrets = null;
    this.saveSecrets();
  }

  /**
   * Sign-out: drop tokens and the sync key AND delete secrets.bin from disk
   * unconditionally — including Linux basic_text / memory-only mode, where
   * saveSecrets() alone would leave a previous (possibly readable) file in
   * place. Proxy credentials survive only in memory for a same-account
   * sign-in during this run; they are not re-persisted after logout, so a
   * restart after logout requires the cloud copy / re-entry. That is the
   * deliberate trade-off of deleting the file.
   */
  clearSession() {
    const proxyCreds = (this.secrets && this.secrets.proxyCreds) || {};
    this.secrets = { proxyCreds };
    this.deleteSecretsFile();
  }

  get settings() {
    return this.data.settings;
  }

  saveSettings(patch) {
    this.data.settings = Object.assign({}, this.data.settings, patch || {});
    this.saveData();
    return this.data.settings;
  }

  account(email) {
    const key = emailHash(email);
    if (!isObject(this.data.accounts[key])) {
      this.data.accounts[key] = {
        email: str(email, 320).trim().toLowerCase(),
        profiles: [],
        libraries: {},
        permissions: {},
        syncMeta: {},
        // Local tombstones: profiles deleted on this device whose cloud
        // delete has not succeeded yet. Kept outside syncMeta (which is
        // wiped with the profile) so sync retries the delete and deferred
        // uploads can never resurrect the profile.
        pendingDeletes: {},
        // Deletes confirmed by the cloud but not yet seen in a cloud list:
        // a sync whose snapshot predates the delete must not resurrect the
        // profile from the stale row. Cleared when a list confirms the
        // tombstone, on explicit re-save, or after expiry in sync.
        recentDeletes: {},
        downloads: [],
        lastSyncAt: '',
        lastSyncError: '',
      };
    }
    const bucket = this.data.accounts[key];
    // Migrate buckets written by older builds.
    if (!Array.isArray(bucket.profiles)) bucket.profiles = [];
    if (!isObject(bucket.libraries)) bucket.libraries = {};
    if (!isObject(bucket.permissions)) bucket.permissions = {};
    if (!isObject(bucket.syncMeta)) bucket.syncMeta = {};
    if (!isObject(bucket.pendingDeletes)) bucket.pendingDeletes = {};
    if (!isObject(bucket.recentDeletes)) bucket.recentDeletes = {};
    return bucket;
  }

  markPendingDelete(email, profileId) {
    const bucket = this.account(email);
    bucket.pendingDeletes[profileId] = { deletedAt: Date.now() };
    bucket.recentDeletes[profileId] = { deletedAt: Date.now() };
    this.saveData();
  }

  recentDeleteAt(email, profileId) {
    const entry = this.account(email).recentDeletes[profileId];
    return entry ? Number(entry.deletedAt) || 0 : 0;
  }

  clearRecentDelete(email, profileId) {
    const bucket = this.account(email);
    if (bucket.recentDeletes[profileId]) {
      delete bucket.recentDeletes[profileId];
      this.saveData();
    }
  }

  clearPendingDelete(email, profileId) {
    const bucket = this.account(email);
    if (bucket.pendingDeletes[profileId]) {
      delete bucket.pendingDeletes[profileId];
      this.saveData();
    }
  }

  isPendingDelete(email, profileId) {
    return Boolean(this.account(email).pendingDeletes[profileId]);
  }

  pendingDeleteIds(email) {
    return Object.keys(this.account(email).pendingDeletes);
  }

  credKey(email, profileId) {
    return emailHash(email) + ':' + profileId;
  }

  /** Profiles with proxy credentials merged back from the encrypted secrets. */
  getProfiles(email) {
    const bucket = this.account(email);
    const creds = (this.secrets && this.secrets.proxyCreds) || {};
    return bucket.profiles.map((profile) => {
      const stored = creds[this.credKey(email, profile.id)] || {};
      return Object.assign({}, profile, {
        username: profile.username || stored.username || '',
        password: stored.password || '',
      });
    });
  }

  /**
   * Persists profiles, moving proxy credentials into the encrypted secrets.
   * A profile whose password field is undefined keeps its stored password;
   * an explicit empty string clears it.
   */
  setProfiles(email, profiles) {
    const bucket = this.account(email);
    if (!this.secrets) this.secrets = { proxyCreds: {} };
    if (!isObject(this.secrets.proxyCreds)) this.secrets.proxyCreds = {};
    const seen = new Set();
    bucket.profiles = (profiles || []).map((profile) => {
      const copy = Object.assign({}, profile);
      const key = this.credKey(email, copy.id);
      seen.add(key);
      const previous = this.secrets.proxyCreds[key] || {};
      // Never truncate credentials silently: length limits are enforced with
      // a clear error at save/validation time, storage keeps the exact value.
      const username = copy.username !== undefined ? String(copy.username || '') : (previous.username || '');
      const password = copy.password !== undefined ? String(copy.password || '') : (previous.password || '');
      if (username || password) this.secrets.proxyCreds[key] = { username, password };
      else delete this.secrets.proxyCreds[key];
      delete copy.username;
      delete copy.password;
      return copy;
    });
    // Drop credentials of profiles that no longer exist for this account.
    const prefix = emailHash(email) + ':';
    for (const key of Object.keys(this.secrets.proxyCreds)) {
      if (key.startsWith(prefix) && !seen.has(key)) delete this.secrets.proxyCreds[key];
    }
    this.saveSecrets();
    this.saveData();
  }

  getLibrary(email, profileId) {
    const bucket = this.account(email);
    return isObject(bucket.libraries[profileId]) ? bucket.libraries[profileId] : null;
  }

  setLibrary(email, profileId, library) {
    const bucket = this.account(email);
    const next = isObject(library) ? library : {};
    if (!Number(next.updatedAt)) {
      // An unstamped empty library is the explicit "clear browsing data"
      // write (main clears with a fresh default library). Stamp it and
      // record a pending clear so account sync uploads the empty library
      // instead of adopting the cloud copy back over the clear, and state
      // download does not rebound cookies/library from the cloud.
      const empty = !(Array.isArray(next.bookmarks) && next.bookmarks.length) &&
        !(Array.isArray(next.history) && next.history.length) &&
        !(Array.isArray(next.tabs) && next.tabs.length) &&
        !(Array.isArray(next.downloads) && next.downloads.length);
      next.updatedAt = Date.now();
      if (empty && !this.isPendingDelete(email, profileId)) {
        const meta = this.syncMeta(email, profileId);
        meta.pendingDataClear = true;
        meta.pendingStateClear = true;
        meta.pendingProfileUpload = true;
        meta.windowsPlainChecksum = '';
      }
    }
    bucket.libraries[profileId] = next;
    this.saveData();
  }

  deleteProfileData(email, profileId) {
    const bucket = this.account(email);
    delete bucket.libraries[profileId];
    delete bucket.permissions[profileId];
    delete bucket.syncMeta[profileId];
    this.saveData();
  }

  getPermissions(email, profileId) {
    const bucket = this.account(email);
    if (!isObject(bucket.permissions[profileId])) bucket.permissions[profileId] = {};
    return bucket.permissions[profileId];
  }

  setPermission(email, profileId, origin, permission, allowed) {
    const perms = this.getPermissions(email, profileId);
    if (!isObject(perms[origin])) perms[origin] = {};
    perms[origin][permission] = Boolean(allowed);
    this.saveData();
  }

  syncMeta(email, profileId) {
    const bucket = this.account(email);
    if (!isObject(bucket.syncMeta[profileId])) bucket.syncMeta[profileId] = {};
    return bucket.syncMeta[profileId];
  }

  saveSyncMeta(email, profileId, patch) {
    const meta = this.syncMeta(email, profileId);
    Object.assign(meta, patch || {});
    this.saveData();
    return meta;
  }
}

module.exports = { Store };
