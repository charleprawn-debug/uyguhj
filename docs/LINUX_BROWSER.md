# privA for Linux — packaging, sandbox, keyring and limits

The Linux build is the **same Electron client** as the Windows one
(`windows/`, displayed as **privA**), packaged for Linux x64 as an AppImage
and a `.deb`. There is no separate Linux codebase: account, profile records,
fingerprint seed, E2E sync, proxy handling (including the authenticated
SOCKS5 loopback forwarder) and the Arabic RTL UI are identical, and the
protection model and explicit limits in
[`WINDOWS_BROWSER.md`](WINDOWS_BROWSER.md) apply unchanged unless this
document says otherwise. In particular the client generates and applies the
same **Windows** fingerprint part as on Windows — there is no Linux
fingerprint identity — and cookie/state sync uses the same
`platform=windows` / `windows-state-v2-e2e` format, so the same prerequisite
applies: database migration 12 + the matching backend deploy must be live
before state sync works.

Local data lives under `~/.config/privA` (Electron `userData`); downloads
land in `~/Downloads/privA/<profile name>/`.

## Installing

Builds are **unsigned** (no package-repository signature, no AppImage
signature). Verify the download against the `SHA256SUMS.txt` shipped with
the CI artifact before installing.

### deb (Zorin OS / Ubuntu / Debian)

```bash
sudo apt install ./privA-<version>-linux-x64.deb
```

This installs the package `priva` into `/opt/privA`, a `privA` command in
`/usr/bin`, a desktop entry (`Name=privA`, `Categories=Network;WebBrowser;`,
`StartupWMClass=privA`) in `/usr/share/applications/privA.desktop`, and
hicolor icons. Remove it with `sudo apt remove priva` (user data in
`~/.config/privA` is kept).

### AppImage (any x86_64 distro)

```bash
chmod +x privA-<version>-linux-x64.AppImage
./privA-<version>-linux-x64.AppImage
```

Running an AppImage needs FUSE 2 (`libfuse2` on Ubuntu 22.04 / Zorin 17,
`libfuse2t64` on Ubuntu 24.04-based releases) unless it is already present.
Without FUSE, `./privA-<version>-linux-x64.AppImage --appimage-extract-and-run`
works as a fallback. The AppImage does not install a desktop entry by
itself; use a tool such as AppImageLauncher if you want menu integration.

## Secrets and the system keyring

Tokens, the E2E sync key and proxy credentials are stored in
`~/.config/privA/secrets.bin`, encrypted with Electron `safeStorage`. On
Linux that means the **system secret store**, not DPAPI: GNOME Keyring via
`gnome-libsecret` (GNOME, Zorin, Cinnamon, XFCE, …) or KWallet on KDE. The
deb declares `Recommends: gnome-keyring | kwallet`, and the keyring must be
installed **and unlocked** (normally it unlocks with your login password).

If no secret store is available, Electron would fall back to `basic_text`,
which encrypts with a hardcoded password — effectively unprotected. privA
detects that backend via `getSelectedStorageBackend()` and refuses to write
secrets to disk at all in that case: they stay in memory only, the portal
shows an Arabic keyring warning, and you sign in again on every launch.
Install/unlock a keyring (on Zorin: GNOME Keyring, normally unlocked with
your login password) and restart privA to persist secrets. Note Chromium's
own cookie encryption still depends on the same keyring.

## Chromium sandbox

The sandbox is **enabled by default** in both packages; nothing in the
packaging passes `--no-sandbox`.

- **deb:** electron-builder's after-install script tests user namespaces
  (`unshare --user true`). If they work, `chrome-sandbox` is left `0755` and
  Chromium uses the namespace sandbox; if they do not, it is set `4755`
  (setuid root) so the SUID sandbox works instead.
- **AppImage:** a setuid helper cannot work from inside the AppImage
  squashfs mount, so it relies on unprivileged user namespaces. On systems
  that restrict them (for example Ubuntu 23.10+/24.04 AppArmor
  `kernel.apparmor_restrict_unprivileged_userns`, or hardened kernels) the
  AppImage may fail to start with a sandbox/namespace error. The manual
  fallback is:

  ```bash
  ./privA-<version>-linux-x64.AppImage --no-sandbox
  ```

  That **disables renderer sandboxing** and weakens profile isolation
  against a compromised web page, so it is a last resort, not the default;
  prefer the deb on such systems. (electron-builder normally bakes
  `--no-sandbox` into the AppImage desktop `Exec` line; `appImage.executableArgs`
  in `windows/package.json` explicitly overrides that default.)

## Building

```bash
cd windows
npm ci                # exact locked dependencies (Node 20 or 22; CI uses 22)
npm test
npm run dist:linux    # AppImage + deb (x64) in windows/dist
```

`predist:linux` runs `scripts/prepare-icon.js`, which copies the committed
512×512 `priva_icon.png` to `build/icon.png` for electron-builder. Building
the deb additionally needs `fakeroot` and `dpkg`
(`sudo apt-get install -y fakeroot dpkg`). Artifact names are
`privA-<version>-linux-x64.AppImage` and `privA-<version>-linux-x64.deb`
(`x64` is spelled out because electron-builder's `${arch}` macro expands to
`x86_64` for AppImage and `amd64` for deb). `npm run dist` / `dist:win`
still build the Windows NSIS installer + portable `.exe` exactly as before.

CI (`.github/workflows/linux.yml`) runs on `workflow_dispatch` and on pushes
to `feat/professional-browser-hardening` touching `windows/**` or the
workflow itself: `ubuntu-latest`, Node 22 with npm cache, `npm ci`,
`npm test`, `fakeroot`/`dpkg` install, `npm run dist:linux`, then uploads
the AppImage, the deb and `SHA256SUMS.txt` as the `priva-linux-x64`
artifact (30-day retention). It publishes no GitHub Release.

## Limits

- x64 only; no arm64 build.
- Unsigned, no auto-update (`publish: null`): update by installing a newer
  deb/AppImage manually. Installing a newer deb over an older one keeps
  `~/.config/privA`.
- The deb `Maintainer` field is currently a placeholder
  (`uyguhj maintainers <maintainers@uyguhj.invalid>`); replace it in
  `windows/package.json` (`build.linux.maintainer`) before any public
  distribution.
- Everything in `WINDOWS_BROWSER.md` under fingerprint/network limits
  (Workers, Client Hints, no localStorage/IndexedDB state export, …)
  applies to Linux as well.
