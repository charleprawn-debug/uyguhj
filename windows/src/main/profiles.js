'use strict';
const crypto = require('node:crypto');
const net = require('node:net');
const { domainToASCII } = require('node:url');
const fingerprintLib = require('../lib/fingerprint');
const profileLib = require('../lib/profile');
const { isObject, str, newId, pick, arabicError, withTimeout } = require('./util');

const MAX_USERNAME_CHARS = 256;
const MAX_PASSWORD_CHARS = 1024;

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

/**
 * Normalizes a user-typed proxy host to the form the launch path
 * (lib/proxy isValidProxyHost) accepts: trailing root dot stripped, IDN
 * converted to punycode, bracketed IPv6 unbracketed. Underscore hostnames
 * are rejected with an explicit message: Chromium/lib-proxy would refuse
 * them at launch, so accepting them here would create a dead profile.
 */
function normalizeHostInput(raw) {
  let host = typeof raw === 'string' ? raw.trim() : '';
  if (!host) return '';
  if (host.startsWith('[') && host.endsWith(']')) host = host.slice(1, -1);
  if (net.isIP(host)) return host;
  if (host.endsWith('.')) host = host.slice(0, -1);
  if (host.includes('_')) {
    throw new Error('مضيف البروكسي يحتوي شرطة سفلية (_) غير مدعومة في عناوين البروكسي؛ اطلب من المزوّد اسم مضيف بدونها أو عنوان IP.');
  }
  if (/[^\x00-\x7F]/.test(host)) {
    const ascii = domainToASCII(host);
    if (!ascii) throw new Error('مضيف البروكسي الدولي (IDN) غير صالح؛ تحقق من الاسم أو استخدم صيغة punycode (xn--…).');
    host = ascii;
  }
  return host.toLowerCase();
}

function proxyIdentityOf(profile) {
  if (!profile) return '';
  return [profile.proxyId || 'manual', profile.protocol || '', profile.host || '',
    Number(profile.port) || 0, profile.username || ''].join('|');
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
      // Username/password/seed never reach the renderer: the editor only
      // learns whether they exist (hasUsername/hasPassword) and sends a new
      // value only when the user types or explicitly clears one.
      hasUsername: Boolean(profile.username),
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
      stateRevision: Number(profile.stateRevision) || 0,
      windowsStateRevision: Number(meta.windowsRevision) || 0,
      stateSizeBytes: Number(profile.stateSizeBytes) || 0,
      stateCookieCount: Number(profile.stateCookieCount) || 0,
      stateSyncedAt: profile.stateSyncedAt || '',
      lastDeviceName: profile.lastDeviceName || '',
      pendingSync: Boolean(meta.pendingProfileUpload),
      libraryDecryptBlocked: Boolean(meta.libraryDecryptBlocked),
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
        if (accountProxy.status && String(accountProxy.status).toLowerCase() !== 'active') {
          throw new Error('بروكسي الحساب المختار غير متاح الآن (حالته: ' + accountProxy.status + ')؛ لن يُستبدل بغيره بصمت. حدّث القائمة أو اختر بروكسيًا آخر صراحةً.');
        }
        return {
          proxyId,
          protocol: accountProxy.protocol,
          host: normalizeHostInput(accountProxy.host),
          port: accountProxy.port,
          username: accountProxy.username || '',
          password: accountProxy.password || '',
        };
      }
      if (existing && existing.proxyId === proxyId) {
        // Keep the profile's own saved settings (never silently substitute a
        // different account proxy); the editor warns it is unavailable.
        return {
          proxyId,
          protocol: existing.protocol,
          host: existing.host,
          port: existing.port,
          username: existing.username || '',
          password: existing.password || '',
        };
      }
      throw new Error('بروكسي الحساب المختار غير متاح الآن؛ لن يُستبدل بغيره بصمت. حدّث قائمة البروكسيات أو أدخل بروكسيًا يدويًا.');
    }
    const protocol = str(draft.protocol, 20).toLowerCase();
    if (protocol && !['http', 'socks5'].includes(protocol)) {
      throw new Error('بروتوكول البروكسي غير مدعوم؛ اختر HTTP أو SOCKS5.');
    }
    const host = normalizeHostInput(typeof draft.host === 'string' ? draft.host : '');
    const port = Number(draft.port) || 0;
    // Username: undefined = keep stored (editor never receives it);
    // explicit '' (clear button) = clear; a typed value = replace.
    const username = draft.username === undefined
      ? (existing && existing.proxyId === 'manual' ? existing.username || '' : '')
      : String(draft.username || '');
    if (username.length > MAX_USERNAME_CHARS) {
      throw new Error('اسم مستخدم البروكسي أطول من الحد المسموح (' + MAX_USERNAME_CHARS + ' حرفًا)؛ لم يُقصّ بصمت.');
    }
    let password;
    if (draft.clearPassword === true) {
      password = '';
    } else if (typeof draft.password === 'string' && draft.password !== '') {
      password = draft.password;
    } else if (existing && existing.password) {
      // Blank field means "keep" ONLY for the identical proxy identity.
      // Sending the stored password to a new host/port/protocol/username
      // (or carrying an account proxy's password into a manual proxy)
      // requires explicit confirmation (keepPassword) or re-entry.
      const sameIdentity = existing.proxyId === 'manual' &&
        (existing.protocol || 'socks5') === (protocol || 'socks5') &&
        normalizeHostInput(existing.host || '') === host &&
        (Number(existing.port) || 0) === port &&
        (existing.username || '') === username;
      if (sameIdentity || draft.keepPassword === true) {
        password = existing.password;
      } else {
        throw new Error(
          'غيّرت هوية البروكسي (المضيف/المنفذ/البروتوكول/اسم المستخدم) وكلمة المرور المحفوظة لن تُرسل إلى المضيف الجديد بصمت. ' +
          'أعد كتابة كلمة المرور، أو امسحها صراحةً بزر «مسح كلمة المرور» إن كان البروكسي الجديد بلا مصادقة.');
      }
    } else {
      password = '';
    }
    if (password.length > MAX_PASSWORD_CHARS) {
      throw new Error('كلمة مرور البروكسي أطول من الحد المسموح (' + MAX_PASSWORD_CHARS + ' حرفًا)؛ لم تُقصّ بصمت.');
    }
    return {
      proxyId,
      protocol: protocol === 'http' ? 'http' : 'socks5',
      host,
      port,
      username,
      password,
    };
  }

  validateDraft(profile) {
    // Raw-field guards first: normalizeProfile coerces unknown protocol to
    // 'direct' and unknown modes to 'auto', which must never silently
    // downgrade a proxied profile or discard a user choice.
    if (profile.protocol !== undefined &&
        !['direct', 'http', 'socks5'].includes(String(profile.protocol).toLowerCase())) {
      throw new Error('بروتوكول البروكسي غير مدعوم؛ اختر HTTP أو SOCKS5 أو الاتصال المباشر.');
    }
    if (profile.languageMode !== undefined && !['auto', 'custom'].includes(profile.languageMode)) {
      throw new Error('وضع اللغة غير صالح؛ اختر تلقائي أو مخصص.');
    }
    if (profile.timeZoneMode !== undefined && !['auto', 'custom'].includes(profile.timeZoneMode)) {
      throw new Error('وضع المنطقة الزمنية غير صالح؛ اختر تلقائي أو مخصص.');
    }
    if (profile.locationMode !== undefined &&
        !['auto', 'custom', 'off', 'resolved'].includes(profile.locationMode)) {
      throw new Error('وضع الموقع غير صالح؛ اختر تلقائي أو مخصص أو مغلق.');
    }
    if (typeof profile.notes === 'string' && profile.notes.length > 2000) {
      throw new Error('الملاحظات أطول من الحد المسموح (2000 حرف)؛ لم تُقصّ بصمت.');
    }
    if (typeof profile.language === 'string' && profile.language.length > 128) {
      throw new Error('رمز اللغة أطول من الحد المسموح؛ أدخل رمزًا مثل ar-SA أو en-US.');
    }
    if (typeof profile.host === 'string' && profile.host.trim().length > 253) {
      throw new Error('مضيف البروكسي أطول من الحد المسموح (253 حرفًا).');
    }

    let normalized = profile;
    try {
      const result = profileLib.normalizeProfile(profile);
      if (isObject(result)) normalized = Object.assign({}, profile, result);
    } catch (_) {}
    // normalizeProfile drops sync bookkeeping; restore it from the draft.
    for (const field of ['syncVersion', 'stateRevision', 'stateSha256', 'stateSizeBytes',
      'stateCookieCount', 'stateSyncedAt', 'lastDeviceName', 'updatedAt', 'detectedCity']) {
      if (profile[field] !== undefined) normalized[field] = profile[field];
    }
    normalized.host = normalizeHostInput(normalized.host || '');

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
    // Every lib issue code is translated; none is dropped for being English.
    const codeLabels = {
      id: 'معرّف الملف غير صالح.',
      name: 'اكتب اسمًا للملف لا يتجاوز 80 حرفًا.',
      groupName: 'اسم المجموعة يجب ألا يتجاوز 60 حرفًا.',
      notes: 'الملاحظات يجب ألا تتجاوز 2000 حرف.',
      tags: 'الوسوم غير صالحة (20 وسمًا كحد أقصى، كل وسم 40 حرفًا).',
      proxyId: 'معرّف البروكسي غير صالح.',
      protocol: 'بروتوكول البروكسي غير مدعوم؛ اختر HTTP أو SOCKS5 أو الاتصال المباشر.',
      host: 'مضيف البروكسي غير صالح؛ أدخل اسم مضيف أو IP صحيحًا دون مخطط (://) أو مسار أو منفذ.',
      port: 'أدخل منفذ بروكسي صالحًا بين 1 و65535.',
      username: 'اسم مستخدم البروكسي غير صالح أو أطول من ' + MAX_USERNAME_CHARS + ' حرفًا.',
      password: 'كلمة مرور البروكسي غير صالحة أو أطول من ' + MAX_PASSWORD_CHARS + ' حرفًا؛ لم تُقصّ بصمت.',
      languageMode: 'وضع اللغة غير صالح.',
      language: 'رمز اللغة غير صالح؛ أدخل رمز BCP 47 مثل ar-SA أو en-US.',
      timeZoneMode: 'وضع المنطقة الزمنية غير صالح.',
      timeZone: 'أدخل منطقة زمنية IANA صحيحة مثل Europe/Berlin.',
      locationMode: 'وضع الموقع غير صالح.',
      coordinates: 'أدخل خطي عرض وطول رقميين ضمن الحدود الصحيحة (العرض -90..90، الطول -180..180).',
      detectedCountry: 'بيانات بلد الخروج المكتشفة غير صالحة؛ أعد فحص البروكسي.',
      detectedCountryCode: 'رمز بلد الخروج المكتشف غير صالح؛ أعد فحص البروكسي.',
      detectedLocale: 'لغة الخروج المكتشفة غير صالحة؛ أعد فحص البروكسي.',
      detectedTimeZone: 'المنطقة الزمنية المكتشفة غير صالحة؛ أعد فحص البروكسي.',
      detectedIp: 'عنوان IP الخروج المكتشف غير صالح؛ أعد فحص البروكسي.',
      detectedCoordinates: 'إحداثيات الخروج المكتشفة غير صالحة؛ أعد فحص البروكسي.',
      fingerprint: 'بصمة الملف غير صالحة.',
      'fingerprint.seed': 'بذرة بصمة الملف غير صالحة.',
      'fingerprint.networkType': 'نوع الشبكة في البصمة غير صالح.',
      'fingerprint.webrtcMode': 'وضع WebRTC في البصمة غير صالح.',
    };
    const own = [];
    if (!str(normalized.name, 500).trim()) own.push('اكتب اسمًا للملف.');
    if (normalized.proxyId !== 'direct' && normalized.protocol !== 'direct') {
      if (!str(normalized.host, 255).trim()) own.push('أدخل عنوان البروكسي أو اختر الاتصال المباشر.');
      if (!Number.isInteger(Number(normalized.port)) ||
          !(Number(normalized.port) >= 1 && Number(normalized.port) <= 65535)) {
        own.push('أدخل منفذًا صالحًا بين 1 و65535.');
      }
    }
    if (normalized.languageMode === 'custom' && !str(normalized.language, 200).trim()) {
      own.push('أدخل رمز لغة مثل ar-SA أو en-US.');
    }
    if (normalized.timeZoneMode === 'custom' && !str(normalized.timeZone, 64).trim()) {
      own.push('أدخل منطقة زمنية IANA صحيحة مثل Europe/Berlin.');
    }
    if (normalized.locationMode === 'custom') {
      const latText = str(normalized.latitude, 40).trim();
      const lonText = str(normalized.longitude, 40).trim();
      const decimal = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/;
      // Empty strings are NOT 0: both coordinates are required and numeric.
      if (!decimal.test(latText) || !decimal.test(lonText) ||
          Number(latText) < -90 || Number(latText) > 90 ||
          Number(lonText) < -180 || Number(lonText) > 180) {
        own.push('أدخل خطي عرض وطول رقميين ضمن الحدود الصحيحة؛ الحقول الفارغة غير مقبولة.');
      }
    }
    const translated = issues.map((issue) => {
      const code = String(issue);
      return codeLabels[code] || (/[\u0600-\u06FF]/.test(code) ? code : 'بيانات الملف غير صالحة (' + code + ').');
    });
    const all = Array.from(new Set(own.concat(translated)));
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
    // Explicitly saving a profile whose delete is still queued is an
    // explicit resurrection by the user; anything else stays tombstoned.
    const resurrect = !existing &&
      (this.store.isPendingDelete(email, id) || Boolean(this.store.recentDeleteAt(email, id)));
    if (existing && draft.presetChanged === true && draft.regenerateWindows !== true) {
      throw new Error('غيّرت preset بصمة سطح المكتب؛ أكّد إعادة توليد البصمة لتطبيقه، أو أعد الاختيار السابق. لن يكون تغيير الـ preset زرًا ميتًا بصمت.');
    }
    const proxy = this.resolveDraftProxy(draft, existing);
    for (const [field, allowed, label] of [
      ['networkType', ['cellular', 'wifi', 'auto'], 'نوع الشبكة'],
      ['webrtcMode', ['proxy', 'disabled', 'public'], 'وضع WebRTC'],
      ['languageMode', ['auto', 'custom'], 'وضع اللغة'],
      ['timeZoneMode', ['auto', 'custom'], 'وضع المنطقة الزمنية'],
      ['locationMode', ['auto', 'custom', 'off'], 'وضع الموقع'],
    ]) {
      if (draft[field] !== undefined && !allowed.includes(draft[field])) {
        throw new Error(label + ' غير صالح؛ اختر قيمة مدعومة بدل تحويله صامتًا لافتراضي.');
      }
    }
    const networkType = draft.networkType || 'cellular';
    const webrtcMode = draft.webrtcMode || 'proxy';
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
    const hasFreshDetected = Boolean(detected.country || detected.countryCode || detected.ip);
    // Detected geo belongs to a proxy identity: when the identity changes
    // and no fresh probe result is supplied, stale geo is cleared instead
    // of describing the new proxy with the old proxy's exit.
    const identityChanged = Boolean(existing) &&
      proxyIdentityOf(existing) !== proxyIdentityOf(proxy);
    const keepDetected = existing && !identityChanged ? existing : null;
    const profile = this.validateDraft({
      id,
      name: typeof draft.name === 'string' ? draft.name.trim() : '',
      groupName: typeof draft.groupName === 'string' ? draft.groupName.trim() : '',
      notes: typeof draft.notes === 'string' ? draft.notes.trim() : '',
      tags: Array.isArray(draft.tags)
        ? draft.tags.map((tag) => String(tag).trim()).filter(Boolean)
        : [],
      proxyId: proxy.proxyId,
      protocol: proxy.protocol,
      host: proxy.host,
      port: proxy.port,
      username: proxy.username,
      password: proxy.password,
      languageMode: draft.languageMode === 'custom' ? 'custom' : 'auto',
      language: draft.languageMode === 'custom' && typeof draft.language === 'string' ? draft.language.trim() : '',
      timeZoneMode: draft.timeZoneMode === 'custom' ? 'custom' : 'auto',
      timeZone: draft.timeZoneMode === 'custom' && typeof draft.timeZone === 'string' ? draft.timeZone.trim() : '',
      locationMode: ['auto', 'custom', 'off'].includes(draft.locationMode) ? draft.locationMode : 'auto',
      latitude: draft.locationMode === 'custom' ? str(draft.latitude, 40).trim() : '',
      longitude: draft.locationMode === 'custom' ? str(draft.longitude, 40).trim() : '',
      detectedCountry: str(hasFreshDetected ? detected.country : (keepDetected && keepDetected.detectedCountry), 120),
      detectedCity: str(hasFreshDetected ? detected.city : (keepDetected && keepDetected.detectedCity), 120),
      detectedCountryCode: str(hasFreshDetected ? detected.countryCode : (keepDetected && keepDetected.detectedCountryCode), 8),
      detectedLocale: str(hasFreshDetected ? detected.locale : (keepDetected && keepDetected.detectedLocale), 40),
      detectedTimeZone: str(hasFreshDetected ? detected.timeZone : (keepDetected && keepDetected.detectedTimeZone), 64),
      detectedLatitude: str(hasFreshDetected && detected.latitude !== undefined ? detected.latitude : (keepDetected && keepDetected.detectedLatitude), 40),
      detectedLongitude: str(hasFreshDetected && detected.longitude !== undefined ? detected.longitude : (keepDetected && keepDetected.detectedLongitude), 40),
      detectedIp: str(hasFreshDetected ? detected.ip : (keepDetected && keepDetected.detectedIp), 64),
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
    if (profile.protocol === 'direct' && profile.locationMode === 'auto') profile.locationMode = 'off';

    if (resurrect) this.store.clearPendingDelete(email, id);
    this.store.clearRecentDelete(email, id);
    const profiles = this.list();
    const index = profiles.findIndex((p) => p.id === id);
    if (index >= 0) profiles[index] = profile; else profiles.unshift(profile);
    this.store.setProfiles(email, profiles);

    let synced = false;
    let message = '';
    try {
      await this.sync.uploadProfile(profile, this.store.getLibrary(email, id),
        resurrect ? { resurrect: true } : undefined);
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
    // Tombstone first: from this moment deferred uploads cannot resurrect
    // the profile, and account sync retries the cloud delete until it
    // succeeds. Only a confirmed cloud delete clears the tombstone.
    this.store.markPendingDelete(email, id);
    this.store.setProfiles(email, this.list().filter((p) => p.id !== id));
    this.store.deleteProfileData(email, id);
    let remoteError = '';
    try {
      await this.sync.api.deleteBrowserProfile(id);
      this.store.clearPendingDelete(email, id);
    } catch (error) {
      remoteError = arabicError(error, 'تعذّر الحذف من السحابة الآن؛ سيُعاد تلقائيًا عند المزامنة ولن يقوم الملف من جديد.');
    }
    return { remoteError, pendingDelete: Boolean(remoteError) };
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
    if (proxy.protocol === 'direct') throw new Error('اختر بروكسيًا أولًا؛ الاتصال المباشر لا يُفحص.');
    // Same structural validation as save, so the probe never sends
    // credentials to a malformed host or with truncated credentials.
    this.validateDraft(Object.assign({
      id: existing ? existing.id : 'probe',
      name: 'فحص',
      languageMode: 'auto', timeZoneMode: 'auto', locationMode: 'auto',
      fingerprint: existing ? existing.fingerprint : null,
    }, proxy));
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
    if (profile.protocol !== 'direct') {
      geo = await withTimeout(this.probeProxy(profile), PROBE_TIMEOUT_MS,
        'انتهت مهلة فحص البروكسي قبل الفتح؛ لن يُفتح الملف دون فحص ناجح.'); // throws -> no window
      // Merge geo into the CURRENT stored profile: an edit made while the
      // probe was in flight must not be overwritten by the pre-probe copy.
      const currentBeforeGeo = this.get(profile.id);
      if (!currentBeforeGeo) throw new Error('حُذف هذا الملف أثناء فحص البروكسي؛ لن يُفتح.');
      profile = Object.assign({}, currentBeforeGeo, {
        detectedCountry: geo.country || currentBeforeGeo.detectedCountry || '',
        detectedCity: geo.city || currentBeforeGeo.detectedCity || '',
        detectedCountryCode: geo.countryCode || currentBeforeGeo.detectedCountryCode || '',
        detectedLocale: profileLib.proxyAcceptLanguages
          ? profileLib.proxyAcceptLanguages(geo.countryCode || currentBeforeGeo.detectedCountryCode || '')
          : (currentBeforeGeo.detectedLocale || ''),
        detectedTimeZone: geo.timeZone || currentBeforeGeo.detectedTimeZone || '',
        detectedLatitude: String(geo.latitude),
        detectedLongitude: String(geo.longitude),
        detectedIp: geo.ip || currentBeforeGeo.detectedIp || '',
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
    const direct = profile.protocol === 'direct';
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
    const direct = profile.protocol === 'direct';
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
  normalizeHostInput,
  windowsPresets,
  parseFingerprintSafe,
  fingerprintFlags,
  chromeVersion,
};
