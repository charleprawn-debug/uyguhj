// The app icon already lives in the repo as the Android launcher asset.
// Copy it into electron-builder's build resources at packaging time so the
// binary is not duplicated in git.
const fs = require('fs');
const path = require('path');

const source = path.join(__dirname, '..', '..', 'android', 'browser', 'src', 'main', 'res', 'drawable-nodpi', 'priva_icon.png');
const targetDir = path.join(__dirname, '..', 'build');
const target = path.join(targetDir, 'icon.png');

if (!fs.existsSync(source)) {
  console.error(`Icon source not found: ${source}`);
  process.exit(1);
}
fs.mkdirSync(targetDir, { recursive: true });
fs.copyFileSync(source, target);
console.log(`Prepared Windows icon: ${target}`);
