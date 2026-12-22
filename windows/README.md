# privA for Windows

Electron (Chromium) Windows client — displayed as **privA** — for the
uyguhj profile browser. It is the Windows client for the same account and
the same end-to-end encrypted sync as the Android KUN Browser
(`android/browser`); only the Windows client's name is privA:
isolated per-profile sessions, per-profile HTTP/SOCKS5 proxy (authenticated
SOCKS5 via a per-session loopback forwarder doing RFC 1929 auth, since
Chromium cannot) with fail-closed pre-launch geo checks, locked Windows + Android fingerprints from one seed,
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

- Installer: `privA-<version>-win-x64-Setup.exe` (installs `privA.exe`,
  Start-menu/desktop shortcut named `privA`)
  (per-user install, directory selectable, not one-click).
- Portable: `privA-<version>-win-x64-Portable.exe`.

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
(That artifact name still carries the pre-rename name; renaming it to
`privA-windows-x64` requires editing the workflow on the remote.)

## Name and upgrade compatibility

The displayed name is **privA**, but two identifiers intentionally keep
their pre-rename values so upgrading an existing installation loses
nothing:

- `appId` (`com.proxyplatform.uyguhj.windows`, also the Windows
  AppUserModelId) is unchanged, so the NSIS installer upgrades the
  existing install in place — same uninstall identity, shortcuts and
  taskbar pin — instead of installing a second copy side by side.
- Local data: pre-rename builds stored profiles/sessions under
  `%APPDATA%\KUN Browser` (Electron derives `userData` from the app
  name). At startup, if `%APPDATA%\KUN Browser\data.json` exists,
  `userData` is pinned to that legacy folder, preserving `data.json`,
  `secrets.bin`, the Chromium profile partitions and the
  `Local State`/os_crypt key that decrypts the secrets. Fresh installs
  use `%APPDATA%\privA`. Downloads now land in
  `Downloads\privA\<profile name>\`; files downloaded before the rename
  stay in `Downloads\KUN Browser\` and remain openable from the
  downloads list.

Internal sync-protocol strings (`kun-browser-sync-v2`,
`kun/privacy/v1`) are **not** renamed: they are the shared E2E sync /
fingerprint-seed protocol with the Android client, and changing them
would break decryption and profile identity across platforms.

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
