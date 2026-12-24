'use strict';
const os = require('node:os');
const cryptoLib = require('../lib/crypto');
const fingerprintLib = require('../lib/fingerprint');
const libraryLib = require('../lib/library');
const stateLib = require('../lib/state');
const { isObject, str, toBuffer, arabicError, hostPlatformLabel } = require('./util');

// Wire format name kept for protocol compatibility: the desktop state slot
// is shared by Windows and Linux (see platform: 'windows' below).
const WINDOWS_STATE_FORMAT = 'windows-state-v2-e2e';
// Size limits shared with the backend (backend/src/routes/browserProfiles.ts)
// and the Express body limits (backend/src/index.ts: 1 MB profile PUT,
// 24 MB state PUT). The client fits/trims or fails with a clear Arabic error
// BEFORE sending a request the server is guaranteed to reject, so an
// oversized library/state can never become a permanent silent sync failure.
const MAX_LIBRARY_ENVELOPE_BYTES = 700 * 1024; // backend cap: 768 KB
const MAX_PROFILE_BODY_BYTES = 950 * 1024; // Express profile PUT limit: 1 MB
const MAX_COMPRESSED_STATE_BYTES = 15 * 1024 * 1024; // backend state cap
const MAX_STATE_BODY_BYTES = 23 * 1024 * 1024; // Express state PUT limit: 24 MB

function proxyIdentity(profile) {
  if (!isObject(profile)) return '';
  return [profile.proxyId || 'manual', profile.protocol || '', profile.host || '',
    Number(profile.port) || 0, profile.username || ''].join('|');
}

function isEmptyLibrary(library) {
  if (!isObject(library)) return true;
  return !(Array.isArray(library.bookmarks) && library.bookmarks.length) &&
    !(Array.isArray(library.history) && library.history.length) &&
    !(Array.isArray(library.tabs) && library.tabs.length) &&
    !(Array.isArray(library.downloads) && library.downloads.length);
}

/** Sync device label with the real host OS, e.g. "zorin-pc (Linux)". */
function deviceName(platform = process.platform, hostname = os.hostname()) {
  const label = hostPlatformLabel(platform);
  const name = str(hostname, 80).trim();
  return (name ? name + ' (' + label + ')' : label).slice(0, 120);
}

/**
 * Local filesystem path for a synced download URI, or '' when the URI is
 * not a path this desktop could open: Windows drive/UNC paths, Linux (and
 * other POSIX) absolute paths such as /home/user/Downloads/file.pdf, and
 * file:// URLs for either. Android forms (content://, /storage/…,
 * /data/user/…) deliberately yield '' — they are not local desktop files.
 */
function downloadPathFromUri(uri) {
  const value = str(uri, 4096);
  if (!value || /[\u0000-\u001f\u007f]/.test(value)) return '';
  if (/^[A-Za-z]:[\\/]/.test(value) || value.startsWith('\\\\')) return value;
  if (/^file:\/\//i.test(value)) {
    try {
      const url = new URL(value);
      if (url.hostname && url.hostname !== 'localhost') return '';
      const pathname = decodeURIComponent(url.pathname);
      if (/^\/[A-Za-z]:[\\/]/.test(pathname)) return pathname.slice(1); // file:///C:/…
      return pathname.startsWith('/') ? pathname : '';
    } catch (_) {
      return '';
    }
  }
  if (value.startsWith('/') && !value.startsWith('//')) {
    if (/^\/(storage|sdcard|data\/user)\//.test(value)) return ''; // Android-only paths
    return value;
  }
  return '';
}

/**
 * Internal library shape = lib/library shape (Android-compatible:
 * bookmarks/history {url,title,time}, tabs, theme, searchEngine,
 * desktopMode, downloads) plus local-only homePage/updatedAt and richer
 * local download records. encodeLibraryValue maps back to the wire shape.
 */
function normalizeLibrary(value) {
  const base = libraryLib.defaultLibrary();
  const lib = Object.assign({}, base, {
    desktopMode: true, // desktop (Windows/Linux) default; Android default is mobile mode
    homePage: '',
    updatedAt: 0,
  });
  if (!isObject(value)) return lib;
  const settings = isObject(value.settings) ? value.settings : {};
  const pages = (items) => (Array.isArray(items) ? items : [])
    .filter((item) => isObject(item) && str(item.url, 8192))
    .map((item) => ({
      url: str(item.url, 8192),
      title: str(item.title, 300),
      time: Number(item.time || item.addedAt || item.visitedAt) || 0,
    }))
    .slice(0, 500);
  lib.bookmarks = pages(value.bookmarks);
  lib.history = pages(value.history);
  const tabs = Array.isArray(value.tabs) ? value.tabs : value.openTabs;
  lib.tabs = (Array.isArray(tabs) ? tabs : [])
    .filter((tab) => isObject(tab) && str(tab.url, 8192))
    .map((tab) => {
      const entry = { url: str(tab.url, 8192), title: str(tab.title, 300) };
      if (tab.pinned === true) entry.pinned = true;
      return entry;
    })
    .slice(0, 24);
  lib.zoomByOrigin = libraryLib.sanitizeZoomByOrigin
    ? libraryLib.sanitizeZoomByOrigin(value.zoomByOrigin)
    : {};
  lib.downloads = (Array.isArray(value.downloads) ? value.downloads : [])
    .filter(isObject)
    .map((record) => {
      if (record.path || record.state) return record; // local rich record
      const uri = str(record.uri, 4096);
      return {
        id: uri || str(record.name, 200) + ':' + (Number(record.time) || 0),
        name: str(record.name, 200),
        path: downloadPathFromUri(uri),
        uri,
        url: str(record.sourceUrl, 4096),
        totalBytes: Number(record.sizeBytes) || 0,
        receivedBytes: Number(record.sizeBytes) || 0,
        state: 'completed',
        startedAt: Number(record.time) || 0,
        finishedAt: Number(record.time) || 0,
      };
    })
    .slice(0, 200);
  lib.selectedTab = Number.isInteger(value.selectedTab) ? value.selectedTab : 0;
  lib.theme = ['system', 'dark', 'light'].includes(value.theme || settings.theme)
    ? (value.theme || settings.theme) : 'system';
  lib.searchEngine = ['google', 'duckduckgo', 'brave'].includes(value.searchEngine || settings.searchEngine)
    ? (value.searchEngine || settings.searchEngine) : 'google';
  lib.restoreTabs = value.restoreTabs !== false;
  lib.rememberHistory = value.rememberHistory !== false;
  lib.desktopMode = typeof value.desktopMode === 'boolean'
    ? value.desktopMode
    : (typeof settings.desktopMode === 'boolean' ? settings.desktopMode : true);
  lib.homePage = str(value.homePage || settings.homePage, 4096);
  lib.updatedAt = Number(value.updatedAt) || 0;
  return lib;
}

function defaultLibraryValue() {
  return normalizeLibrary(null);
}

function decodeLibraryValue(profileId, value) {
  if (!value) return null;
  if (typeof value === 'string') {
    return normalizeLibrary(libraryLib.decodeLibrary(profileId, value));
  }
  if (isObject(value)) return normalizeLibrary(value); // legacy plaintext object
  return null;
}

/**
 * Trims a library copy until its E2E envelope fits the backend cap.
 * Oldest history goes first, then downloads, then oldest bookmarks; tabs and
 * settings are kept. The local library in the store is untouched — only the
 * wire copy is trimmed, deterministically, so upload never fails forever
 * with 413. (Adopting the trimmed cloud copy on another device loses the
 * trimmed oldest entries there; that is the price of the server cap.)
 */
function fitLibraryForWire(profileId, library, encryptEnvelope) {
  const lib = normalizeLibrary(library);
  const fits = (candidate) => {
    const envelope = encryptEnvelope
      ? encryptEnvelope(candidate)
      : { e2e: 'v2', data: 'x'.repeat(Math.ceil(Buffer.byteLength(encodeLibraryValueRaw(profileId, candidate), 'utf8') * 4 / 3) + 64) };
    return Buffer.byteLength(JSON.stringify(envelope), 'utf8') <= MAX_LIBRARY_ENVELOPE_BYTES;
  };
  if (fits(lib)) return lib;
  const byOldest = (items) => items.slice().sort((a, b) => (a.time || 0) - (b.time || 0));
  for (const field of ['history', 'downloads', 'bookmarks']) {
    while (lib[field].length && !fits(lib)) {
      const drop = Math.max(1, Math.ceil(lib[field].length / 4));
      const keep = new Set(byOldest(lib[field]).slice(drop));
      lib[field] = lib[field].filter((item) => keep.has(item));
    }
    if (fits(lib)) return lib;
  }
  // Last resort: cap over-long URLs/titles in the wire copy.
  for (const field of ['bookmarks', 'history', 'tabs']) {
    lib[field] = lib[field].map((item) => ({
      ...item, url: str(item.url, 2048), title: str(item.title, 120),
    }));
  }
  return lib;
}

function encodeLibraryValueRaw(profileId, lib) {
  return libraryLib.encodeLibrary(profileId, {
    bookmarks: lib.bookmarks,
    history: lib.history,
    tabs: lib.tabs,
    selectedTab: lib.selectedTab,
    theme: lib.theme,
    searchEngine: lib.searchEngine,
    restoreTabs: lib.restoreTabs,
    rememberHistory: lib.rememberHistory,
    desktopMode: lib.desktopMode,
    downloads: lib.downloads.map((record) => ({
      name: str(record.name, 200),
      uri: str(record.uri || record.path, 4096),
      sourceUrl: str(record.url || record.sourceUrl, 4096),
      mimeType: str(record.mimeType, 120),
      sizeBytes: Number(record.totalBytes || record.receivedBytes || record.sizeBytes) || 0,
      time: Number(record.finishedAt || record.startedAt || record.time) || 0,
    })).filter((record) => record.uri),
  });
}

function encodeLibraryValue(profileId, library) {
  return encodeLibraryValueRaw(profileId, fitLibraryForWire(profileId, library, null));
}

/**
 * Cloud sync: profile records + E2E library envelope + desktop state
 * (cookies + library) encrypted with the password-derived sync key.
 * The server only ever stores ciphertext for credentials, library and state.
 */
class SyncService {
  constructor(options) {
    this.store = options.store;
    this.api = options.api;
    this.getEmail = options.getEmail;
    this.onProfileDeletedRemotely = options.onProfileDeletedRemotely || (() => {});
  }

  email() {
    return this.getEmail() || '';
  }

  syncKey() {
    const secrets = this.store.secrets || {};
    if (!secrets.syncKeyB64) {
      throw new Error('يلزم تسجيل الدخول من جديد لتفعيل التشفير الطرف-لطرف للمزامنة.');
    }
    return Buffer.from(secrets.syncKeyB64, 'base64');
  }

  encryptCredential(profileId, value) {
    if (!value) return '';
    return cryptoLib.encryptString(this.syncKey(), value, 'proxy-credential:' + profileId);
  }

  decryptCredential(profileId, value) {
    const text = str(value, 8192);
    if (!text) return '';
    if (cryptoLib.isEncryptedString(text)) {
      return cryptoLib.decryptString(this.syncKey(), text, 'proxy-credential:' + profileId);
    }
    return text; // legacy plaintext from very old clients
  }

  libraryEnvelope(profileId, library) {
    const fitted = fitLibraryForWire(profileId, library, (candidate) =>
      cryptoLib.encryptLibraryJson(
        profileId, encodeLibraryValueRaw(profileId, candidate), this.syncKey()));
    const json = encodeLibraryValueRaw(profileId, fitted);
    // lib/crypto: encryptLibraryJson(profileId, jsonString, key)
    const envelope = cryptoLib.encryptLibraryJson(profileId, json, this.syncKey());
    if (Buffer.byteLength(JSON.stringify(envelope), 'utf8') > MAX_LIBRARY_ENVELOPE_BYTES) {
      throw new Error('مكتبة هذا الملف أكبر من حد المزامنة السحابية حتى بعد تقليص أقدم عناصر السجل؛ لم تُرفع نسخة ناقصة بصمت.');
    }
    return envelope;
  }

  assertNotPendingDelete(email, profileId) {
    if (this.store.isPendingDelete && this.store.isPendingDelete(email, profileId)) {
      const error = new Error('هذا الملف محذوف محليًا وبانتظار تأكيد الحذف السحابي؛ لن يُرفع أو يُحيا من جديد.');
      error.code = 'PROFILE_PENDING_DELETE';
      throw error;
    }
  }

  assertLibraryUploadAllowed(email, profileId, options) {
    const meta = this.store.syncMeta(email, profileId);
    if (meta.libraryDecryptBlocked && !(options && options.forceLibraryOverwrite)) {
      const error = new Error(
        'تعذّر فك تشفير مكتبة هذا الملف السحابية سابقًا، فأوقفنا أي رفع فوقها حتى لا تضيع. ' +
        'لن تُستأنف مزامنة المكتبة إلا بعد حل صريح (تسجيل دخول بكلمة المرور الصحيحة ثم مزامنة ناجحة، أو تأكيد استبدالها صراحةً).');
      error.code = 'LIBRARY_DECRYPT_BLOCKED';
      throw error;
    }
  }

  decodeLibraryEnvelope(profileId, envelope) {
    if (!isObject(envelope) || !Object.keys(envelope).length) return null;
    if (envelope.e2e === 'v2') {
      // lib/crypto: decryptLibraryJson(profileId, envelope, key) -> JSON string
      const json = cryptoLib.decryptLibraryJson(profileId, envelope, this.syncKey());
      return decodeLibraryValue(profileId, json);
    }
    // Legacy plaintext library object.
    return normalizeLibrary(decodeLibraryValue(profileId, envelope));
  }

  profileToWire(profile, library, options) {
    const body = {
      name: profile.name,
      groupName: profile.groupName || '',
      notes: profile.notes || '',
      tags: Array.isArray(profile.tags) ? profile.tags : [],
      proxyId: profile.proxyId || 'manual',
      protocol: profile.protocol || 'socks5',
      host: profile.host || '',
      port: Number(profile.port) || 0,
      username: this.encryptCredential(profile.id, profile.username || ''),
      password: this.encryptCredential(profile.id, profile.password || ''),
      languageMode: profile.languageMode || 'auto',
      language: profile.language || '',
      timeZoneMode: profile.timeZoneMode || 'auto',
      timeZone: profile.timeZone || '',
      locationMode: profile.locationMode || 'auto',
      latitude: profile.latitude || '',
      longitude: profile.longitude || '',
      detectedCountry: profile.detectedCountry || '',
      detectedCity: profile.detectedCity || '',
      detectedCountryCode: profile.detectedCountryCode || '',
      detectedLocale: profile.detectedLocale || '',
      detectedTimeZone: profile.detectedTimeZone || '',
      detectedLatitude: profile.detectedLatitude || '',
      detectedLongitude: profile.detectedLongitude || '',
      detectedIp: profile.detectedIp || '',
      deviceName: deviceName(),
    };
    // Omit fingerprint when absent: the backend preserves the stored one
    // instead of a null/empty value silently clearing the locked fingerprint.
    if (isObject(profile.fingerprint)) body.fingerprint = profile.fingerprint;
    // Explicit resurrection of a tombstoned profile is opt-in only; a stale
    // device uploading normally must never revive a deleted profile.
    if (options && options.resurrect) body.resurrect = true;
    if (library) body.library = this.libraryEnvelope(profile.id, library);
    return body;
  }

  profileFromWire(row) {
    const updatedMs = row.updatedAt ? Date.parse(row.updatedAt) : 0;
    let fingerprint = row.fingerprint || null;
    if (fingerprint) {
      try {
        const parsed = fingerprintLib.parseFingerprint(fingerprint);
        if (isObject(parsed) && isObject(parsed.android)) {
          fingerprint = fingerprintLib.buildFingerprintPayload({
            android: parsed.android,
            windows: parsed.windows || null,
          });
        }
      } catch (_) { /* keep raw payload */ }
    }
    return {
      id: str(row.id, 128),
      name: str(row.name, 200),
      groupName: str(row.groupName, 120),
      notes: str(row.notes, 2000),
      tags: Array.isArray(row.tags) ? row.tags.map((t) => str(t, 60)).filter(Boolean) : [],
      proxyId: str(row.proxyId, 128) || 'manual',
      protocol: str(row.protocol, 20) || 'socks5',
      host: str(row.host, 255),
      port: Number(row.port) || 0,
      username: this.decryptCredential(row.id, row.username),
      password: this.decryptCredential(row.id, row.password),
      languageMode: str(row.languageMode, 20) || 'auto',
      language: str(row.language, 200),
      timeZoneMode: str(row.timeZoneMode, 20) || 'auto',
      timeZone: str(row.timeZone, 64),
      locationMode: str(row.locationMode, 20) || 'auto',
      latitude: str(row.latitude, 40),
      longitude: str(row.longitude, 40),
      detectedCountry: str(row.detectedCountry, 120),
      detectedCity: str(row.detectedCity, 120),
      detectedCountryCode: str(row.detectedCountryCode, 8),
      detectedLocale: str(row.detectedLocale, 40),
      detectedTimeZone: str(row.detectedTimeZone, 64),
      detectedLatitude: str(row.detectedLatitude, 40),
      detectedLongitude: str(row.detectedLongitude, 40),
      detectedIp: str(row.detectedIp, 64),
      fingerprint,
      syncVersion: Number(row.syncVersion) || 1,
      stateRevision: Number(row.stateRevision) || 0,
      stateSha256: str(row.stateSha256, 128),
      stateSizeBytes: Number(row.stateSizeBytes) || 0,
      stateCookieCount: Number(row.stateCookieCount) || 0,
      stateSyncedAt: str(row.stateSyncedAt, 64),
      lastDeviceName: str(row.lastDeviceName, 120),
      updatedAt: Number.isFinite(updatedMs) ? updatedMs : 0,
    };
  }

  /**
   * Uploads one profile record (+ library envelope when given).
   * Concurrency/deletion rules:
   * - A pending-delete tombstone (or a profile no longer in the store)
   *   blocks the upload: a deferred library upload must never resurrect a
   *   deleted profile.
   * - A library whose cloud copy previously failed to decrypt blocks any
   *   library upload over it until explicit resolution
   *   (options.forceLibraryOverwrite, or a later successful decrypt).
   * - Edits/library changes made while the request is in flight win over
   *   the server echo and stay queued (pendingProfileUpload).
   */
  async uploadProfile(inputProfile, library, options) {
    const opts = options || {};
    const email = this.email();
    this.assertNotPendingDelete(email, inputProfile.id);
    if (library) this.assertLibraryUploadAllowed(email, inputProfile.id, opts);
    // Prefer the freshest stored copy so a debounced library upload from an
    // open window cannot overwrite newer profile edits with stale fields.
    const storedBefore = this.store.getProfiles(email).find((p) => p.id === inputProfile.id);
    if (!storedBefore && !opts.allowCreate) {
      const error = new Error('هذا الملف لم يعد موجودًا محليًا (حُذف؟)؛ أوقفنا رفعه حتى لا يُحيا من جديد.');
      error.code = 'PROFILE_NOT_LOCAL';
      throw error;
    }
    const profile = storedBefore && (storedBefore.updatedAt || 0) > (inputProfile.updatedAt || 0)
      ? storedBefore
      : inputProfile;
    const libraryBefore = this.store.getLibrary(email, profile.id);
    const libraryStampBefore = Math.max(
      Number(library && library.updatedAt) || 0,
      Number(libraryBefore && libraryBefore.updatedAt) || 0,
    );
    const body = this.profileToWire(profile, library, opts);
    if (Buffer.byteLength(JSON.stringify(body), 'utf8') > MAX_PROFILE_BODY_BYTES) {
      throw new Error('بيانات هذا الملف أكبر من حد الخادم للرفع الواحد؛ لم تُرسل نسخة مقصوصة بصمت. قلّل الملاحظات/المكتبة ثم حاول مجددًا.');
    }
    const savedRow = await this.api.upsertBrowserProfile(profile.id, body);
    const saved = this.profileFromWire(Object.assign({}, savedRow, { id: profile.id }));
    // Deleted (or delete-queued) while the request was in flight: the local
    // deletion wins; do not write the echo back into the store.
    const current = this.store.getProfiles(email).find((p) => p.id === profile.id);
    if (!current || (this.store.isPendingDelete && this.store.isPendingDelete(email, profile.id))) {
      return Object.assign({}, profile, { deletedDuringUpload: true });
    }
    if ((current.updatedAt || 0) > (profile.updatedAt || 0)) {
      // Edited during the upload: keep the newer local edit queued.
      this.store.saveSyncMeta(email, profile.id, { pendingProfileUpload: true });
      return current;
    }
    // Server echoes may omit fields; never let an echo erase local data.
    // Detected geo only carries over for the same proxy identity.
    const sameProxy = proxyIdentity(saved) === proxyIdentity(profile) ||
      (!saved.host && profile.proxyId !== 'direct');
    const merged = Object.assign({}, profile, saved, {
      username: profile.username || '',
      password: profile.password || '',
      fingerprint: saved.fingerprint || profile.fingerprint,
      detectedCity: saved.detectedCity || (sameProxy ? profile.detectedCity || '' : ''),
      detectedIp: saved.detectedIp || (sameProxy ? profile.detectedIp || '' : ''),
      updatedAt: Math.max(saved.updatedAt || 0, profile.updatedAt || 0),
    });
    const profiles = this.store.getProfiles(email);
    const index = profiles.findIndex((p) => p.id === profile.id);
    if (index >= 0) profiles[index] = merged; else profiles.unshift(merged);
    this.store.setProfiles(email, profiles);
    const libraryNow = this.store.getLibrary(email, profile.id);
    const libraryChangedDuring = Math.max(
      Number(library && library.updatedAt) || 0,
      Number(libraryNow && libraryNow.updatedAt) || 0,
    ) > libraryStampBefore;
    const metaPatch = {
      pendingProfileUpload: libraryChangedDuring,
      lastError: '',
    };
    if (library && !libraryChangedDuring) {
      // A successful library upload propagates the current (possibly
      // explicitly cleared) library, so the pending-clear is resolved.
      metaPatch.pendingDataClear = false;
      if (opts.forceLibraryOverwrite) metaPatch.libraryDecryptBlocked = false;
    }
    this.store.saveSyncMeta(email, profile.id, metaPatch);
    return merged;
  }

  /** Retries queued local deletes against the cloud. Returns deleted ids. */
  async retryPendingDeletes(email, errors, alreadyAttempted) {
    const done = new Set();
    for (const id of this.store.pendingDeleteIds(email)) {
      if (alreadyAttempted && alreadyAttempted.has(id)) continue;
      if (alreadyAttempted) alreadyAttempted.add(id);
      try {
        await this.api.deleteBrowserProfile(id);
        this.store.clearPendingDelete(email, id);
        this.store.deleteProfileData(email, id);
        done.add(id);
      } catch (error) {
        errors.push('حذف ملف محلي ما زال بانتظار تأكيد السحابة؛ لن يُحيا ولن يُرفع حتى ينجح الحذف. (' +
          arabicError(error, 'تعذّر الاتصال') + ')');
      }
    }
    return done;
  }

  /**
   * Full account sync: fetch cloud profiles, honour tombstones, merge by
   * updatedAt (newer wins), upload local-only / locally-newer profiles and
   * adopt cloud libraries when they are newer than the local copy.
   *
   * Anything created/edited/deleted locally WHILE the sync runs wins over
   * the sync snapshot: the final write merges by id/updatedAt against the
   * current store, pending-delete tombstones exclude profiles, and local
   * changes made during the sync stay queued for the next upload instead
   * of being overwritten by the snapshot result.
   */
  async syncAccount() {
    const email = this.email();
    if (!email) throw new Error('سجّل الدخول أولًا.');
    const startedAt = Date.now();
    const bucket = this.store.account(email);
    const errors = [];
    let uploaded = 0;
    let downloaded = 0;
    let deferred = 0;

    const attemptedDeletes = new Set();
    const deleted = await this.retryPendingDeletes(email, errors, attemptedDeletes);
    const cloud = await this.api.listBrowserProfiles();
    for (const id of cloud.deletedIds) deleted.add(id);
    const local = this.store.getProfiles(email);
    const localById = new Map(local.map((p) => [p.id, p]));
    const result = [];
    const resultIds = new Set();
    const pushResult = (profile) => {
      if (!profile || resultIds.has(profile.id)) return;
      resultIds.add(profile.id);
      result.push(profile);
    };

    for (const id of deleted) {
      this.store.clearPendingDelete(email, id);
      this.store.clearRecentDelete(email, id);
      if (localById.has(id)) {
        this.onProfileDeletedRemotely(id);
        this.store.deleteProfileData(email, id);
        localById.delete(id);
      }
    }

    const cloudIds = new Set();
    const uploadedEchoAt = new Map();
    for (const row of cloud.profiles) {
      const id = str(row.id, 128);
      if (!id || deleted.has(id)) continue;
      cloudIds.add(id);
      if (this.store.isPendingDelete(email, id)) continue; // delete queued, cloud retry failed
      const recentDeleteAt = this.store.recentDeleteAt(email, id);
      if (recentDeleteAt && Date.now() - recentDeleteAt < 7 * 24 * 3600 * 1000) {
        continue; // deleted locally after this cloud snapshot was taken
      }
      if (recentDeleteAt) this.store.clearRecentDelete(email, id);
      let cloudProfile;
      try {
        cloudProfile = this.profileFromWire(row);
        this.store.saveSyncMeta(email, id, { cloudDecryptBlocked: false });
      } catch (error) {
        // Undecryptable cloud credentials: keep local, and never upload over
        // the cloud copy until a successful decrypt resolves it.
        this.store.saveSyncMeta(email, id, { cloudDecryptBlocked: true });
        errors.push('تعذّر فك تشفير ملف سحابي؛ لم يُستبدل محليًا ولن يُرفع فوقه حتى يُحلّ صراحةً.');
        const keep = this.store.getProfiles(email).find((p) => p.id === id) || localById.get(id);
        if (keep) pushResult(keep);
        continue;
      }
      const localProfile = this.store.getProfiles(email).find((p) => p.id === id) || localById.get(id);
      const meta = this.store.syncMeta(email, id);
      const localLibrary = this.store.getLibrary(email, id);
      const libraryChangedDuringSync = Boolean(localLibrary &&
        (Number(localLibrary.updatedAt) || 0) > startedAt);
      let libraryBlocked = Boolean(meta.libraryDecryptBlocked);
      let cloudLibrary = null;
      if (row.library && isObject(row.library) && !Object.keys(row.library).length) {
        // Explicitly cleared cloud library: nothing undecryptable remains
        // to protect, so the upload block is resolved.
        libraryBlocked = false;
        if (meta.libraryDecryptBlocked) {
          this.store.saveSyncMeta(email, id, { libraryDecryptBlocked: false });
        }
      }
      if (row.library && isObject(row.library) && Object.keys(row.library).length) {
        try {
          cloudLibrary = this.decodeLibraryEnvelope(id, row.library);
          if (cloudLibrary) {
            libraryBlocked = false;
            if (meta.libraryDecryptBlocked) {
              this.store.saveSyncMeta(email, id, { libraryDecryptBlocked: false });
            }
          }
        } catch (error) {
          libraryBlocked = true;
          this.store.saveSyncMeta(email, id, { libraryDecryptBlocked: true });
          errors.push('تعذّر فك تشفير مكتبة «' + cloudProfile.name +
            '»؛ أبقينا النسخة المحلية وأوقفنا أي رفع فوق السحابية حتى حل صريح.');
        }
      }
      const pendingClear = Boolean(meta.pendingDataClear);
      const libraryLocalNewer = Boolean(localLibrary) && (
        pendingClear || libraryChangedDuringSync ||
        (Number(localLibrary.updatedAt) || 0) > (cloudProfile.updatedAt || 0));
      if (cloudLibrary && !libraryLocalNewer &&
          (!localLibrary || (cloudProfile.updatedAt || 0) >= (localLibrary.updatedAt || 0))) {
        cloudLibrary.homePage = (localLibrary && localLibrary.homePage) || '';
        cloudLibrary.updatedAt = Math.max(cloudProfile.updatedAt || 0, (localLibrary && localLibrary.updatedAt) || 0);
        this.store.setLibrary(email, id, cloudLibrary);
      }

      if (!localProfile) {
        if (this.store.isPendingDelete(email, id)) continue;
        pushResult(cloudProfile);
        downloaded += 1;
        continue;
      }
      const localMeta = this.store.syncMeta(email, id);
      const localNewer = (localProfile.updatedAt || 0) > (cloudProfile.updatedAt || 0) ||
        (localProfile.updatedAt || 0) > startedAt ||
        Boolean(localMeta.pendingProfileUpload);
      if (localNewer || libraryLocalNewer) {
        // Never let a local copy that lost its credentials (e.g. memory-only
        // secrets mode) overwrite the cloud credentials with blanks.
        const toUpload = Object.assign({}, localNewer ? localProfile : cloudProfile);
        if (!toUpload.username && cloudProfile.username) toUpload.username = cloudProfile.username;
        if (!toUpload.password && cloudProfile.password) toUpload.password = cloudProfile.password;
        if (!localNewer) {
          // Cloud metadata wins, local library is newer: adopt metadata,
          // then upload it back with the local library attached.
          const sameProxy = proxyIdentity(cloudProfile) === proxyIdentity(localProfile);
          toUpload.detectedCity = cloudProfile.detectedCity || (sameProxy ? localProfile.detectedCity || '' : '');
          toUpload.detectedIp = cloudProfile.detectedIp || (sameProxy ? localProfile.detectedIp || '' : '');
          const cloudFp = isObject(cloudProfile.fingerprint) ? cloudProfile.fingerprint : {};
          const localFp = isObject(localProfile.fingerprint) ? localProfile.fingerprint : {};
          if (!cloudFp.windows && localFp.windows) {
            toUpload.fingerprint = Object.assign({}, cloudFp, { windows: localFp.windows });
          }
          pushResult(toUpload);
          // Write adopted metadata first so uploadProfile's freshest-copy
          // rule does not resurrect the stale local metadata.
          const currentProfiles = this.store.getProfiles(email);
          const idx = currentProfiles.findIndex((p) => p.id === id);
          if (idx >= 0 && (currentProfiles[idx].updatedAt || 0) <= startedAt) {
            currentProfiles[idx] = toUpload;
            this.store.setProfiles(email, currentProfiles);
          }
        } else {
          pushResult(localProfile);
        }
        if (this.store.isPendingDelete(email, id)) continue;
        try {
          const echo = await this.uploadProfile(
            toUpload,
            libraryBlocked ? null : this.store.getLibrary(email, id),
          );
          uploadedEchoAt.set(id, Number(echo && echo.updatedAt) || 0);
          uploaded += 1;
        } catch (error) {
          if (error && error.code === 'PROFILE_PENDING_DELETE') continue;
          errors.push(arabicError(error, 'تعذّر رفع ملف «' + toUpload.name + '».'));
          this.store.saveSyncMeta(email, id, { pendingProfileUpload: true });
        }
      } else {
        const sameProxy = proxyIdentity(cloudProfile) === proxyIdentity(localProfile);
        const merged = Object.assign({}, cloudProfile, {
          detectedCity: cloudProfile.detectedCity || (sameProxy ? localProfile.detectedCity || '' : ''),
          detectedIp: cloudProfile.detectedIp || (sameProxy ? localProfile.detectedIp || '' : ''),
        });
        // Cloud fingerprint without a Windows part must not erase the local one.
        const cloudFp = isObject(cloudProfile.fingerprint) ? cloudProfile.fingerprint : {};
        const localFp = isObject(localProfile.fingerprint) ? localProfile.fingerprint : {};
        if (!cloudFp.windows && localFp.windows) {
          merged.fingerprint = Object.assign({}, cloudFp, { windows: localFp.windows });
          this.store.saveSyncMeta(email, id, { pendingProfileUpload: true });
        }
        pushResult(merged);
        if ((cloudProfile.updatedAt || 0) > (localProfile.updatedAt || 0)) downloaded += 1;
      }
    }

    for (const snapshotProfile of local) {
      if (cloudIds.has(snapshotProfile.id) || deleted.has(snapshotProfile.id)) continue;
      if (this.store.isPendingDelete(email, snapshotProfile.id)) continue;
      // Re-read: the profile may have been edited/deleted during the sync.
      const profile = this.store.getProfiles(email).find((p) => p.id === snapshotProfile.id);
      if (!profile) continue;
      pushResult(profile);
      const meta = this.store.syncMeta(email, profile.id);
      if (meta.cloudDecryptBlocked) continue;
      try {
        const echo = await this.uploadProfile(
          profile,
          meta.libraryDecryptBlocked ? null : this.store.getLibrary(email, profile.id),
        );
        uploadedEchoAt.set(profile.id, Number(echo && echo.updatedAt) || 0);
        uploaded += 1;
      } catch (error) {
        if (error && error.code === 'PROFILE_PENDING_DELETE') continue;
        errors.push(arabicError(error, 'تعذّر رفع ملف «' + profile.name + '».'));
        this.store.saveSyncMeta(email, profile.id, { pendingProfileUpload: true });
      }
    }

    // Deletes queued during the sync get one immediate retry; failures stay
    // tombstoned for the next sync and are excluded below either way.
    const lateDeleted = await this.retryPendingDeletes(email, errors, attemptedDeletes);
    for (const id of lateDeleted) deleted.add(id);

    // Final merge against the CURRENT store: profiles created during the
    // sync are kept, edits during the sync (newer updatedAt) win over the
    // snapshot result, and deleted/pending-delete profiles are excluded.
    const finalById = new Map();
    for (const profile of result) {
      if (deleted.has(profile.id) || this.store.isPendingDelete(email, profile.id)) continue;
      const recentDeleteAt = this.store.recentDeleteAt(email, profile.id);
      if (recentDeleteAt && !this.store.getProfiles(email).some((p) => p.id === profile.id)) continue;
      finalById.set(profile.id, profile);
    }
    for (const current of this.store.getProfiles(email)) {
      if (deleted.has(current.id) || this.store.isPendingDelete(email, current.id)) continue;
      const inResult = finalById.get(current.id);
      if (!inResult) {
        finalById.set(current.id, current);
        deferred += 1;
        this.store.saveSyncMeta(email, current.id, { pendingProfileUpload: true });
      } else if ((current.updatedAt || 0) > (inResult.updatedAt || 0)) {
        finalById.set(current.id, current);
        if ((current.updatedAt || 0) !== (uploadedEchoAt.get(current.id) || 0)) {
          deferred += 1;
          this.store.saveSyncMeta(email, current.id, { pendingProfileUpload: true });
        }
      }
      const library = this.store.getLibrary(email, current.id);
      if (library && (Number(library.updatedAt) || 0) > startedAt &&
          finalById.has(current.id)) {
        // Library edited during the sync: queue it rather than letting a
        // cloud adoption in this pass be the last word.
        this.store.saveSyncMeta(email, current.id, { pendingProfileUpload: true });
      }
    }
    if (deferred) {
      errors.push('أُنشئت أو عُدّلت ملفات أثناء المزامنة؛ حُفظت محليًا وستُرفع في المزامنة التالية دون أن تُمسح.');
    }

    this.store.setProfiles(email, Array.from(finalById.values()));
    bucket.lastSyncAt = new Date().toISOString();
    bucket.lastSyncError = errors.join(' ');
    this.store.saveData();
    return { profiles: this.store.getProfiles(email), uploaded, downloaded, deferred, errors };
  }

  /**
   * Downloads desktop state when the server revision is newer than ours and
   * imports cookies into the profile session + library into the store.
   * Throws (fail-closed) on checksum/decrypt failure.
   */
  async downloadStateIfNewer(profile, ses, options) {
    const deadlineAt = options && Number(options.deadlineAt) || 0;
    const email = this.email();
    this.assertNotPendingDelete(email, profile.id);
    const meta = this.store.syncMeta(email, profile.id);
    if (meta.pendingDataClear || meta.pendingStateClear) {
      // Explicit local clear not yet propagated: upload the empty state
      // instead of importing the cloud copy back over the clear. Fail
      // closed if the upload fails — never rebound cleared cookies/library.
      const empty = normalizeLibrary(null);
      empty.updatedAt = Date.now();
      await this.uploadState(profile, ses, empty, { force: true, clearData: true, forceLibraryOverwrite: true });
      return { downloaded: false, reason: 'cleared' };
    }
    const knownRevision = Number(meta.windowsRevision) || 0;
    const data = await this.api.getProfileState(profile.id, knownRevision);
    // The caller races us against a deadline and may already have opened
    // the profile locally; importing cookies after that point would race
    // live browsing, so abandon the import instead.
    if (deadlineAt && Date.now() > deadlineAt) {
      const error = new Error('انتهت مهلة تنزيل حالة الملف من السحابة.');
      error.code = 'TIMEOUT';
      throw error;
    }
    if (!data) return { downloaded: false, reason: 'none' };
    const revision = Number(data.revision) || 0;
    if (data.unchanged || revision <= knownRevision || !data.payloadBase64) {
      if (revision > knownRevision) {
        this.store.saveSyncMeta(email, profile.id, { windowsRevision: revision });
      }
      return { downloaded: false, reason: 'unchanged', revision };
    }
    if (data.format && data.format !== WINDOWS_STATE_FORMAT) {
      throw new Error('صيغة حالة سطح المكتب على الخادم غير مدعومة (' + str(data.format, 60) + '). حدّث التطبيق أو الباك إند.');
    }
    const ciphertext = Buffer.from(str(data.payloadBase64, 64 * 1024 * 1024), 'base64');
    const checksum = cryptoLib.sha256Hex(ciphertext);
    if (data.checksumSha256 && checksum !== data.checksumSha256) {
      throw new Error('فشل التحقق من بصمة حالة سطح المكتب المنزّلة؛ لم تُستورد أي كوكيز.');
    }
    const packed = toBuffer(cryptoLib.decryptBytes(
      this.syncKey(), ciphertext, 'profile-state:' + profile.id,
    ));
    // lib/state: unpackState(buffer) -> { cookies, libraryJson, storage }
    const unpacked = stateLib.unpackState(packed);
    if (!isObject(unpacked)) throw new Error('حالة سطح المكتب المنزّلة غير صالحة.');
    const cookies = Array.isArray(unpacked.cookies) ? unpacked.cookies : [];
    if (deadlineAt && Date.now() > deadlineAt) {
      const error = new Error('انتهت مهلة تنزيل حالة الملف من السحابة.');
      error.code = 'TIMEOUT';
      throw error;
    }
    this.assertNotPendingDelete(email, profile.id);
    // Replace, never merge: cookies deleted/logged-out on the source device
    // must disappear here too. Remove every existing cookie first, then
    // import the authoritative incoming set (possibly empty).
    let existingCookies = [];
    try { existingCookies = await ses.cookies.get({}); } catch (_) { existingCookies = []; }
    for (const existing of existingCookies || []) {
      try {
        const domain = str(existing.domain, 255).replace(/^\./, '');
        if (!domain || !existing.name) continue;
        const pathValue = str(existing.path, 512) || '/';
        await ses.cookies.remove(
          (existing.secure ? 'https://' : 'http://') + domain + pathValue,
          String(existing.name),
        );
      } catch (_) { /* already gone */ }
    }
    let imported = 0;
    for (const cookie of cookies) {
      try {
        await ses.cookies.set(cookieToElectron(cookie));
        imported += 1;
      } catch (_) { /* skip malformed/expired cookie */ }
    }
    if (unpacked.libraryJson) {
      // A newer state revision is authoritative for the library too.
      const localLibrary = this.store.getLibrary(email, profile.id);
      const incoming = decodeLibraryValue(profile.id, unpacked.libraryJson);
      incoming.homePage = (localLibrary && localLibrary.homePage) || '';
      incoming.updatedAt = Date.now();
      this.store.setLibrary(email, profile.id, incoming);
    }
    this.store.saveSyncMeta(email, profile.id, {
      windowsRevision: revision,
      windowsChecksum: checksum,
      windowsPlainChecksum: cryptoLib.sha256Hex(packed),
      lastStateSyncAt: new Date().toISOString(),
      lastError: '',
    });
    return { downloaded: true, revision, cookieCount: imported };
  }

  /**
   * Exports cookies + library, E2E-encrypts and uploads. Skips the upload
   * when the plaintext pack is identical to the last uploaded one.
   * localStorage/IndexedDB are intentionally NOT exported (see docs).
   */
  async uploadState(profile, ses, library, options) {
    const email = this.email();
    this.assertNotPendingDelete(email, profile.id);
    if (!this.store.getProfiles(email).some((p) => p.id === profile.id)) {
      const error = new Error('هذا الملف لم يعد موجودًا محليًا (حُذف؟)؛ أوقفنا رفع حالته حتى لا تُحيا بياناته.');
      error.code = 'PROFILE_NOT_LOCAL';
      throw error;
    }
    this.assertLibraryUploadAllowed(email, profile.id, options || {});
    const force = Boolean(options && options.force);
    const rawCookies = options && options.clearData ? [] : await ses.cookies.get({});
    const cookies = rawCookies.map(cookieFromElectron).filter(Boolean);
    const normalizedLibrary = normalizeLibrary(library);
    // lib/state: packState({ cookies, libraryJson, storage? }) -> gzip Buffer.
    // localStorage/IndexedDB are intentionally not collected (see docs).
    const packedBytes = stateLib.packState({
      cookies,
      libraryJson: encodeLibraryValue(profile.id, normalizedLibrary),
    });
    let uncompressedSizeBytes = packedBytes.length;
    try {
      uncompressedSizeBytes = require('node:zlib').gunzipSync(packedBytes).length;
    } catch (_) {}
    const plainChecksum = cryptoLib.sha256Hex(packedBytes);
    const meta = this.store.syncMeta(email, profile.id);
    if (!force && meta.windowsPlainChecksum === plainChecksum && Number(meta.windowsRevision) > 0) {
      if (meta.pendingDataClear || meta.pendingStateClear) {
        // Cloud already holds exactly this (cleared) pack.
        this.store.saveSyncMeta(email, profile.id, {
          pendingDataClear: false, pendingStateClear: false,
        });
      }
      return { uploaded: false, reason: 'unchanged', cookieCount: cookies.length };
    }
    const ciphertext = toBuffer(cryptoLib.encryptBytes(
      this.syncKey(), packedBytes, 'profile-state:' + profile.id,
    ));
    const checksumSha256 = cryptoLib.sha256Hex(ciphertext);
    if (ciphertext.length > MAX_COMPRESSED_STATE_BYTES) {
      const error = new Error(
        'حالة كوكيز هذا الملف أكبر من حد الخادم (15 MB مضغوطة؛ الحالية ' +
        Math.ceil(ciphertext.length / (1024 * 1024)) +
        ' MB)؛ لم تُرفع نسخة مقصوصة. امسح بيانات المواقع الثقيلة ثم أعد المزامنة.');
      error.code = 'STATE_TOO_LARGE';
      this.store.saveSyncMeta(email, profile.id, { lastError: error.message });
      throw error;
    }
    const body = {
      // Protocol: 'windows' is the shared desktop state slot for Windows
      // AND Linux (one cookies+library state per profile across desktop
      // hosts). Do not rename per-OS — the backend keys state by it.
      platform: 'windows',
      format: WINDOWS_STATE_FORMAT,
      payloadBase64: ciphertext.toString('base64'),
      checksumSha256,
      uncompressedSizeBytes,
      cookieCount: cookies.length,
      deviceName: deviceName(),
      library: this.libraryEnvelope(profile.id, normalizedLibrary),
    };
    if (Buffer.byteLength(JSON.stringify(body), 'utf8') > MAX_STATE_BODY_BYTES) {
      const error = new Error('حالة هذا الملف مع مكتبته أكبر من حد طلب الخادم؛ لم تُرفع نسخة مقصوصة بصمت.');
      error.code = 'STATE_TOO_LARGE';
      this.store.saveSyncMeta(email, profile.id, { lastError: error.message });
      throw error;
    }
    // Deleted while exporting cookies: do not upload state for it.
    this.assertNotPendingDelete(email, profile.id);
    const receipt = await this.api.putProfileState(profile.id, body);
    this.store.saveSyncMeta(email, profile.id, {
      windowsRevision: Number(receipt.revision) || (Number(meta.windowsRevision) || 0) + 1,
      windowsChecksum: str(receipt.checksumSha256, 128) || checksumSha256,
      windowsPlainChecksum: plainChecksum,
      lastStateSyncAt: new Date().toISOString(),
      lastError: '',
      // Any successful state upload after an explicit clear propagates the
      // current (cleared or since-rebuilt) cookies+library.
      pendingDataClear: false,
      pendingStateClear: false,
      ...(options && options.forceLibraryOverwrite ? { libraryDecryptBlocked: false } : {}),
    });
    return { uploaded: true, revision: Number(receipt.revision) || 0, cookieCount: cookies.length };
  }
}

function cookieFromElectron(cookie) {
  // lib/state validates cookie shape strictly; omit absent optional fields
  // and drop cookies it would reject instead of failing the whole upload.
  if (!cookie.name || !cookie.domain) return null;
  if (String(cookie.value || '').length > 8192) return null;
  const result = {
    name: String(cookie.name),
    value: String(cookie.value || ''),
    domain: String(cookie.domain),
    hostOnly: Boolean(cookie.hostOnly),
    path: cookie.path && String(cookie.path).startsWith('/') ? String(cookie.path) : '/',
    secure: Boolean(cookie.secure),
    httpOnly: Boolean(cookie.httpOnly),
    session: Boolean(cookie.session),
    sameSite: ['unspecified', 'no_restriction', 'lax', 'strict'].includes(cookie.sameSite)
      ? cookie.sameSite : 'unspecified',
  };
  if (!result.session && Number(cookie.expirationDate) > 0) {
    result.expirationDate = Number(cookie.expirationDate);
  }
  return result;
}

function cookieToElectron(cookie) {
  const domain = str(cookie.domain, 255).replace(/^\./, '');
  if (!domain || !cookie.name) throw new Error('cookie');
  const pathValue = str(cookie.path, 512) || '/';
  const secure = Boolean(cookie.secure);
  const details = {
    url: (secure ? 'https://' : 'http://') + domain + pathValue,
    name: str(cookie.name, 512),
    value: str(cookie.value, 8192),
    path: pathValue,
    secure,
    httpOnly: Boolean(cookie.httpOnly),
  };
  if (!cookie.hostOnly) details.domain = cookie.domain;
  if (!cookie.session && Number(cookie.expirationDate) > 0) {
    details.expirationDate = Number(cookie.expirationDate);
  }
  const sameSite = str(cookie.sameSite, 20).toLowerCase();
  if (sameSite === 'no_restriction') details.sameSite = 'no_restriction';
  else if (sameSite === 'lax') details.sameSite = 'lax';
  else if (sameSite === 'strict') details.sameSite = 'strict';
  else details.sameSite = 'unspecified';
  return details;
}

module.exports = {
  SyncService,
  WINDOWS_STATE_FORMAT,
  MAX_LIBRARY_ENVELOPE_BYTES,
  MAX_COMPRESSED_STATE_BYTES,
  deviceName,
  downloadPathFromUri,
  normalizeLibrary,
  defaultLibraryValue,
  fitLibraryForWire,
  isEmptyLibrary,
  proxyIdentity,
};
