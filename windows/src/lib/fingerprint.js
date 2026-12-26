'use strict';
/**
 * Device fingerprints for the Windows build, compatible with the Android
 * cloud fingerprint (BrowserIdentity.kt / ProfileFingerprint).
 *
 * A profile carries ONE seed. The Android identity (top-level fields, exactly
 * as Android writes them) and the Windows identity (nested under `windows`)
 * are both derived deterministically from that seed, so the same profile
 * renders the same device on every machine and old Android clients simply
 * ignore the unknown `windows` field.
 *
 * Windows notes:
 * - width/height are CSS pixels as reported by screen.width/height, i.e.
 *   physical resolution divided by devicePixelRatio (a 1920x1080 panel at
 *   125% scaling reports 1536x864 @ 1.25).
 * - deviceMemory: Chrome reports navigator.deviceMemory rounded down to a
 *   power of two and capped at 8, so real machines show 0.25..8 and almost
 *   every desktop/laptop with >=8GB RAM shows exactly 8. Presets therefore
 *   only use 4 or 8; claiming 16/32 would itself be a fingerprinting tell.
 * - maxTouchPoints is 0 except on the touchscreen-laptop preset (10, the
 *   value Windows/Chrome report for typical 10-point touch panels).
 * - The UA is frozen-format Chrome on Windows: both Windows 10 and 11 report
 *   "Windows NT 10.0; Win64; x64"; the OS distinction only shows in UA-CH
 *   platformVersion, handled by inject.js. chromeVersion must be the real
 *   Chromium version of the Electron build, supplied by the caller.
 */
const crypto = require('node:crypto');

const ANDROID_VERSION = 2;
const WINDOWS_VERSION = 1;
// Must match the pinned GeckoView dependency on Android; never claim another engine.
const GECKO_MAJOR = 157;
const SEED_PATTERN = /^[0-9a-f]{64}$/;
const NETWORK_TYPES = ['cellular', 'wifi', 'auto'];
const WEBRTC_MODES = ['proxy', 'disabled', 'public'];
const CHROME_VERSION_PATTERN = /^\d+(\.\d+){1,3}$/;

function sha256Hex(text) {
  return crypto.createHash('sha256').update(text, 'utf8').digest('hex');
}

/** Same derivation as BrowserIdentity.derive: sha256("kun/privacy/v1/" + id). */
function seedFromProfileId(profileId) {
  if (typeof profileId !== 'string' || profileId.trim() === '' || profileId.length > 256) {
    throw new TypeError('profileId must be a non-blank string of at most 256 chars');
  }
  return sha256Hex(`kun/privacy/v1/${profileId}`);
}

function requireSeed(seed) {
  if (typeof seed !== 'string' || !SEED_PATTERN.test(seed)) {
    throw new TypeError('seed must be 64 lowercase hex chars');
  }
  return seed;
}

function resolveSeed({ profileId, seed }) {
  if (seed !== undefined && seed !== null && seed !== '') return requireSeed(seed);
  if (profileId !== undefined && profileId !== null && profileId !== '') {
    return seedFromProfileId(profileId);
  }
  throw new TypeError('either profileId or seed is required');
}

function normalizeChoice(value, allowed, fallback, name) {
  const v = value === undefined || value === null ? fallback : String(value).toLowerCase();
  if (!allowed.includes(v)) throw new TypeError(`${name} must be one of ${allowed.join('/')}`);
  return v;
}

// ---------------------------------------------------------------------------
// Android presets: identical order and values to BrowserIdentity.presets.
// Ordering is load-bearing — existing profileId derivations index into it.
// ---------------------------------------------------------------------------
function androidPreset(id, label, android, model, build, vendor, renderer, width, height, pixelRatio, cores) {
  return Object.freeze({
    id,
    label,
    android,
    model,
    build,
    vendor,
    renderer,
    width,
    height,
    pixelRatio,
    hardwareConcurrency: cores,
    userAgent: `Mozilla/5.0 (Android ${android}; Mobile; rv:${GECKO_MAJOR}.0) Gecko/${GECKO_MAJOR}.0 Firefox/${GECKO_MAJOR}.0`,
  });
}

const ANDROID_PRESETS = Object.freeze([
  androidPreset('pixel-7', 'Pixel 7 · Android 13', 13, 'Pixel 7', 'TQ3A.230805.001', 'ARM', 'Mali-G710', 412, 915, 2.625, 8),
  androidPreset('pixel-8', 'Pixel 8 · Android 14', 14, 'Pixel 8', 'UP1A.231005.007', 'ARM', 'Mali-G715', 412, 915, 2.625, 9),
  androidPreset('galaxy-s23-ultra', 'Galaxy S23 Ultra · Android 13', 13, 'SM-S918B', 'TP1A.220624.014', 'Qualcomm', 'Adreno (TM) 740', 384, 824, 3.75, 8),
  androidPreset('galaxy-s22', 'Galaxy S22 · Android 12', 12, 'SM-S901B', 'SP1A.210812.016', 'Samsung', 'Samsung Xclipse 920', 360, 780, 3.0, 8),
  androidPreset('oneplus-11', 'OnePlus 11 · Android 13', 13, 'CPH2449', 'TP1A.220905.001', 'Qualcomm', 'Adreno (TM) 740', 412, 919, 3.5, 8),
  androidPreset('pixel-6', 'Pixel 6 · Android 12', 12, 'Pixel 6', 'SQ3A.220705.003', 'ARM', 'Mali-G78', 412, 915, 2.625, 8),
]);

/**
 * Android-shaped fingerprint object (the top level of the cloud payload).
 * presetId 'auto' picks deterministically from the seed exactly like
 * BrowserIdentity.derive (first 8 hex chars mod preset count).
 */
function generateAndroidFingerprint({
  profileId,
  seed,
  presetId = 'auto',
  networkType = 'cellular',
  webrtcMode = 'proxy',
  highProtectionNoIsolation = false,
} = {}) {
  const resolvedSeed = resolveSeed({ profileId, seed });
  let preset;
  if (presetId === 'auto' || presetId === undefined || presetId === null) {
    preset = ANDROID_PRESETS[parseInt(resolvedSeed.slice(0, 8), 16) % ANDROID_PRESETS.length];
  } else {
    preset = ANDROID_PRESETS.find((p) => p.id === presetId);
    if (!preset) throw new TypeError(`unknown Android presetId: ${presetId}`);
  }
  return {
    version: ANDROID_VERSION,
    seed: resolvedSeed,
    devicePresetId: presetId === 'auto' || presetId == null ? 'auto' : preset.id,
    deviceLabel: preset.label,
    userAgent: preset.userAgent,
    vendor: preset.vendor,
    renderer: preset.renderer,
    width: preset.width,
    height: preset.height,
    pixelRatio: preset.pixelRatio,
    platform: 'Linux armv8l',
    hardwareConcurrency: preset.hardwareConcurrency,
    networkType: normalizeChoice(networkType, NETWORK_TYPES, 'cellular', 'networkType'),
    webrtcMode: normalizeChoice(webrtcMode, WEBRTC_MODES, 'proxy', 'webrtcMode'),
    highProtectionNoIsolation: highProtectionNoIsolation === true,
  };
}

// ---------------------------------------------------------------------------
// Windows presets: coherent cohorts only. GPU strings are the real ANGLE
// Direct3D11 forms Chrome exposes via WEBGL_debug_renderer_info.
// ---------------------------------------------------------------------------
function windowsPreset(id, label, os, vendor, renderer, width, height, pixelRatio, cores, deviceMemory, maxTouchPoints) {
  return Object.freeze({
    id, label, os, vendor, renderer, width, height, pixelRatio,
    hardwareConcurrency: cores, deviceMemory, maxTouchPoints,
  });
}

const NVIDIA = 'Google Inc. (NVIDIA)';
const AMD = 'Google Inc. (AMD)';
const INTEL = 'Google Inc. (Intel)';
const angle = (vendorShort, gpu) =>
  `ANGLE (${vendorShort}, ${gpu} Direct3D11 vs_5_0 ps_5_0, D3D11)`;

const WINDOWS_PRESETS = Object.freeze([
  windowsPreset('win11-rtx4060-1440p', 'Windows 11 · RTX 4060 · 2560×1440', 'Windows 11',
    NVIDIA, angle('NVIDIA', 'NVIDIA GeForce RTX 4060'), 2560, 1440, 1, 16, 8, 0),
  windowsPreset('win11-rtx4070-4k', 'Windows 11 · RTX 4070 · 3840×2160', 'Windows 11',
    NVIDIA, angle('NVIDIA', 'NVIDIA GeForce RTX 4070'), 3840, 2160, 1, 16, 8, 0),
  windowsPreset('win11-rtx3060-1080p', 'Windows 11 · RTX 3060 · 1920×1080', 'Windows 11',
    NVIDIA, angle('NVIDIA', 'NVIDIA GeForce RTX 3060'), 1920, 1080, 1, 12, 8, 0),
  windowsPreset('win10-gtx1650-1080p', 'Windows 10 · GTX 1650 · 1920×1080', 'Windows 10',
    NVIDIA, angle('NVIDIA', 'NVIDIA GeForce GTX 1650'), 1920, 1080, 1, 8, 8, 0),
  windowsPreset('win11-rtx3050-laptop', 'Windows 11 · RTX 3050 Laptop · 1536×864', 'Windows 11',
    NVIDIA, angle('NVIDIA', 'NVIDIA GeForce RTX 3050 Laptop GPU'), 1536, 864, 1.25, 8, 8, 0),
  windowsPreset('win11-rx6600-1080p', 'Windows 11 · RX 6600 · 1920×1080', 'Windows 11',
    AMD, angle('AMD', 'AMD Radeon RX 6600'), 1920, 1080, 1, 12, 8, 0),
  windowsPreset('win11-radeon780m-laptop', 'Windows 11 · Radeon 780M · 1536×864', 'Windows 11',
    AMD, angle('AMD', 'AMD Radeon 780M'), 1536, 864, 1.25, 8, 8, 0),
  windowsPreset('win10-vega8-1080p', 'Windows 10 · Radeon Vega 8 · 1920×1080', 'Windows 10',
    AMD, angle('AMD', 'AMD Radeon(TM) Vega 8 Graphics'), 1920, 1080, 1, 6, 8, 0),
  windowsPreset('win11-uhd770-1080p', 'Windows 11 · Intel UHD 770 · 1920×1080', 'Windows 11',
    INTEL, angle('Intel', 'Intel(R) UHD Graphics 770'), 1920, 1080, 1, 8, 8, 0),
  windowsPreset('win11-irisxe-laptop', 'Windows 11 · Intel Iris Xe · 1536×864', 'Windows 11',
    INTEL, angle('Intel', 'Intel(R) Iris(R) Xe Graphics'), 1536, 864, 1.25, 8, 8, 0),
  windowsPreset('win11-irisxe-touch', 'Windows 11 · Intel Iris Xe Touch · 1536×864', 'Windows 11',
    INTEL, angle('Intel', 'Intel(R) Iris(R) Xe Graphics'), 1536, 864, 1.25, 8, 8, 10),
  windowsPreset('win10-uhd630-1080p', 'Windows 10 · Intel UHD 630 · 1920×1080', 'Windows 10',
    INTEL, angle('Intel', 'Intel(R) UHD Graphics 630'), 1920, 1080, 1, 6, 4, 0),
  windowsPreset('win10-uhd620-laptop', 'Windows 10 · Intel UHD 620 · 1366×768', 'Windows 10',
    INTEL, angle('Intel', 'Intel(R) UHD Graphics 620'), 1366, 768, 1, 4, 4, 0),
  // 2560x1440 panel at 150% scaling: CSS size is 2560/1.5 x 1440/1.5 =
  // 1707x960 (what screen.width/height report). Storing 2560x1440 @1.5
  // would claim a 3840x2160 panel while labelling it 1440p.
  windowsPreset('win11-rtx4060-1440p-scaled', 'Windows 11 · RTX 4060 · 2560×1440 @150%', 'Windows 11',
    NVIDIA, angle('NVIDIA', 'NVIDIA GeForce RTX 4060'), 1707, 960, 1.5, 12, 8, 0),
]);

function requireChromeVersion(chromeVersion) {
  if (typeof chromeVersion !== 'string' || !CHROME_VERSION_PATTERN.test(chromeVersion)) {
    throw new TypeError('chromeVersion is required and must be digits and dots, e.g. "130.0.6723.91"');
  }
  return chromeVersion;
}

/**
 * Chrome 110+ User-Agent Reduction: the UA string freezes minor/build/patch
 * to ".0.0.0" (e.g. "131.0.6778.86" -> "131.0.0.0"), while full version
 * stays in UA-CH fullVersionList / Sec-CH-UA-Full-Version-List.
 */
function reducedChromeVersion(chromeVersion) {
  const version = requireChromeVersion(chromeVersion);
  const major = version.split('.')[0];
  return `${major}.0.0.0`;
}

function windowsUserAgent(chromeVersion) {
  return `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${reducedChromeVersion(chromeVersion)} Safari/537.36`;
}

/**
 * Windows fingerprint. Preset choice is deterministic from the seed but uses
 * a different seed segment (chars 40..48) than the Android preset (0..8) so
 * the two device choices are not correlated.
 */
function generateWindowsFingerprint({
  profileId,
  seed,
  presetId = 'auto',
  chromeVersion,
  networkType = 'cellular',
  webrtcMode = 'proxy',
  highProtectionNoIsolation = false,
} = {}) {
  const version = requireChromeVersion(chromeVersion);
  const resolvedSeed = resolveSeed({ profileId, seed });
  let preset;
  if (presetId === 'auto' || presetId === undefined || presetId === null) {
    preset = WINDOWS_PRESETS[parseInt(resolvedSeed.slice(40, 48), 16) % WINDOWS_PRESETS.length];
  } else {
    preset = WINDOWS_PRESETS.find((p) => p.id === presetId);
    if (!preset) throw new TypeError(`unknown Windows presetId: ${presetId}`);
  }
  return {
    version: WINDOWS_VERSION,
    seed: resolvedSeed,
    presetId: preset.id,
    label: preset.label,
    os: preset.os,
    platform: 'Win32',
    userAgent: windowsUserAgent(version),
    vendor: preset.vendor,
    renderer: preset.renderer,
    width: preset.width,
    height: preset.height,
    pixelRatio: preset.pixelRatio,
    hardwareConcurrency: preset.hardwareConcurrency,
    deviceMemory: preset.deviceMemory,
    maxTouchPoints: preset.maxTouchPoints,
    networkType: normalizeChoice(networkType, NETWORK_TYPES, 'cellular', 'networkType'),
    webrtcMode: normalizeChoice(webrtcMode, WEBRTC_MODES, 'proxy', 'webrtcMode'),
    highProtectionNoIsolation: highProtectionNoIsolation === true,
  };
}

const WINDOWS_UA_PATTERN =
  /^Mozilla\/5\.0 \(Windows NT 10\.0; Win64; x64\) AppleWebKit\/537\.36 \(KHTML, like Gecko\) Chrome\/(\d+(?:\.\d+){1,3}) Safari\/537\.36$/;

/**
 * Cohort coherence check, mirroring BrowserIdentity.validate on Android:
 * every device field must come from a single preset. Returns issue codes;
 * empty array means a plausible real Windows machine.
 */
function validateWindowsFingerprint(fp, chromeVersion) {
  const issues = [];
  if (!fp || typeof fp !== 'object' || Array.isArray(fp)) return ['fingerprint'];
  if (fp.version !== WINDOWS_VERSION) issues.push('version');
  if (typeof fp.seed !== 'string' || !SEED_PATTERN.test(fp.seed)) issues.push('seed');
  if (fp.platform !== 'Win32') issues.push('platform');
  if (fp.os !== 'Windows 10' && fp.os !== 'Windows 11') issues.push('os');
  if (!NETWORK_TYPES.includes(String(fp.networkType).toLowerCase())) issues.push('networkType');
  if (!WEBRTC_MODES.includes(String(fp.webrtcMode).toLowerCase())) issues.push('webrtcMode');
  if (typeof fp.highProtectionNoIsolation !== 'boolean') issues.push('highProtectionNoIsolation');

  const ua = typeof fp.userAgent === 'string' ? WINDOWS_UA_PATTERN.exec(fp.userAgent) : null;
  if (!ua) {
    issues.push('userAgent');
  } else if (chromeVersion !== undefined && chromeVersion !== null) {
    const expectedReduced = reducedChromeVersion(chromeVersion);
    if (ua[1] !== expectedReduced && ua[1] !== chromeVersion) {
      issues.push('chromeVersion');
    }
  }

  const cohort = WINDOWS_PRESETS.filter(
    (p) =>
      p.os === fp.os &&
      p.vendor === fp.vendor &&
      p.renderer === fp.renderer &&
      p.width === fp.width &&
      p.height === fp.height &&
      p.pixelRatio === fp.pixelRatio &&
      p.hardwareConcurrency === fp.hardwareConcurrency &&
      p.deviceMemory === fp.deviceMemory &&
      p.maxTouchPoints === fp.maxTouchPoints,
  );
  if (cohort.length === 0) issues.push('deviceCohort');
  if (fp.presetId !== 'auto' && cohort.every((p) => p.id !== fp.presetId)) {
    issues.push('presetId');
  }
  if (cohort.length > 0 && fp.label !== undefined && cohort.every((p) => p.label !== fp.label)) {
    issues.push('label');
  }
  return issues;
}

/**
 * Merges the Windows identity into the Android-shaped cloud payload as a
 * nested `windows` object. Android fields are copied untouched; a null
 * windows value omits the key (payload stays byte-shape compatible with
 * what Android writes).
 */
function buildFingerprintPayload({ android, windows } = {}) {
  if (!android || typeof android !== 'object' || Array.isArray(android)) {
    throw new TypeError('android fingerprint object is required');
  }
  const payload = { ...android };
  delete payload.windows;
  if (windows !== undefined && windows !== null) {
    if (typeof windows !== 'object' || Array.isArray(windows)) {
      throw new TypeError('windows fingerprint must be an object or null');
    }
    payload.windows = { ...windows };
  }
  return payload;
}

/** Splits a stored fingerprint payload (object or JSON string). */
function parseFingerprint(json) {
  let obj = json;
  if (typeof json === 'string') {
    try {
      obj = JSON.parse(json);
    } catch {
      throw new TypeError('fingerprint JSON is not parseable');
    }
  }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
    throw new TypeError('fingerprint must be an object or JSON string');
  }
  const { windows, ...android } = obj;
  return {
    android,
    windows:
      windows && typeof windows === 'object' && !Array.isArray(windows) ? windows : null,
  };
}

/**
 * Per-surface noise seeds from seed segments, same layout as
 * BrowserIdentity (canvas/webgl/audio/rect/media at 8-hex-char strides)
 * plus a network segment at 40..48. Values are signed 32-bit ints, matching
 * Kotlin's String.toLong(16).toInt() truncation.
 */
function noiseSeeds(seed) {
  requireSeed(seed);
  const segment = (start) => parseInt(seed.slice(start, start + 8), 16) | 0;
  return {
    canvas: segment(0),
    webgl: segment(8),
    audio: segment(16),
    rect: segment(24),
    media: segment(32),
    network: segment(40),
  };
}

// ---------------------------------------------------------------------------
// UA Client Hints: ONE source for the Sec-CH-UA* headers (CDP
// Network.setUserAgentOverride userAgentMetadata) and the JS
// navigator.userAgentData object (lib/inject). Both callers must use this
// exact object shape so GREASE brand, brand order, and platformVersion can
// never disagree between header and JS again.
// ---------------------------------------------------------------------------

// Chromium's GREASE brand derivation (user_agent_utils.cc): the two
// punctuation chars rotate with the major version, e.g. Chrome 124 ->
// "Not-A.Brand", Chrome 130 -> "Not?A_Brand". Version is always "99".
const GREASE_CHARS = [' ', '(', ':', '-', '.', '/', ')', ';', '=', '?', '_'];

function greasedBrand(major) {
  const seed = Number.parseInt(major, 10) || 0;
  return 'Not' + GREASE_CHARS[seed % GREASE_CHARS.length] + 'A' +
    GREASE_CHARS[(seed + 1) % GREASE_CHARS.length] + 'Brand';
}

// Brand order also rotates with the major version in Chromium. The table is
// indexed by major % 6; index 4 (e.g. Chrome 130) is the observed
// GREASE, Chromium, Google Chrome order.
const BRAND_ORDERS = [
  ['chromium', 'grease', 'chrome'],
  ['chrome', 'chromium', 'grease'],
  ['grease', 'chrome', 'chromium'],
  ['chromium', 'chrome', 'grease'],
  ['grease', 'chromium', 'chrome'],
  ['chrome', 'grease', 'chromium'],
];

/** UA-CH platformVersion derived from the claimed OS, never from storage. */
function platformVersionForOs(os) {
  if (os === 'Windows 11') return '15.0.0';
  if (os === 'Windows 10') return '10.0.0';
  const android = /^Android (\d+)$/.exec(String(os || ''));
  if (android) return android[1] + '.0.0';
  return '15.0.0';
}

/**
 * Full UA-CH metadata for one identity. `platform` is the UA-CH platform
 * ("Windows" / "Android"), `os` the cohort OS used to derive
 * platformVersion ("Windows 11" / "Android 14").
 */
function userAgentClientHints({
  chromeVersion, os, platform, architecture, bitness, model, mobile,
} = {}) {
  const version = requireChromeVersion(chromeVersion);
  const major = version.split('.')[0];
  const grease = greasedBrand(major);
  const byKey = {
    grease: { brand: grease, version: '99', fullVersion: '99.0.0.0' },
    chromium: { brand: 'Chromium', version: major, fullVersion: version },
    chrome: { brand: 'Google Chrome', version: major, fullVersion: version },
  };
  const ordered = BRAND_ORDERS[(Number.parseInt(major, 10) || 0) % BRAND_ORDERS.length]
    .map((key) => byKey[key]);
  return {
    brands: ordered.map((entry) => ({ brand: entry.brand, version: entry.version })),
    fullVersionList: ordered.map((entry) => ({ brand: entry.brand, version: entry.fullVersion })),
    fullVersion: version,
    platform: platform || 'Windows',
    platformVersion: platformVersionForOs(os),
    architecture: architecture || 'x86',
    bitness: bitness || '64',
    model: model || '',
    mobile: mobile === true,
    wow64: false,
    formFactors: [mobile === true ? 'Mobile' : 'Desktop'],
  };
}

function formatBrandListHeader(list) {
  return (Array.isArray(list) ? list : [])
    .map((entry) => `"${String(entry.brand).replace(/"/g, '\\"')}";v="${String(entry.version).replace(/"/g, '\\"')}"`)
    .join(', ');
}

/**
 * Formats Sec-CH-UA* HTTP headers from a userAgentClientHints() object so
 * webRequest.onBeforeSendHeaders can keep every request (main frame, iframes,
 * workers, service workers, redirects) 100% coherent with JS userAgentData.
 */
function secChUaHeaders(uaCh) {
  if (!uaCh || typeof uaCh !== 'object') return {};
  return {
    'Sec-CH-UA': formatBrandListHeader(uaCh.brands),
    'Sec-CH-UA-Mobile': uaCh.mobile ? '?1' : '?0',
    'Sec-CH-UA-Platform': `"${String(uaCh.platform || 'Windows')}"`,
    'Sec-CH-UA-Full-Version-List': formatBrandListHeader(uaCh.fullVersionList),
    'Sec-CH-UA-Full-Version': `"${String(uaCh.fullVersion || '')}"`,
    'Sec-CH-UA-Platform-Version': `"${String(uaCh.platformVersion || '15.0.0')}"`,
    'Sec-CH-UA-Arch': `"${String(uaCh.architecture || 'x86')}"`,
    'Sec-CH-UA-Bitness': `"${String(uaCh.bitness || '64')}"`,
    'Sec-CH-UA-Model': `"${String(uaCh.model || '')}"`,
    'Sec-CH-UA-WoW64': uaCh.wow64 ? '?1' : '?0',
  };
}

/** Chrome version embedded in a UA string, or ''. */
function chromeVersionFromUserAgent(userAgent) {
  const match = /Chrome\/(\d+(?:\.\d+){1,3})/.exec(String(userAgent || ''));
  return match ? match[1] : '';
}

/**
 * Rebuilds a stored Windows fingerprint canonically from its preset (or the
 * preset its cohort matches) at the *running* Chromium version. A stored
 * fingerprint from an older app build therefore never advertises a stale
 * Chrome version, and preset corrections (e.g. the 1440p@150% CSS size)
 * heal at open instead of failing cohort validation forever. Throws when
 * the stored object matches no preset at all — the caller must fail closed
 * rather than browse with a half-invented identity.
 */
function refreshWindowsFingerprint(fp, chromeVersion) {
  if (!fp || typeof fp !== 'object' || Array.isArray(fp)) {
    throw new TypeError('windows fingerprint is missing');
  }
  const version = requireChromeVersion(
    chromeVersion || chromeVersionFromUserAgent(fp.userAgent));
  let presetId = typeof fp.presetId === 'string' ? fp.presetId : '';
  if (!WINDOWS_PRESETS.some((p) => p.id === presetId)) {
    const cohort = WINDOWS_PRESETS.find((p) =>
      p.os === fp.os && p.vendor === fp.vendor && p.renderer === fp.renderer &&
      p.width === fp.width && p.height === fp.height &&
      p.pixelRatio === fp.pixelRatio &&
      p.hardwareConcurrency === fp.hardwareConcurrency &&
      p.deviceMemory === fp.deviceMemory &&
      p.maxTouchPoints === fp.maxTouchPoints);
    if (!cohort) {
      throw new TypeError('windows fingerprint matches no known preset cohort');
    }
    presetId = cohort.id;
  }
  const refreshed = generateWindowsFingerprint({
    seed: fp.seed,
    presetId,
    chromeVersion: version,
    networkType: NETWORK_TYPES.includes(String(fp.networkType).toLowerCase())
      ? String(fp.networkType).toLowerCase() : 'cellular',
    webrtcMode: WEBRTC_MODES.includes(String(fp.webrtcMode).toLowerCase())
      ? String(fp.webrtcMode).toLowerCase() : 'proxy',
    highProtectionNoIsolation: fp.highProtectionNoIsolation === true,
  });
  const issues = validateWindowsFingerprint(refreshed, version);
  if (issues.length) {
    throw new TypeError('refreshed windows fingerprint is incoherent: ' + issues.join(','));
  }
  return refreshed;
}

// ---------------------------------------------------------------------------
// Mobile (Chrome on Android) identity for desktopMode=false. Derived from
// the same Android preset the profile carries for the Android app, so UA,
// navigator.platform, screen, cores, WebGL and UA-CH all describe one phone
// — never a Windows identity squeezed into a mobile viewport.
// ---------------------------------------------------------------------------

function androidPresetForFingerprint(androidFp, seed) {
  const fp = androidFp && typeof androidFp === 'object' ? androidFp : {};
  if (typeof fp.devicePresetId === 'string' && fp.devicePresetId !== 'auto') {
    const byId = ANDROID_PRESETS.find((p) => p.id === fp.devicePresetId);
    if (byId) return byId;
  }
  const byCohort = ANDROID_PRESETS.find((p) =>
    p.vendor === fp.vendor && p.renderer === fp.renderer &&
    p.width === fp.width && p.height === fp.height &&
    p.pixelRatio === fp.pixelRatio &&
    p.hardwareConcurrency === fp.hardwareConcurrency);
  if (byCohort) return byCohort;
  const resolvedSeed = resolveSeed({ seed: seed || fp.seed });
  return ANDROID_PRESETS[parseInt(resolvedSeed.slice(0, 8), 16) % ANDROID_PRESETS.length];
}

// WebGPU adapter vendor/architecture strings Chrome reports per GPU family.
// device/description stay empty, as Chrome ships them without extra
// permission. Architecture is best-effort per family; '' when unknown.
function webGpuInfoForRenderer(renderer, vendor) {
  const text = String(renderer || '');
  const vendorText = String(vendor || '');
  let gpuVendor = '';
  if (/NVIDIA/i.test(text) || /NVIDIA/i.test(vendorText)) gpuVendor = 'nvidia';
  else if (/AMD|Radeon/i.test(text) || /AMD/i.test(vendorText)) gpuVendor = 'amd';
  else if (/Intel/i.test(text) || /Intel/i.test(vendorText)) gpuVendor = 'intel';
  else if (/Adreno|Qualcomm/i.test(text) || /Qualcomm/i.test(vendorText)) gpuVendor = 'qualcomm';
  else if (/Mali|ARM/i.test(text) || /ARM/i.test(vendorText)) gpuVendor = 'arm';
  else if (/Xclipse|Samsung/i.test(text) || /Samsung/i.test(vendorText)) gpuVendor = 'samsung';
  let architecture = '';
  if (/RTX 40\d0/.test(text)) architecture = 'ada';
  else if (/RTX 30\d0/.test(text)) architecture = 'ampere';
  else if (/GTX 16\d0|RTX 20\d0/.test(text)) architecture = 'turing';
  else if (/RX 6\d00/.test(text)) architecture = 'rdna-2';
  else if (/Radeon 780M|Radeon 760M/.test(text)) architecture = 'rdna-3';
  else if (/Vega/.test(text)) architecture = 'gcn-5';
  else if (/UHD Graphics 7|Iris.*Xe/.test(text)) architecture = 'gen-12lp';
  else if (/UHD Graphics 6/.test(text)) architecture = 'gen-9';
  return { vendor: gpuVendor, architecture, device: '', description: '' };
}

/**
 * Consistent Chrome-on-Android identity for a profile. `androidFp` is the
 * stored Android fingerprint (may be null when only the seed is known);
 * `chromeVersion` must be the running Chromium version.
 */
function mobileIdentityFromAndroid(androidFp, { seed, chromeVersion } = {}) {
  const version = requireChromeVersion(chromeVersion);
  const preset = androidPresetForFingerprint(androidFp, seed);
  const os = 'Android ' + preset.android;
  const userAgent = 'Mozilla/5.0 (Linux; Android ' + preset.android + '; ' + preset.model +
    ') AppleWebKit/537.36 (KHTML, like Gecko) Chrome/' + reducedChromeVersion(version) + ' Mobile Safari/537.36';
  return {
    kind: 'mobile',
    presetId: preset.id,
    label: preset.label,
    os,
    androidVersion: preset.android,
    model: preset.model,
    platform: 'Linux armv8l',
    userAgent,
    chromeVersion: version,
    // Chrome on Android exposes ANGLE/OpenGL ES forms, not the raw
    // GeckoView vendor/renderer strings the Android app stores.
    vendor: 'Google Inc. (' + preset.vendor + ')',
    renderer: 'ANGLE (' + preset.vendor + ', ' + preset.renderer + ', OpenGL ES 3.2)',
    width: preset.width,
    height: preset.height,
    pixelRatio: preset.pixelRatio,
    hardwareConcurrency: preset.hardwareConcurrency,
    // Every preset is a flagship with >=8GB RAM; Chrome caps at 8.
    deviceMemory: 8,
    maxTouchPoints: 5,
    webgpu: webGpuInfoForRenderer(preset.renderer, preset.vendor),
    uaCh: userAgentClientHints({
      chromeVersion: version, os, platform: 'Android',
      architecture: 'arm', bitness: '64', model: preset.model, mobile: true,
    }),
  };
}

/** Desktop identity object (same shape as the mobile one) from a Windows fp. */
function desktopIdentityFromWindows(windowsFp, chromeVersion) {
  const fp = refreshWindowsFingerprint(windowsFp, chromeVersion);
  const fullVersion = chromeVersion && CHROME_VERSION_PATTERN.test(chromeVersion)
    ? chromeVersion
    : chromeVersionFromUserAgent(fp.userAgent);
  return {
    kind: 'desktop',
    presetId: fp.presetId,
    label: fp.label,
    os: fp.os,
    model: '',
    platform: 'Win32',
    userAgent: fp.userAgent,
    chromeVersion: fullVersion,
    vendor: fp.vendor,
    renderer: fp.renderer,
    width: fp.width,
    height: fp.height,
    pixelRatio: fp.pixelRatio,
    hardwareConcurrency: fp.hardwareConcurrency,
    deviceMemory: fp.deviceMemory,
    maxTouchPoints: fp.maxTouchPoints,
    webgpu: webGpuInfoForRenderer(fp.renderer, fp.vendor),
    uaCh: userAgentClientHints({
      chromeVersion: fullVersion, os: fp.os, platform: 'Windows',
      architecture: 'x86', bitness: '64', model: '', mobile: false,
    }),
    windowsFingerprint: fp,
  };
}

/**
 * Plausible window geometry for an identity. A maximized desktop Chrome
 * window has innerWidth == availWidth and innerHeight == availHeight minus
 * the browser UI (tab strip + toolbar); innerHeight can never equal
 * screen.height while availHeight is smaller. Mobile Chrome's viewport is
 * the screen minus the browser toolbar; availHeight stays the full height
 * (Android has no taskbar). All values are CSS pixels.
 */
function screenGeometry(identity) {
  const width = Number(identity && identity.width);
  const height = Number(identity && identity.height);
  const pixelRatio = Number(identity && identity.pixelRatio) || 1;
  if (!(width > 0) || !(height > 0)) throw new TypeError('identity screen size is invalid');
  if (identity.kind === 'mobile') {
    const toolbar = 56; // Chrome Android toolbar, CSS px
    return {
      availWidth: width,
      availHeight: height,
      availLeft: 0,
      availTop: 0,
      viewportWidth: width,
      viewportHeight: Math.max(320, height - toolbar),
      outerWidth: width,
      outerHeight: height,
      screenX: 0,
      screenY: 0,
      chromeUiHeight: toolbar,
    };
  }
  // Windows taskbar: 48 physical px on Windows 11, 40 on Windows 10.
  const taskbarPhysical = identity.os === 'Windows 10' ? 40 : 48;
  const availHeight = height - Math.round(taskbarPhysical / pixelRatio);
  // Tab strip + toolbar + bookmarks bar area, ~88 physical px.
  const chromeUiHeight = Math.round(88 / pixelRatio);
  return {
    availWidth: width,
    availHeight,
    availLeft: 0,
    availTop: 0,
    viewportWidth: width,
    viewportHeight: Math.max(320, availHeight - chromeUiHeight),
    outerWidth: width,
    outerHeight: availHeight,
    screenX: 0,
    screenY: 0,
    chromeUiHeight,
  };
}

/** Physical panel size implied by a preset (CSS size x pixelRatio). */
function presetPhysicalSize(preset) {
  return {
    width: Math.round(preset.width * preset.pixelRatio),
    height: Math.round(preset.height * preset.pixelRatio),
  };
}

module.exports = {
  ANDROID_PRESETS,
  WINDOWS_PRESETS,
  seedFromProfileId,
  generateAndroidFingerprint,
  generateWindowsFingerprint,
  validateWindowsFingerprint,
  buildFingerprintPayload,
  parseFingerprint,
  noiseSeeds,
  greasedBrand,
  platformVersionForOs,
  userAgentClientHints,
  secChUaHeaders,
  reducedChromeVersion,
  chromeVersionFromUserAgent,
  refreshWindowsFingerprint,
  mobileIdentityFromAndroid,
  desktopIdentityFromWindows,
  screenGeometry,
  presetPhysicalSize,
  webGpuInfoForRenderer,
};
