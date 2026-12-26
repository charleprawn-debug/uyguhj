'use strict';
// Copies the app icon into electron-builder's build resources at packaging
// time AND builds a valid Windows Vista+ PNG-in-ICO (build/icon.ico) so the
// NSIS installer, uninstaller, shortcuts, and privA.exe all carry a crisp icon.
const fs = require('node:fs');
const path = require('node:path');

const source = path.join(
  __dirname, '..', '..', 'android', 'browser', 'src', 'main', 'res', 'drawable-nodpi', 'priva_icon.png',
);
const targetDir = path.join(__dirname, '..', 'build');
const targetPng = path.join(targetDir, 'icon.png');
const targetIco = path.join(targetDir, 'icon.ico');

function pngToIcoBuffer(pngBuffer) {
  // Standard ICO header (6 bytes) + 1 ICONDIRENTRY (16 bytes) + raw PNG payload.
  // Width/height byte 0 means 256px (supported by Windows Vista/7/8/10/11 & NSIS).
  const header = Buffer.alloc(6 + 16);
  header.writeUInt16LE(0, 0); // reserved
  header.writeUInt16LE(1, 2); // type = ICO
  header.writeUInt16LE(1, 4); // count = 1 image
  header.writeUInt8(0, 6); // width = 256
  header.writeUInt8(0, 7); // height = 256
  header.writeUInt8(0, 8); // color palette
  header.writeUInt8(0, 9); // reserved
  header.writeUInt16LE(1, 10); // color planes
  header.writeUInt16LE(32, 12); // bits per pixel
  header.writeUInt32LE(pngBuffer.length, 14); // image size
  header.writeUInt32LE(22, 18); // image offset (6 + 16)
  return Buffer.concat([header, pngBuffer]);
}

if (!fs.existsSync(source)) {
  console.error(`Icon source not found: ${source}`);
  process.exit(1);
}
fs.mkdirSync(targetDir, { recursive: true });
const pngBytes = fs.readFileSync(source);
fs.writeFileSync(targetPng, pngBytes);
fs.writeFileSync(targetIco, pngToIcoBuffer(pngBytes));
console.log(`Prepared app icons: ${targetPng}, ${targetIco}`);
