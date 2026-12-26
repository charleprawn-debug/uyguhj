'use strict';
/**
 * Builds a hardened, obfuscated copy of src/ into dist-app/ for packaging
 * into app.asar. Raw source files, comments, and source maps are never
 * shipped in the packaged installer.
 */
const fs = require('node:fs');
const path = require('node:path');
const JavaScriptObfuscator = require('javascript-obfuscator');

const ROOT = path.join(__dirname, '..');
const SRC_DIR = path.join(ROOT, 'src');
const OUT_DIR = path.join(ROOT, 'dist-app');

const STANDARD_OBFUSCATOR_OPTIONS = {
  compact: true,
  controlFlowFlattening: true,
  controlFlowFlatteningThreshold: 0.4,
  deadCodeInjection: false,
  debugProtection: false,
  disableConsoleOutput: false,
  identifierNamesGenerator: 'hexadecimal',
  log: false,
  numbersToExpressions: false,
  renameGlobals: false,
  selfDefending: false,
  simplify: true,
  splitStrings: true,
  splitStringsChunkLength: 12,
  stringArray: true,
  stringArrayCallsTransform: true,
  stringArrayEncoding: ['base64'],
  stringArrayIndexShift: true,
  stringArrayRotate: true,
  stringArrayShuffle: true,
  stringArrayWrappersCount: 1,
  stringArrayWrappersChainedCalls: true,
  stringArrayWrappersType: 'variable',
  stringArrayThreshold: 0.75,
  target: 'node',
  unicodeEscapeSequence: false,
};

// lib/inject.js serializes kunHelpers/kunBase/kunIsolation/kunPatchIframes via
// Function.prototype.toString() into the page main world, so inner functions
// must stay completely self-contained (no outer string-array references).
const INJECT_SAFE_OBFUSCATOR_OPTIONS = {
  compact: true,
  controlFlowFlattening: false,
  deadCodeInjection: false,
  identifierNamesGenerator: 'hexadecimal',
  log: false,
  renameGlobals: false,
  selfDefending: false,
  simplify: true,
  splitStrings: false,
  stringArray: false,
  target: 'node',
  unicodeEscapeSequence: false,
};

function minifyCss(css) {
  return css
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\s+/g, ' ')
    .replace(/\s*([{}:;,>+~])\s*/g, '$1')
    .replace(/;}/g, '}')
    .trim();
}

function minifyHtml(html) {
  return html
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/>\s+</g, '><')
    .trim();
}

function processDir(srcDir, outDir) {
  fs.mkdirSync(outDir, { recursive: true });
  for (const entry of fs.readdirSync(srcDir, { withFileTypes: true })) {
    const srcPath = path.join(srcDir, entry.name);
    const outPath = path.join(outDir, entry.name);
    if (entry.isDirectory()) {
      processDir(srcPath, outDir ? path.join(outDir, entry.name) : outPath);
      continue;
    }
    const rel = path.relative(SRC_DIR, srcPath).replace(/\\/g, '/');
    const ext = path.extname(entry.name).toLowerCase();
    const raw = fs.readFileSync(srcPath, 'utf8');
    if (ext === '.js') {
      const isInject = rel === 'lib/inject.js';
      const isRenderer = rel.startsWith('renderer/');
      const opts = isInject
        ? INJECT_SAFE_OBFUSCATOR_OPTIONS
        : Object.assign({}, STANDARD_OBFUSCATOR_OPTIONS, {
            target: isRenderer ? 'browser' : 'node',
          });
      const result = JavaScriptObfuscator.obfuscate(raw, opts);
      fs.writeFileSync(outPath, result.getObfuscatedCode(), 'utf8');
    } else if (ext === '.css') {
      fs.writeFileSync(outPath, minifyCss(raw), 'utf8');
    } else if (ext === '.html') {
      fs.writeFileSync(outPath, minifyHtml(raw), 'utf8');
    } else {
      fs.copyFileSync(srcPath, outPath);
    }
  }
}

function verifyHardenedBuild() {
  const fp = require(path.join(OUT_DIR, 'lib', 'fingerprint'));
  const inj = require(path.join(OUT_DIR, 'lib', 'inject'));
  const seed = fp.seedFromProfileId('hardening-verify');
  const winFp = fp.generateWindowsFingerprint({ seed, chromeVersion: '131.0.6778.86' });
  const script = inj.buildInjectionScript({
    seed,
    windows: winFp,
    chromeVersion: '131.0.6778.86',
    languages: ['en-US'],
    timeZone: 'UTC',
    locationMode: 'off',
    networkType: 'wifi',
    webrtcMode: 'proxy',
    highProtectionNoIsolation: false,
  });
  // Verify the serialized injection script parses as valid JS.
  new Function(script);
}

fs.rmSync(OUT_DIR, { recursive: true, force: true });
processDir(SRC_DIR, OUT_DIR);
verifyHardenedBuild();
console.log(`Built hardened app into ${OUT_DIR}`);
