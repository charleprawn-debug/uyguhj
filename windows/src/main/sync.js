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
    .map((tab) => ({ url: str(tab.url, 8192), title: str(tab.title, 300) }))
    .slice(0, 24);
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

function encodeLibraryValue(profileId, library) {
  const lib = normalizeLibrary(library);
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
    const json = encodeLibraryValue(profileId, normalizeLibrary(library));
    // lib/crypto: encryptLibraryJson(profileId, jsonString, key)
    return cryptoLib.encryptLibraryJson(profileId, json, this.syncKey());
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

  profileToWire(profile, library) {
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
      detectedCountryCode: profile.detectedCountryCode || '',
      detectedLocale: profile.detectedLocale || '',
      detectedTimeZone: profile.detectedTimeZone || '',
      detectedLatitude: profile.detectedLatitude || '',
      detectedLongitude: profile.detectedLongitude || '',
      fingerprint: profile.fingerprint || null,
      deviceName: deviceName(),
    };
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

  /** Uploads one profile record (+ library envelope when given). Returns saved profile. */
  async uploadProfile(inputProfile, library) {
    const email = this.email();
    // Prefer the freshest stored copy so a debounced library upload from an
    // open window cannot overwrite newer profile edits with stale fields.
    const stored = this.store.getProfiles(email).find((p) => p.id === inputProfile.id);
    const profile = stored && (stored.updatedAt || 0) > (inputProfile.updatedAt || 0)
      ? stored
      : inputProfile;
    const savedRow = await this.api.upsertBrowserProfile(profile.id, this.profileToWire(profile, library));
    const saved = this.profileFromWire(Object.assign({}, savedRow, { id: profile.id }));
    // Server echoes may omit fields; never let an echo erase local data.
    const merged = Object.assign({}, profile, saved, {
      username: profile.username || '',
      password: profile.password || '',
      fingerprint: saved.fingerprint || profile.fingerprint,
      detectedIp: saved.detectedIp || profile.detectedIp || '',
      updatedAt: Math.max(saved.updatedAt || 0, profile.updatedAt || 0),
    });
    const profiles = this.store.getProfiles(email);
    const index = profiles.findIndex((p) => p.id === profile.id);
    if (index >= 0) profiles[index] = merged; else profiles.unshift(merged);
    this.store.setProfiles(email, profiles);
    this.store.saveSyncMeta(email, profile.id, { pendingProfileUpload: false, lastError: '' });
    return merged;
  }

  /**
   * Full account sync: fetch cloud profiles, honour tombstones, merge by
   * updatedAt (newer wins), upload local-only / locally-newer profiles and
   * adopt cloud libraries when they are newer than the local copy.
   */
  async syncAccount() {
    const email = this.email();
    if (!email) throw new Error('سجّل الدخول أولًا.');
    const bucket = this.store.account(email);
    const cloud = await this.api.listBrowserProfiles();
    const local = this.store.getProfiles(email);
    const localById = new Map(local.map((p) => [p.id, p]));
    const deleted = new Set(cloud.deletedIds);
    let uploaded = 0;
    let downloaded = 0;
    const errors = [];
    const result = [];

    for (const id of deleted) {
      if (localById.has(id)) {
        this.onProfileDeletedRemotely(id);
        this.store.deleteProfileData(email, id);
        localById.delete(id);
      }
    }

    const cloudIds = new Set();
    for (const row of cloud.profiles) {
      const id = str(row.id, 128);
      if (!id || deleted.has(id)) continue;
      cloudIds.add(id);
      let cloudProfile;
      try {
        cloudProfile = this.profileFromWire(row);
      } catch (error) {
        errors.push('تعذّر فك تشفير ملف سحابي؛ لم يُستبدل محليًا.');
        const keep = localById.get(id);
        if (keep) result.push(keep);
        continue;
      }
      const localProfile = localById.get(id);
      // Library: the encoded form carries no timestamp, so the profile
      // record's updatedAt is the freshness signal for the envelope.
      try {
        const cloudLibrary = row.library ? this.decodeLibraryEnvelope(id, row.library) : null;
        const localLibrary = this.store.getLibrary(email, id);
        if (cloudLibrary && (!localLibrary ||
            (cloudProfile.updatedAt || 0) >= (localLibrary.updatedAt || 0))) {
          cloudLibrary.homePage = (localLibrary && localLibrary.homePage) || '';
          cloudLibrary.updatedAt = Math.max(cloudProfile.updatedAt || 0, (localLibrary && localLibrary.updatedAt) || 0);
          this.store.setLibrary(email, id, cloudLibrary);
        }
      } catch (error) {
        errors.push('تعذّر فك تشفير مكتبة «' + cloudProfile.name + '»؛ أبقينا النسخة المحلية ولم نرفع فوقها.');
      }
      if (!localProfile) {
        result.push(cloudProfile);
        downloaded += 1;
        continue;
      }
      const localMeta = this.store.syncMeta(email, id);
      const localNewer = (localProfile.updatedAt || 0) > (cloudProfile.updatedAt || 0) ||
        Boolean(localMeta.pendingProfileUpload);
      if (localNewer) {
        // Never let a local copy that lost its credentials (e.g. memory-only
        // secrets mode) overwrite the cloud credentials with blanks.
        if (!localProfile.username && cloudProfile.username) localProfile.username = cloudProfile.username;
        if (!localProfile.password && cloudProfile.password) localProfile.password = cloudProfile.password;
        result.push(localProfile);
        try {
          await this.uploadProfile(localProfile, this.store.getLibrary(email, id));
          uploaded += 1;
        } catch (error) {
          errors.push(arabicError(error, 'تعذّر رفع ملف «' + localProfile.name + '».'));
        }
      } else {
        const merged = Object.assign({}, cloudProfile, {
          detectedIp: cloudProfile.detectedIp || localProfile.detectedIp || '',
        });
        // Cloud fingerprint without a Windows part must not erase the local one.
        const cloudFp = isObject(cloudProfile.fingerprint) ? cloudProfile.fingerprint : {};
        const localFp = isObject(localProfile.fingerprint) ? localProfile.fingerprint : {};
        if (!cloudFp.windows && localFp.windows) {
          merged.fingerprint = Object.assign({}, cloudFp, { windows: localFp.windows });
          this.store.saveSyncMeta(email, id, { pendingProfileUpload: true });
        }
        result.push(merged);
        if ((cloudProfile.updatedAt || 0) > (localProfile.updatedAt || 0)) downloaded += 1;
      }
    }

    for (const profile of local) {
      if (cloudIds.has(profile.id) || deleted.has(profile.id)) continue;
      result.push(profile);
      try {
        await this.uploadProfile(profile, this.store.getLibrary(email, profile.id));
        uploaded += 1;
      } catch (error) {
        errors.push(arabicError(error, 'تعذّر رفع ملف «' + profile.name + '».'));
        this.store.saveSyncMeta(email, profile.id, { pendingProfileUpload: true });
      }
    }

    this.store.setProfiles(email, result);
    bucket.lastSyncAt = new Date().toISOString();
    bucket.lastSyncError = errors.join(' ');
    this.store.saveData();
    return { profiles: this.store.getProfiles(email), uploaded, downloaded, errors };
  }

  /**
   * Downloads desktop state when the server revision is newer than ours and
   * imports cookies into the profile session + library into the store.
   * Throws (fail-closed) on checksum/decrypt failure.
   */
  async downloadStateIfNewer(profile, ses, options) {
    const deadlineAt = options && Number(options.deadlineAt) || 0;
    const email = this.email();
    const meta = this.store.syncMeta(email, profile.id);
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
    const force = Boolean(options && options.force);
    const rawCookies = await ses.cookies.get({});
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
      return { uploaded: false, reason: 'unchanged', cookieCount: cookies.length };
    }
    const ciphertext = toBuffer(cryptoLib.encryptBytes(
      this.syncKey(), packedBytes, 'profile-state:' + profile.id,
    ));
    const checksumSha256 = cryptoLib.sha256Hex(ciphertext);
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
    const receipt = await this.api.putProfileState(profile.id, body);
    this.store.saveSyncMeta(email, profile.id, {
      windowsRevision: Number(receipt.revision) || (Number(meta.windowsRevision) || 0) + 1,
      windowsChecksum: str(receipt.checksumSha256, 128) || checksumSha256,
      windowsPlainChecksum: plainChecksum,
      lastStateSyncAt: new Date().toISOString(),
      lastError: '',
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
  deviceName,
  downloadPathFromUri,
  normalizeLibrary,
  defaultLibraryValue,
};
