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
 *                  encrypted with Electron safeStorage (DPAPI on Windows).
 *
 * If safeStorage is unavailable we deliberately keep secrets in memory only:
 * nothing secret is written to disk in plaintext, and the user must sign in
 * again on every launch. The portal shows a clear warning in that case.
 */
class Store {
  constructor(userDataDir, safeStorage) {
    this.dir = userDataDir;
    this.safeStorage = safeStorage || null;
    this.dataPath = path.join(userDataDir, 'data.json');
    this.secretsPath = path.join(userDataDir, 'secrets.bin');
    this.data = { version: 1, settings: { theme: 'system' }, lastEmail: '', accounts: {} };
    this.secrets = null; // { email, accessToken, refreshToken, syncKeyB64, proxyCreds: {} }
    this.secretsPersisted = false;
    this.secretsWarning = '';
  }

  get encryptionAvailable() {
    try {
      return Boolean(this.safeStorage && this.safeStorage.isEncryptionAvailable());
    } catch (_) {
      return false;
    }
  }

  load() {
    fs.mkdirSync(this.dir, { recursive: true });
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
    } else if (fs.existsSync(this.secretsPath)) {
      this.secretsWarning = 'تشفير نظام التشغيل غير متاح حاليًا، فلا يمكن قراءة الأسرار المحفوظة؛ سجّل الدخول من جديد.';
    }
    if (!this.encryptionAvailable && !this.secretsWarning) {
      this.secretsWarning = 'تشفير نظام التشغيل (safeStorage) غير متاح: لن تُحفظ التوكنات أو كلمات مرور البروكسي على القرص، وستحتاج تسجيل الدخول عند كل تشغيل.';
    }
    return this;
  }

  writeAtomic(file, contents) {
    const tmp = file + '.tmp-' + process.pid;
    fs.writeFileSync(tmp, contents);
    fs.renameSync(tmp, file);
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
      // Memory-only mode: refuse to persist secrets in plaintext.
      this.secretsPersisted = false;
      return;
    }
    const encrypted = this.safeStorage.encryptString(JSON.stringify(this.secrets));
    this.writeAtomic(this.secretsPath, encrypted);
    this.secretsPersisted = true;
  }

  setSecrets(patch) {
    this.secrets = Object.assign({}, this.secrets || {}, patch || {});
    if (!isObject(this.secrets.proxyCreds)) this.secrets.proxyCreds = {};
    this.saveSecrets();
  }

  clearSecrets() {
    this.secrets = null;
    this.saveSecrets();
  }

  /**
   * Sign-out: drop tokens and the sync key, but keep proxy credentials
   * encrypted on-device (like Android's per-account profile store) so
   * local-only profiles are not destroyed by signing out.
   */
  clearSession() {
    const proxyCreds = (this.secrets && this.secrets.proxyCreds) || {};
    this.secrets = { proxyCreds };
    this.saveSecrets();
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
        downloads: [],
        lastSyncAt: '',
        lastSyncError: '',
      };
    }
    return this.data.accounts[key];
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
      const username = copy.username !== undefined ? str(copy.username, 512) : (previous.username || '');
      const password = copy.password !== undefined ? str(copy.password, 512) : (previous.password || '');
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
    bucket.libraries[profileId] = library;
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
