'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const {
  ANDROID_PRESETS, WINDOWS_PRESETS, seedFromProfileId,
  generateAndroidFingerprint, generateWindowsFingerprint,
  validateWindowsFingerprint, buildFingerprintPayload, parseFingerprint,
  noiseSeeds,
} = require('../src/lib/fingerprint');

const CHROME = '130.0.6723.91';

test('seedFromProfileId matches Android derivation', () => {
  const expected = crypto.createHash('sha256').update('kun/privacy/v1/profile-42', 'utf8').digest('hex');
  assert.equal(seedFromProfileId('profile-42'), expected);
  assert.throws(() => seedFromProfileId(''));
  assert.throws(() => seedFromProfileId('x'.repeat(257)));
});

test('ANDROID_PRESETS keep Android order, values, and Gecko 157 UA', () => {
  assert.deepEqual(ANDROID_PRESETS.map((p) => p.id),
    ['pixel-7', 'pixel-8', 'galaxy-s23-ultra', 'galaxy-s22', 'oneplus-11', 'pixel-6']);
  const pixel7 = ANDROID_PRESETS[0];
  assert.equal(pixel7.vendor, 'ARM');
  assert.equal(pixel7.renderer, 'Mali-G710');
  assert.equal(pixel7.width, 412);
  assert.equal(pixel7.height, 915);
  assert.equal(pixel7.pixelRatio, 2.625);
  assert.equal(pixel7.hardwareConcurrency, 8);
  for (const preset of ANDROID_PRESETS) {
    assert.match(preset.userAgent,
      /^Mozilla\/5\.0 \(Android \d+; Mobile; rv:157\.0\) Gecko\/157\.0 Firefox\/157\.0$/);
  }
});

test('generateAndroidFingerprint is deterministic and cohort-coherent', () => {
  const a = generateAndroidFingerprint({ profileId: 'profile-42' });
  const b = generateAndroidFingerprint({ profileId: 'profile-42' });
  assert.deepEqual(a, b);
  assert.equal(a.version, 2);
  assert.equal(a.seed, seedFromProfileId('profile-42'));
  assert.equal(a.devicePresetId, 'auto');
  assert.equal(a.platform, 'Linux armv8l');
  assert.equal(a.networkType, 'cellular');
  assert.equal(a.webrtcMode, 'proxy');
  assert.equal(a.highProtectionNoIsolation, false);
  const preset = ANDROID_PRESETS.find((p) => p.label === a.deviceLabel);
  assert.ok(preset);
  assert.equal(a.vendor, preset.vendor);
  assert.equal(a.renderer, preset.renderer);
  assert.equal(a.width, preset.width);
  // Explicit preset + seed.
  const seed = 'a'.repeat(64);
  const explicit = generateAndroidFingerprint({ seed, presetId: 'galaxy-s22', networkType: 'wifi' });
  assert.equal(explicit.devicePresetId, 'galaxy-s22');
  assert.equal(explicit.vendor, 'Samsung');
  assert.equal(explicit.networkType, 'wifi');
  assert.throws(() => generateAndroidFingerprint({ seed, presetId: 'nope' }));
  assert.throws(() => generateAndroidFingerprint({ seed: 'xyz' }));
  assert.throws(() => generateAndroidFingerprint({}));
});

test('WINDOWS_PRESETS are realistic ANGLE cohorts', () => {
  assert.ok(WINDOWS_PRESETS.length >= 10);
  const vendors = new Set(WINDOWS_PRESETS.map((p) => p.vendor));
  assert.deepEqual([...vendors].sort(),
    ['Google Inc. (AMD)', 'Google Inc. (Intel)', 'Google Inc. (NVIDIA)']);
  for (const preset of WINDOWS_PRESETS) {
    assert.match(preset.renderer, /^ANGLE \((NVIDIA|AMD|Intel), .+ Direct3D11 vs_5_0 ps_5_0, D3D11\)$/);
    // Vendor/renderer pairing.
    const short = preset.vendor.match(/\((\w+)\)/)[1];
    assert.ok(preset.renderer.startsWith(`ANGLE (${short},`));
    assert.ok([4, 8].includes(preset.deviceMemory)); // Chrome caps at 8
    assert.ok([0, 10].includes(preset.maxTouchPoints));
    assert.ok(['Windows 10', 'Windows 11'].includes(preset.os));
  }
  assert.ok(WINDOWS_PRESETS.some((p) => p.renderer.includes('NVIDIA GeForce RTX 4060')));
  assert.ok(WINDOWS_PRESETS.some((p) => p.maxTouchPoints === 10));
  assert.ok(WINDOWS_PRESETS.some((p) => p.width === 3840 && p.height === 2160));
  assert.ok(WINDOWS_PRESETS.some((p) => p.width === 1366 && p.height === 768));
});

test('generateWindowsFingerprint is deterministic with a real Chrome UA', () => {
  const a = generateWindowsFingerprint({ profileId: 'profile-42', chromeVersion: CHROME });
  const b = generateWindowsFingerprint({ profileId: 'profile-42', chromeVersion: CHROME });
  assert.deepEqual(a, b);
  assert.equal(a.version, 1);
  assert.equal(a.platform, 'Win32');
  assert.equal(a.userAgent,
    `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${CHROME} Safari/537.36`);
  assert.deepEqual(validateWindowsFingerprint(a, CHROME), []);
  // Same seed as Android identity for the same profile.
  assert.equal(a.seed, generateAndroidFingerprint({ profileId: 'profile-42' }).seed);
  // chromeVersion is mandatory and strictly digits/dots.
  assert.throws(() => generateWindowsFingerprint({ profileId: 'p' }));
  assert.throws(() => generateWindowsFingerprint({ profileId: 'p', chromeVersion: '130' }));
  assert.throws(() => generateWindowsFingerprint({ profileId: 'p', chromeVersion: '130.0; evil' }));
  assert.throws(() => generateWindowsFingerprint({ profileId: 'p', chromeVersion: CHROME, presetId: 'nope' }));
});

test('every Windows preset generates a coherent fingerprint', () => {
  for (const preset of WINDOWS_PRESETS) {
    const fp = generateWindowsFingerprint({
      seed: 'b'.repeat(64), presetId: preset.id, chromeVersion: CHROME,
    });
    assert.equal(fp.presetId, preset.id);
    assert.deepEqual(validateWindowsFingerprint(fp, CHROME), [], preset.id);
  }
});

test('validateWindowsFingerprint rejects impossible combinations', () => {
  const good = generateWindowsFingerprint({
    seed: 'c'.repeat(64), presetId: 'win11-rtx4060-1440p', chromeVersion: CHROME,
  });
  assert.deepEqual(validateWindowsFingerprint(good), []);
  // GPU vendor/renderer mismatch.
  assert.ok(validateWindowsFingerprint({ ...good, vendor: 'Google Inc. (Intel)' }).includes('deviceCohort'));
  // Screen outside cohort.
  assert.ok(validateWindowsFingerprint({ ...good, width: 1366, height: 768 }).includes('deviceCohort'));
  // Cores outside cohort.
  assert.ok(validateWindowsFingerprint({ ...good, hardwareConcurrency: 4 }).includes('deviceCohort'));
  // deviceMemory Chrome never reports.
  assert.ok(validateWindowsFingerprint({ ...good, deviceMemory: 32 }).includes('deviceCohort'));
  // Touch points on a desktop preset.
  assert.ok(validateWindowsFingerprint({ ...good, maxTouchPoints: 10 }).includes('deviceCohort'));
  // OS swapped against preset.
  assert.ok(validateWindowsFingerprint({ ...good, os: 'Windows 10' }).includes('deviceCohort'));
  // Bad seed / platform / UA.
  assert.ok(validateWindowsFingerprint({ ...good, seed: 'zz' }).includes('seed'));
  assert.ok(validateWindowsFingerprint({ ...good, platform: 'Linux x86_64' }).includes('platform'));
  assert.ok(validateWindowsFingerprint({ ...good, userAgent: 'Mozilla/5.0 (Android 13)' }).includes('userAgent'));
  // UA Chrome version vs. the running build.
  assert.ok(validateWindowsFingerprint(good, '131.0.6778.86').includes('chromeVersion'));
  // Preset id pointing at another cohort.
  assert.ok(validateWindowsFingerprint({ ...good, presetId: 'win10-uhd620-laptop' }).includes('presetId'));
});

test('buildFingerprintPayload nests windows without losing Android fields', () => {
  const android = generateAndroidFingerprint({ profileId: 'profile-42' });
  const windows = generateWindowsFingerprint({ profileId: 'profile-42', chromeVersion: CHROME });
  const payload = buildFingerprintPayload({ android, windows });
  for (const [key, value] of Object.entries(android)) assert.deepEqual(payload[key], value);
  assert.deepEqual(payload.windows, windows);
  // Round-trip through JSON + parseFingerprint.
  const parsed = parseFingerprint(JSON.stringify(payload));
  assert.deepEqual(parsed.android, android);
  assert.deepEqual(parsed.windows, windows);
  // Android-only payload (old client) parses with windows null.
  const legacy = parseFingerprint(JSON.stringify(android));
  assert.deepEqual(legacy.android, android);
  assert.equal(legacy.windows, null);
  assert.equal('windows' in buildFingerprintPayload({ android, windows: null }), false);
});

test('noiseSeeds uses Android segment layout plus network', () => {
  const seed = '0123456789abcdef'.repeat(4);
  const seeds = noiseSeeds(seed);
  assert.equal(seeds.canvas, parseInt('01234567', 16) | 0);
  assert.equal(seeds.webgl, parseInt('89abcdef', 16) | 0);
  assert.equal(seeds.audio, parseInt('01234567', 16) | 0);
  assert.equal(seeds.network, parseInt('89abcdef', 16) | 0);
  // Signed 32-bit like Kotlin toInt().
  assert.equal(noiseSeeds('f'.repeat(64)).canvas, -1);
  assert.throws(() => noiseSeeds('abc'));
});
