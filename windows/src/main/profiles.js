'use strict';
const crypto = require('node:crypto');
const fingerprintLib = require('../lib/fingerprint');
const profileLib = require('../lib/profile');
const { isObject, str, newId, pick, arabicError, withTimeout } = require('./util');

const PROBE_TIMEOUT_MS = 40000;
const PROFILE_UPLOAD_TIMEOUT_MS = 15000;

function chromeVersion() {
  return (process.versions && process.versions.chrome) || '';
}

function normalizeSeed(seed) {
  if (Buffer.isBuffer(seed) || seed instanceof Uint8Array) return Buffer.from(seed).toString('hex');
  return str(seed, 512);
}

function seedForProfile(id) {
  return normalizeSeed(fingerprintLib.seedFromProfileId(id));
}

function windowsPresets() {
  const presets = fingerprintLib.WINDOWS_PRESETS;
  if (Array.isArray(presets)) {
    return presets.map((preset) => {
      if (typeof preset === 'string') return { id: preset, label: preset };
      return {
        id: str(pick(preset, ['id', 'presetId', 'key'], ''), 80),
        label: str(pick(preset, ['label', 'name', 'model', 'id'], ''), 120),
      };
    }).filter((preset) => preset.id);
  }
  if (isObject(presets)) {
    return Object.keys(presets).map((id) => ({
      id,
      label: str(pick(presets[id], ['label', 'name', 'model'], id), 120),
    }));
  }
  return [];
}

/**
 * Stored payload shape (lib/fingerprint): Android fields at the top level,
 * Windows identity nested under `windows`. parseFingerprint splits it into
 * { android, windows }; we immediately rebuild the payload shape.
 */
function parseFingerprintSafe(raw) {
  if (!raw) return null;
  try {
    const parsed = fingerprintLib.parseFingerprint(raw);
    if (isObject(parsed) && isObject(parsed.android)) {
      return fingerprintLib.buildFingerprintPayload({
        android: parsed.android,
        windows: parsed.windows || null,
      });
    }
  } catch (_) {}
  return isObject(raw) ? raw : null;
}

function fingerprintParts(payload) {
  const parsed = parseFingerprintSafe(payload);
  if (!parsed) return { android: {}, windows: null };
  const windows = isObject(parsed.windows) ? parsed.windows : null;
  const android = Object.assign({}, parsed);
  delete android.windows;
  return { android, windows };
}

function fingerprintFlags(payload) {
  const { android, windows } = fingerprintParts(payload);
  const source = Object.assign({}, windows || {}, android);
  return {
    seed: str(pick(source, ['seed'], ''), 256),
    devicePresetId: str(pick(android, ['devicePresetId'], 'auto'), 80) || 'auto',
    windowsPresetId: windows ? str(pick(windows, ['presetId'], 'auto'), 80) || 'auto' : 'auto',
    networkType: str(pick(source, ['networkType'], 'cellular'), 20) || 'cellular',
    webrtcMode: str(pick(source, ['webrtcMode'], 'proxy'), 20) || 'proxy',
    highProtectionNoIsolation: Boolean(source.highProtectionNoIsolation),
  };
}

function buildPayload(android, windows, flags) {
  const flagFields = {
    networkType: flags.networkType,
    webrtcMode: flags.webrtcMode,
    highProtectionNoIsolation: Boolean(flags.highProtectionNoIsolation),
  };
  return fingerprintLib.buildFingerprintPayload({
    android: Object.assign({}, android, flagFields),
    windows: windows ? Object.assign({}, windows, flagFields) : null,
  });
}

function generateWindows(seed, presetId, flags) {
  const fp = fingerprintLib.generateWindowsFingerprint({
    seed,
    presetId: presetId || 'auto',
    chromeVersion: chromeVersion(),
    networkType: flags.networkType,
    webrtcMode: flags.webrtcMode,
    highProtectionNoIsolation: Boolean(flags.highProtectionNoIsolation),
  });
  const issues = fingerprintLib.validateWindowsFingerprint(fp, chromeVersion());
  if (Array.isArray(issues) && issues.length) {
    throw new Error('بصمة سطح المكتب المولّدة غير متسقة؛ أعد المحاولة أو اختر preset آخر.');
  }
  return fp;
}

class ProfileService {
  constructor(options) {
    this.store = options.store;
    this.sync = options.sync;
    this.getEmail = options.getEmail;
    this.getAccountProxies = options.getAccountProxies || (() => []);
    this.probeProxy = options.probeProxy;
  }

  email() {
    return this.getEmail() || '';
  }

  list() {
    return this.store.getProfiles(this.email());
  }

  get(id) {
    return this.list().find((profile) => profile.id === id) || null;
  }

  /** Renderer-safe profile: proxy password never leaves the main process. */
  publicProfile(profile) {
    const fp = parseFingerprintSafe(profile.fingerprint);
    const flags = fingerprintFlags(fp);
    const windows = isObject(fp) && isObject(fp.windows) ? fp.windows : null;
    const meta = this.store.syncMeta(this.email(), profile.id);
    return {
      id: profile.id,
      name: profile.name,
      groupName: profile.groupName || '',
      notes: profile.notes || '',
      tags: Array.isArray(profile.tags) ? profile.tags : [],
      proxyId: profile.proxyId || 'manual',
      protocol: profile.protocol || 'socks5',
      host: profile.host || '',
      port: Number(profile.port) || 0,
      username: profile.username || '',
      hasPassword: Boolean(profile.password),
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
      networkType: flags.networkType,
      webrtcMode: flags.webrtcMode,
      highProtectionNoIsolation: flags.highProtectionNoIsolation,
      windowsPresetId: flags.windowsPresetId,
      hasWindowsFingerprint: Boolean(windows),
      windowsLabel: windows
        ? str(pick(windows, ['label', 'deviceLabel', 'model', 'presetLabel'], 'بصمة سطح المكتب'), 120)
        : '',
      windowsUserAgent: windows ? str(pick(windows, ['userAgent', 'ua'], ''), 512) : '',
      seedPreview: flags.seed ? flags.seed.slice(0, 16) + '…' : '',
      stateRevision: Number(profile.stateRevision) || 0,
      windowsStateRevision: Number(meta.windowsRevision) || 0,
      stateSizeBytes: Number(profile.stateSizeBytes) || 0,
      stateCookieCount: Number(profile.stateCookieCount) || 0,
      stateSyncedAt: profile.stateSyncedAt || '',
      lastDeviceName: profile.lastDeviceName || '',
      pendingSync: Boolean(meta.pendingProfileUpload),
      lastSyncError: str(meta.lastError, 500),
      // Local-only (syncMeta): when this device last opened the profile.
      lastOpenedAt: Number(meta.lastOpenedAt) || 0,
      updatedAt: Number(profile.updatedAt) || 0,
    };
  }

  resolveDraftProxy(draft, existing) {
    if (draft.proxyId !== undefined && !str(draft.proxyId, 128)) {
      throw new Error('اختر بروكسيًا من حسابك أو أدخل بروكسيًا يدويًا أو اختر الاتصال المباشر.');
    }
    const proxyId = str(draft.proxyId, 128) || 'manual';
    if (proxyId === 'direct') {
      return { proxyId, protocol: 'direct', host: '', port: 0, username: '', password: '' };
    }
    if (proxyId !== 'manual') {
      const accountProxy = this.getAccountProxies().find((proxy) => proxy.id === proxyId);
      if (accountProxy) {
        return {
          proxyId,
          protocol: accountProxy.protocol,
          host: accountProxy.host,
          port: accountProxy.port,
          username: accountProxy.username || '',
          password: accountProxy.password || '',
        };
      }
      if (existing && existing.proxyId === proxyId) {
        return {
          proxyId,
          protocol: existing.protocol,
          host: existing.host,
          port: existing.port,
          username: existing.username || '',
          password: existing.password || '',
        };
      }
      throw new Error('بروكسي الحساب المختار غير متاح الآن. حدّث قائمة البروكسيات أو أدخل بروكسيًا يدويًا.');
    }
    const protocol = str(draft.protocol, 20).toLowerCase();
    return {
      proxyId,
      protocol: protocol === 'http' ? 'http' : 'socks5',
      host: str(draft.host, 255).trim(),
      port: Number(draft.port) || 0,
      username: str(draft.username, 512),
      // Blank password in the editor means "keep the stored one" on edit.
      password: draft.password ? str(draft.password, 512) : (existing ? existing.password || '' : ''),
    };
  }

  validateDraft(profile) {
    let normalized = profile;
    try {
      const result = profileLib.normalizeProfile(profile);
      if (isObject(result)) normalized = Object.assign({}, profile, result);
    } catch (_) {}
    let issues = [];
    try {
      const result = profileLib.validateProfile(normalized);
      if (Array.isArray(result)) issues = result;
      else if (isObject(result) && Array.isArray(result.errors)) issues = result.errors;
      else if (isObject(result) && result.valid === false) issues = [result.message || 'invalid'];
      else if (result === false) issues = ['invalid'];
    } catch (error) {
      issues = [arabicError(error, 'بيانات الملف غير صالحة.')];
    }
    // Own checks stay authoritative for the Arabic UI messages.
    const own = [];
    if (!str(normalized.name, 200).trim()) own.push('اكتب اسمًا للملف.');
    if (str(normalized.name, 500).length > 80) own.push('اسم الملف يجب ألا يتجاوز 80 حرفًا.');
    if (str(normalized.groupName, 500).length > 60) own.push('اسم المجموعة يجب ألا يتجاوز 60 حرفًا.');
    if (Array.isArray(normalized.tags) && normalized.tags.some((tag) => String(tag).length > 40)) {
      own.push('كل وسم يجب ألا يتجاوز 40 حرفًا.');
    }
    if (normalized.proxyId !== 'direct') {
      if (!str(normalized.host, 255).trim()) own.push('أدخل عنوان البروكسي أو اختر الاتصال المباشر.');
      if (!(Number(normalized.port) >= 1 && Number(normalized.port) <= 65535)) own.push('أدخل منفذًا صالحًا بين 1 و65535.');
      if (!['http', 'socks5'].includes(normalized.protocol)) own.push('اختر HTTP أو SOCKS5.');
    }
    if (normalized.languageMode === 'custom' && !str(normalized.language, 200).trim()) {
      own.push('أدخل رمز لغة مثل ar-SA أو en-US.');
    }
    if (normalized.timeZoneMode === 'custom') {
      const zone = str(normalized.timeZone, 64).trim();
      let valid = false;
      try { valid = Boolean(zone) && Intl.supportedValuesOf('timeZone').includes(zone); } catch (_) { valid = Boolean(zone); }
      if (!valid) own.push('أدخل منطقة زمنية IANA صحيحة مثل Europe/Berlin.');
    }
    if (normalized.locationMode === 'custom') {
      const lat = Number(normalized.latitude);
      const lon = Number(normalized.longitude);
      if (!Number.isFinite(lat) || lat < -90 || lat > 90 || !Number.isFinite(lon) || lon < -180 || lon > 180) {
        own.push('أدخل خطي عرض وطول ضمن الحدود الصحيحة.');
      }
    }
    const all = own.concat(issues.filter((issue) => /[\u0600-\u06FF]/.test(String(issue))));
    if (all.length) throw new Error(all[0]);
    return normalized;
  }

  /**
   * Creates or updates a profile. Fingerprint rules:
   * - New profile: Android + Windows fingerprints from the same seed.
   * - Edit: fingerprint is locked; only an explicit regenerateWindows flag
   *   (user pressed the button and confirmed) replaces the Windows part.
   *   Network type / WebRTC / no-isolation flags may change without rotation.
   */
  async save(draft) {
    if (!isObject(draft)) throw new Error('بيانات الملف غير صالحة.');
    const email = this.email();
    if (!email) throw new Error('سجّل الدخول أولًا.');
    const existing = draft.id ? this.get(str(draft.id, 128)) : null;
    const id = existing ? existing.id : (draft.id ? str(draft.id, 128) : newId());
    const proxy = this.resolveDraftProxy(draft, existing);
    const networkType = ['cellular', 'wifi', 'auto'].includes(draft.networkType) ? draft.networkType : 'cellular';
    const webrtcMode = ['proxy', 'disabled', 'public'].includes(draft.webrtcMode) ? draft.webrtcMode : 'proxy';
    const noIsolation = Boolean(draft.highProtectionNoIsolation);
    const windowsPresetId = str(draft.windowsPresetId, 80) || 'auto';

    const flags = { networkType, webrtcMode, highProtectionNoIsolation: noIsolation };
    let fingerprint;
    if (!existing) {
      const seed = seedForProfile(id);
      const android = fingerprintLib.generateAndroidFingerprint(Object.assign({
        seed, presetId: 'auto',
      }, flags));
      const windows = generateWindows(seed, windowsPresetId, flags);
      fingerprint = buildPayload(android, windows, flags);
    } else {
      const currentFlags = fingerprintFlags(existing.fingerprint);
      const seed = currentFlags.seed || seedForProfile(id);
      let { android, windows } = fingerprintParts(existing.fingerprint);
      if (!android.seed) {
        android = fingerprintLib.generateAndroidFingerprint(Object.assign({
          seed, presetId: currentFlags.devicePresetId,
        }, flags));
      }
      if (draft.regenerateWindows === true) {
        // Explicit user action only. A fresh Windows seed keeps the Android
        // fingerprint and the shared seed untouched. If the user did not
        // change the preset, 'auto' from the fresh seed picks a new cohort;
        // regenerating the identical preset would change nothing visible.
        const windowsSeed = crypto.randomBytes(32).toString('hex');
        const presetChoice = windows && windowsPresetId === windows.presetId
          ? 'auto'
          : windowsPresetId;
        windows = generateWindows(windowsSeed, presetChoice, flags);
      } else if (!windows) {
        windows = generateWindows(
          seed,
          windowsPresetId === 'auto' ? currentFlags.windowsPresetId : windowsPresetId,
          flags,
        );
      }
      fingerprint = buildPayload(android, windows, flags);
    }

    const detected = isObject(draft.detected) ? draft.detected : {};
    const profile = this.validateDraft({
      id,
      name: str(draft.name, 200).trim(),
      groupName: str(draft.groupName, 120).trim(),
      notes: str(draft.notes, 2000).trim(),
      tags: Array.isArray(draft.tags)
        ? draft.tags.map((tag) => str(tag, 80).trim()).filter(Boolean).slice(0, 20)
        : [],
      proxyId: proxy.proxyId,
      protocol: proxy.protocol,
      host: proxy.host,
      port: proxy.port,
      username: proxy.username,
      password: proxy.password,
      languageMode: draft.languageMode === 'custom' ? 'custom' : 'auto',
      language: draft.languageMode === 'custom' ? str(draft.language, 200).trim() : '',
      timeZoneMode: draft.timeZoneMode === 'custom' ? 'custom' : 'auto',
      timeZone: draft.timeZoneMode === 'custom' ? str(draft.timeZone, 64).trim() : '',
      locationMode: ['auto', 'custom', 'off'].includes(draft.locationMode) ? draft.locationMode : 'auto',
      latitude: draft.locationMode === 'custom' ? str(draft.latitude, 40).trim() : '',
      longitude: draft.locationMode === 'custom' ? str(draft.longitude, 40).trim() : '',
      detectedCountry: str(detected.country || (existing && existing.detectedCountry), 120),
      detectedCity: str(detected.city || (existing && existing.detectedCity), 120),
      detectedCountryCode: str(detected.countryCode || (existing && existing.detectedCountryCode), 8),
      detectedLocale: str(detected.locale || (existing && existing.detectedLocale), 40),
      detectedTimeZone: str(detected.timeZone || (existing && existing.detectedTimeZone), 64),
      detectedLatitude: str(detected.latitude !== undefined ? detected.latitude : (existing && existing.detectedLatitude), 40),
      detectedLongitude: str(detected.longitude !== undefined ? detected.longitude : (existing && existing.detectedLongitude), 40),
      detectedIp: str(detected.ip || (existing && existing.detectedIp), 64),
      fingerprint,
      syncVersion: existing ? Number(existing.syncVersion) || 1 : 1,
      stateRevision: existing ? Number(existing.stateRevision) || 0 : 0,
      stateSha256: existing ? existing.stateSha256 || '' : '',
      stateSizeBytes: existing ? Number(existing.stateSizeBytes) || 0 : 0,
      stateCookieCount: existing ? Number(existing.stateCookieCount) || 0 : 0,
      stateSyncedAt: existing ? existing.stateSyncedAt || '' : '',
      lastDeviceName: existing ? existing.lastDeviceName || '' : '',
      updatedAt: Date.now(),
    });
    if (profile.proxyId === 'direct' && profile.locationMode === 'auto') profile.locationMode = 'off';

    const profiles = this.list();
    const index = profiles.findIndex((p) => p.id === id);
    if (index >= 0) profiles[index] = profile; else profiles.unshift(profile);
    this.store.setProfiles(email, profiles);

    let synced = false;
    let message = '';
    try {
      await this.sync.uploadProfile(profile, this.store.getLibrary(email, id));
      synced = true;
    } catch (error) {
      message = arabicError(error, 'حُفظ الملف محليًا؛ ستتم مزامنته عند توفر الاتصال.');
      this.store.saveSyncMeta(email, id, { pendingProfileUpload: true, lastError: message });
    }
    return { profile: this.publicProfile(this.get(id) || profile), synced, message };
  }

  async remove(id) {
    const email = this.email();
    const profile = this.get(id);
    if (!profile) throw new Error('الملف غير موجود.');
    let remoteError = '';
    try {
      await this.sync.api.deleteBrowserProfile(id);
    } catch (error) {
      remoteError = arabicError(error, 'تعذّر الحذف من السحابة الآن.');
    }
    this.store.setProfiles(email, this.list().filter((p) => p.id !== id));
    this.store.deleteProfileData(email, id);
    return { remoteError };
  }

  /** Records a successful launch on this device (local syncMeta only). */
  markOpened(id) {
    const email = this.email();
    if (!email || !this.get(id)) return;
    this.store.saveSyncMeta(email, id, { lastOpenedAt: Date.now() });
  }

  /**
   * Duplicates a profile AdsPower-style: same proxy, group, tags, notes and
   * environment choices, but a new id, a fresh seed and freshly generated
   * Android + Windows fingerprints. Cookies, library, permissions and cloud
   * state are NOT copied — the copy starts with a clean, isolated session.
   */
  async duplicate(id) {
    const email = this.email();
    if (!email) throw new Error('سجّل الدخول أولًا.');
    const existing = this.get(id);
    if (!existing) throw new Error('الملف غير موجود.');
    const flags = fingerprintFlags(existing.fingerprint);
    const flagFields = {
      networkType: flags.networkType,
      webrtcMode: flags.webrtcMode,
      highProtectionNoIsolation: flags.highProtectionNoIsolation,
    };
    const newProfileId = newId();
    const seed = seedForProfile(newProfileId);
    const android = fingerprintLib.generateAndroidFingerprint(Object.assign({
      seed, presetId: flags.devicePresetId,
    }, flagFields));
    const windows = generateWindows(seed, flags.windowsPresetId, flagFields);
    const fingerprint = buildPayload(android, windows, flagFields);

    const takenNames = new Set(this.list().map((profile) => profile.name));
    let name = ('نسخة من ' + existing.name).slice(0, 80);
    for (let counter = 2; takenNames.has(name); counter += 1) {
      const suffix = ' (' + counter + ')';
      name = ('نسخة من ' + existing.name).slice(0, 80 - suffix.length) + suffix;
    }

    const profile = this.validateDraft({
      id: newProfileId,
      name,
      groupName: existing.groupName || '',
      notes: existing.notes || '',
      tags: Array.isArray(existing.tags) ? existing.tags.slice() : [],
      proxyId: existing.proxyId || 'manual',
      protocol: existing.protocol || 'socks5',
      host: existing.host || '',
      port: Number(existing.port) || 0,
      username: existing.username || '',
      password: existing.password || '',
      languageMode: existing.languageMode || 'auto',
      language: existing.language || '',
      timeZoneMode: existing.timeZoneMode || 'auto',
      timeZone: existing.timeZone || '',
      locationMode: existing.locationMode || 'auto',
      latitude: existing.latitude || '',
      longitude: existing.longitude || '',
      detectedCountry: existing.detectedCountry || '',
      detectedCity: existing.detectedCity || '',
      detectedCountryCode: existing.detectedCountryCode || '',
      detectedLocale: existing.detectedLocale || '',
      detectedTimeZone: existing.detectedTimeZone || '',
      detectedLatitude: existing.detectedLatitude || '',
      detectedLongitude: existing.detectedLongitude || '',
      detectedIp: existing.detectedIp || '',
      fingerprint,
      syncVersion: 1,
      stateRevision: 0,
      stateSha256: '',
      stateSizeBytes: 0,
      stateCookieCount: 0,
      stateSyncedAt: '',
      lastDeviceName: '',
      updatedAt: Date.now(),
    });

    const profiles = this.list();
    const index = profiles.findIndex((p) => p.id === id);
    if (index >= 0) profiles.splice(index + 1, 0, profile); else profiles.unshift(profile);
    this.store.setProfiles(email, profiles);

    let synced = false;
    let message = '';
    try {
      // No library argument: the copy must not inherit the original's
      // bookmarks/history/tabs, locally or in the cloud envelope.
      await this.sync.uploadProfile(profile, null);
      synced = true;
    } catch (error) {
      message = arabicError(error, 'نُسخ الملف محليًا؛ ستتم مزامنته عند توفر الاتصال.');
      this.store.saveSyncMeta(email, newProfileId, { pendingProfileUpload: true, lastError: message });
    }
    return { profile: this.publicProfile(this.get(newProfileId) || profile), synced, message };
  }

  /** Editor proxy check with draft values (password resolved in main only). */
  async checkProxyDraft(draft) {
    if (!isObject(draft)) throw new Error('بيانات الفحص غير صالحة.');
    const existing = draft.id ? this.get(str(draft.id, 128)) : null;
    const proxy = this.resolveDraftProxy(draft, existing);
    if (proxy.proxyId === 'direct') throw new Error('اختر بروكسيًا أولًا؛ الاتصال المباشر لا يُفحص.');
    const geo = await withTimeout(
      this.probeProxy(Object.assign({ id: 'probe', name: 'فحص' }, proxy)),
      PROBE_TIMEOUT_MS, 'انتهت مهلة فحص البروكسي؛ تحقق من المضيف والمنفذ وبيانات الدخول ثم حاول مجددًا.');
    return geo;
  }

  /**
   * Ensures a Windows fingerprint exists. For Android-created profiles the
   * Windows part is generated from the existing seed, Android fields and the
   * seed are preserved, and the merged payload is uploaded at first sync.
   */
  ensureWindowsFingerprint(profile) {
    const fp = parseFingerprintSafe(profile.fingerprint) || {};
    if (isObject(fp.windows)) return { profile, generated: false };
    const flags = fingerprintFlags(fp);
    const seed = flags.seed || seedForProfile(profile.id);
    let { android } = fingerprintParts(fp);
    if (!android.seed) {
      android = fingerprintLib.generateAndroidFingerprint(Object.assign({
        seed, presetId: flags.devicePresetId,
      }, flags));
    }
    const windows = generateWindows(seed, flags.windowsPresetId, flags);
    const merged = Object.assign({}, profile, {
      fingerprint: buildPayload(android, windows, flags),
      updatedAt: Date.now(),
    });
    const profiles = this.list();
    const index = profiles.findIndex((p) => p.id === profile.id);
    if (index >= 0) profiles[index] = merged;
    this.store.setProfiles(this.email(), profiles);
    this.store.saveSyncMeta(this.email(), profile.id, { pendingProfileUpload: true });
    return { profile: merged, generated: true };
  }

  /**
   * Pre-launch preparation, fail-closed: proxy geo probe through the proxy
   * itself, environment resolution and coherence checks. Throws Arabic
   * errors; the caller must not open a browsing window on failure.
   */
  async prepareOpen(id) {
    let profile = this.get(id);
    if (!profile) throw new Error('الملف غير موجود.');
    const ensured = this.ensureWindowsFingerprint(profile);
    profile = ensured.profile;

    let geo = null;
    if (profile.proxyId !== 'direct') {
      geo = await withTimeout(this.probeProxy(profile), PROBE_TIMEOUT_MS,
        'انتهت مهلة فحص البروكسي قبل الفتح؛ لن يُفتح الملف دون فحص ناجح.'); // throws -> no window
      profile = Object.assign({}, profile, {
        detectedCountry: geo.country || profile.detectedCountry || '',
        detectedCity: geo.city || profile.detectedCity || '',
        detectedCountryCode: geo.countryCode || profile.detectedCountryCode || '',
        detectedLocale: profileLib.proxyAcceptLanguages
          ? profileLib.proxyAcceptLanguages(geo.countryCode || profile.detectedCountryCode || '')
          : (profile.detectedLocale || ''),
        detectedTimeZone: geo.timeZone || profile.detectedTimeZone || '',
        detectedLatitude: String(geo.latitude),
        detectedLongitude: String(geo.longitude),
        detectedIp: geo.ip || profile.detectedIp || '',
        updatedAt: Date.now(),
      });
      const profiles = this.list();
      const index = profiles.findIndex((p) => p.id === profile.id);
      if (index >= 0) profiles[index] = profile;
      this.store.setProfiles(this.email(), profiles);
      // First-sync upload of a generated Windows fingerprint / fresh geo.
      // Non-fatal: the pending flag keeps it queued for the next sync.
      try {
        profile = await withTimeout(
          this.sync.uploadProfile(profile, this.store.getLibrary(this.email(), profile.id)),
          PROFILE_UPLOAD_TIMEOUT_MS, 'انتهت مهلة رفع إعدادات الملف.');
      } catch (_) {
        this.store.saveSyncMeta(this.email(), profile.id, { pendingProfileUpload: true });
      }
    }

    const env = this.resolveEnvironment(profile, geo);
    const issues = this.coherenceIssues(profile, env, geo);
    if (issues.length) {
      throw new Error('إعدادات بيئة هذا الملف غير متسقة (' + issues.join('، ') + '). أعد فحص البروكسي أو عدّل اللغة/المنطقة الزمنية/الموقع قبل التصفح.');
    }
    return { profile, env, geo };
  }

  resolveEnvironment(profile, geo) {
    const fp = parseFingerprintSafe(profile.fingerprint) || {};
    const flags = fingerprintFlags(fp);
    const direct = profile.proxyId === 'direct';
    const countryLanguage = {
      SY: 'ar-SY', SA: 'ar-SA', AE: 'ar-AE', EG: 'ar-EG', JO: 'ar-JO', LB: 'ar-LB',
      IQ: 'ar-IQ', TR: 'tr-TR', GB: 'en-GB', US: 'en-US', CA: 'en-CA', DE: 'de-DE',
      FR: 'fr-FR', ES: 'es-ES', IT: 'it-IT', NL: 'nl-NL', RU: 'ru-RU', IN: 'hi-IN',
      JP: 'ja-JP', KR: 'ko-KR', BR: 'pt-BR', CN: 'zh-CN',
    }[String(profile.detectedCountryCode || '').toUpperCase()] || 'en-US';
    const language = profile.languageMode === 'custom' && profile.language
      ? profile.language
      : (direct ? 'en-US' : [countryLanguage, 'en-US'].filter((v, i, a) => a.indexOf(v) === i).join(','));
    const timeZone = profile.timeZoneMode === 'custom' && profile.timeZone
      ? profile.timeZone
      : (direct ? 'UTC' : (profile.detectedTimeZone || 'UTC'));
    let locationMode = profile.locationMode || 'auto';
    let latitude = profile.latitude || '';
    let longitude = profile.longitude || '';
    if (locationMode === 'auto') {
      if (direct) {
        locationMode = 'off';
        latitude = '';
        longitude = '';
      } else if (profile.detectedLatitude && profile.detectedLongitude) {
        locationMode = 'resolved';
        latitude = profile.detectedLatitude;
        longitude = profile.detectedLongitude;
      }
    }
    if (locationMode === 'off') {
      latitude = '';
      longitude = '';
    }
    const defaults = {
      profileId: profile.id,
      // 'windows' names the shared desktop identity/state slot (Windows and
      // Linux hosts alike), not the host OS. The real host only surfaces in
      // no-isolation mode via util.realDesktopUserAgent().
      platform: 'windows',
      chromeVersion: chromeVersion(),
      language,
      languages: language.split(',').map((tag) => tag.trim()).filter(Boolean),
      acceptLanguage: language,
      timeZone,
      locationMode,
      latitude: latitude === '' ? null : Number(latitude),
      longitude: longitude === '' ? null : Number(longitude),
      networkType: flags.networkType,
      webrtcMode: flags.webrtcMode,
      highProtectionNoIsolation: flags.highProtectionNoIsolation,
      seed: flags.seed || seedForProfile(profile.id),
      fingerprint: isObject(fp.windows) ? fp.windows : null,
      windows: isObject(fp.windows) ? fp.windows : null,
      windowsFingerprint: isObject(fp.windows) ? fp.windows : null,
      androidFingerprint: fingerprintParts(fp).android,
      detectedIp: profile.detectedIp || (geo && geo.ip) || '',
      detectedCity: profile.detectedCity || (geo && geo.city) || '',
      countryCode: profile.detectedCountryCode || '',
      direct,
      proxy: direct ? null : {
        protocol: profile.protocol,
        host: profile.host,
        port: profile.port,
        hasAuth: Boolean(profile.username || profile.password),
      },
    };
    let resolved = null;
    try { resolved = profileLib.resolveEnvironment(profile, geo || null); } catch (_) { resolved = null; }
    if (!isObject(resolved)) {
      try { resolved = profileLib.resolveEnvironment(profile); } catch (_) { resolved = null; }
    }
    const env = Object.assign({}, defaults, isObject(resolved) ? resolved : {});
    // Critical fields always come from the verified profile/geo, not guesses.
    env.profileId = defaults.profileId;
    env.platform = 'windows';
    env.fingerprint = defaults.fingerprint;
    env.windows = defaults.windows;
    env.windowsFingerprint = defaults.windowsFingerprint;
    env.androidFingerprint = defaults.androidFingerprint;
    env.seed = defaults.seed;
    env.highProtectionNoIsolation = defaults.highProtectionNoIsolation;
    env.webrtcMode = env.webrtcMode || defaults.webrtcMode;
    env.networkType = env.networkType || defaults.networkType;
    env.language = env.language || defaults.language;
    env.languages = Array.isArray(env.languages) && env.languages.length ? env.languages : defaults.languages;
    env.acceptLanguage = env.acceptLanguage || env.language;
    env.timeZone = env.timeZone || defaults.timeZone;
    env.locationMode = env.locationMode || defaults.locationMode;
    if (env.latitude === undefined || env.latitude === null) env.latitude = defaults.latitude;
    if (env.longitude === undefined || env.longitude === null) env.longitude = defaults.longitude;
    if (direct && (profile.locationMode || 'auto') === 'auto') {
      env.locationMode = 'off';
      env.latitude = null;
      env.longitude = null;
    }
    if (env.locationMode === 'off') {
      env.latitude = null;
      env.longitude = null;
    }
    env.detectedIp = env.detectedIp || defaults.detectedIp;
    env.direct = direct;
    try { env.noiseSeeds = fingerprintLib.noiseSeeds(env.seed); } catch (_) {}
    return env;
  }

  coherenceIssues(profile, env, geo) {
    const issues = [];
    // lib/profile: checkEnvironmentCoherence(profile, geo) -> issue codes.
    const codeLabels = {
      language: 'لغة غير صالحة',
      languageMode: 'وضع لغة غير صالح',
      timeZone: 'منطقة زمنية غير صالحة',
      timeZoneMode: 'وضع منطقة زمنية غير صالح',
      locationMode: 'وضع موقع غير صالح',
      coordinates: 'إحداثيات موقع غير صالحة',
      'geoUnresolved:language': 'لم تُحسم لغة خروج البروكسي',
      'geoUnresolved:timeZone': 'لم تُكتشف المنطقة الزمنية لخروج البروكسي',
      'geoUnresolved:location': 'لم يُكتشف موقع خروج البروكسي',
      languageCountryMismatch: 'اللغة التلقائية لا تطابق بلد خروج البروكسي',
      timeZoneCountryMismatch: 'المنطقة الزمنية التلقائية لا تطابق بلد خروج البروكسي',
      locationCountryMismatch: 'الموقع التلقائي لا يطابق بلد خروج البروكسي',
      detectedCountryMismatch: 'تغيّر بلد خروج البروكسي عن المحفوظ؛ أعد الفحص',
    };
    let libIssues = [];
    try { libIssues = profileLib.checkEnvironmentCoherence(profile, geo || null) || []; } catch (_) { libIssues = []; }
    if (Array.isArray(libIssues)) {
      issues.push(...libIssues.map((code) => codeLabels[code] || String(code)));
    }

    // Own fail-closed checks (mirroring Android BrowserActivity).
    const direct = profile.proxyId === 'direct';
    if (!direct && (!env.timeZone || env.timeZone === 'UTC') && profile.timeZoneMode !== 'custom') {
      issues.push('لم تُكتشف المنطقة الزمنية لخروج البروكسي');
    }
    let zoneValid = false;
    try { zoneValid = Intl.supportedValuesOf('timeZone').includes(env.timeZone) || env.timeZone === 'UTC'; } catch (_) { zoneValid = Boolean(env.timeZone); }
    if (!zoneValid) issues.push('منطقة زمنية غير صالحة');
    if (!env.language || !/^[A-Za-z]{2,8}(?:-[A-Za-z0-9]{1,8})*(?:\s*,\s*[A-Za-z]{2,8}(?:-[A-Za-z0-9]{1,8})*)*$/.test(env.language)) {
      issues.push('لغة غير صالحة');
    }
    if (['custom', 'resolved'].includes(env.locationMode)) {
      const lat = Number(env.latitude);
      const lon = Number(env.longitude);
      if (!Number.isFinite(lat) || lat < -90 || lat > 90 || !Number.isFinite(lon) || lon < -180 || lon > 180) {
        issues.push('إحداثيات موقع غير صالحة');
      }
    }
    if (env.webrtcMode === 'public' && !direct) {
      const ip = String(env.detectedIp || '');
      const parts = ip.split('.');
      const validIpv4 = parts.length === 4 && parts.every((part) => /^\d{1,3}$/.test(part) && Number(part) <= 255);
      if (!validIpv4) issues.push('وضع WebRTC العام يحتاج عنوان خروج موثّقًا؛ أعد فحص البروكسي');
    }
    if (!env.highProtectionNoIsolation && !isObject(env.windowsFingerprint)) {
      issues.push('لا توجد بصمة سطح مكتب لهذا الملف');
    }
    return Array.from(new Set(issues.filter(Boolean)));
  }
}

module.exports = {
  ProfileService,
  windowsPresets,
  parseFingerprintSafe,
  fingerprintFlags,
  chromeVersion,
};
