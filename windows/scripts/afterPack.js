'use strict';
/**
 * electron-builder afterPack hook: flips Electron Fuses on the packaged
 * binary to prevent RunAsNode extraction, NODE_OPTIONS injection, CLI inspect
 * debugging, and app.asar tampering.
 */
const path = require('node:path');
const { flipFuses, FuseVersion, FuseV1Options } = require('@electron/fuses');

module.exports = async function afterPack(context) {
  const ext = context.electronPlatformName === 'win32' ? '.exe' : '';
  const exeName = context.packager.appInfo.productFilename + ext;
  const electronBinaryPath = path.join(context.appOutDir, exeName);
  await flipFuses(electronBinaryPath, {
    version: FuseVersion.V1,
    [FuseV1Options.RunAsNode]: false,
    [FuseV1Options.EnableCookieEncryption]: true,
    [FuseV1Options.EnableNodeOptionsEnvironmentVariable]: false,
    [FuseV1Options.EnableNodeCliInspectArguments]: false,
    [FuseV1Options.EnableEmbeddedAsarIntegrityValidation]: true,
    [FuseV1Options.OnlyLoadAppFromAsar]: true,
  });
  console.log(`Flipped Electron fuses on: ${electronBinaryPath}`);
};
