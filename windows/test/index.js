'use strict';
/**
 * Entry point so `node --test windows/test/` works on Node versions whose
 * test runner treats a directory argument as a module to load instead of
 * scanning it. Running the *.test.js files directly also works.
 */
require('./crypto.test.js');
require('./fingerprint.test.js');
require('./library.test.js');
require('./profile.test.js');
require('./proxy.test.js');
require('./socksForwarder.test.js');
require('./inject.test.js');
require('./state.test.js');
require('./linuxPlatform.test.js');
require('./openTimeout.test.js');
require('./browserFixes.test.js');
require('./protectionFixes.test.js');
require('./professionalDesktop.test.js');
