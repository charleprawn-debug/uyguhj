# KUN Browser for Windows

Electron (Chromium) Windows client for the uyguhj / KUN profile browser:
isolated per-profile sessions, per-profile HTTP/SOCKS5 proxy with fail-closed
pre-launch geo checks, locked Windows + Android fingerprints from one seed,
Arabic RTL portal and browser chrome, and end-to-end encrypted cloud sync
against `https://uyguhj.onrender.com/api/v1`.

See [`../docs/WINDOWS_BROWSER.md`](../docs/WINDOWS_BROWSER.md) for the
protection model, sync formats and explicit limitations.

## Prerequisites

- Node.js 20 or 22 (CI uses 22).
- Windows 10/11 x64 for packaging and for running the built app.
  Development (`npm start`) also works on other desktop OSes, but proxy,
  `safeStorage` (DPAPI) and packaging behaviour must be validated on Windows.
- The project icon is committed at `build/icon.png` (512×512, copied from
  `android/browser/src/main/res/drawable-nodpi/priva_icon.png`);
  electron-builder requires it for packaging.

## Local development

```powershell
cd windows
npm ci             # install exact locked dependencies
npm test           # node --test test/
npm start          # run the app
```

`package-lock.json` is committed and CI installs with `npm ci`; do not
commit `node_modules/` or `dist/` (see `.gitignore`).

## Packaging

```powershell
npm run pack           # unpacked app in dist/win-unpacked
npm run dist           # NSIS installer + portable .exe (x64) in dist/
npm run dist:portable  # portable .exe only
```

- Installer: `KUN-Browser-<version>-win-x64-Setup.exe`
  (per-user install, directory selectable, not one-click).
- Portable: `KUN-Browser-<version>-win-x64-Portable.exe`.

### No code signing (yet)

Builds are **unsigned**. Windows SmartScreen will warn on first run
("Windows protected your PC" → *More info* → *Run anyway*), and some
antivirus products may flag the portable executable. Signing requires a
code-signing certificate (OV/EV or Azure Trusted Signing) supplied through
electron-builder's `CSC_LINK` / `CSC_KEY_PASSWORD` environment variables in
CI; never commit a certificate or its password.

## CI

`.github/workflows/windows.yml` runs on `workflow_dispatch` and on pushes to
`feat/professional-browser-hardening` touching `windows/**` or the workflow
itself: `windows-latest`, Node 22 with npm cache, `npm ci`, `npm test`,
`npm run dist`, then uploads the `.exe` files plus `SHA256SUMS.txt` as the
`kun-browser-windows-x64` artifact. It publishes no GitHub Release.

## Backend prerequisite for Windows state sync

Profile records and libraries sync against the existing API. **Windows
cookie/state sync additionally requires database migration 12 and the
matching backend deploy** (`platform=windows`, format
`windows-state-v2-e2e`) to be applied on Render/Supabase first. Until then,
opening profiles still works, but Windows state upload/download will fail
with an Arabic error and state stays local. Do not ship the Windows client
as "state-synced" before that migration is live.

## Layout

```
windows/
  package.json            Electron + electron-builder config
  build/icon.png          app icon (copy step above)
  src/lib/                pure shared libraries (crypto, fingerprint,
                          library, profile, inject, state) + tests in test/
  src/main/               main process: api, store, sync, profiles,
                          proxyCheck, sessionPolicy, browserWindow, main
  src/renderer/           portal + browser chrome (Arabic RTL), preload bridge
  test/                   node --test suites for src/lib
```
