'use strict';

// Synthetic seed only for the disposable Playwright portal. Never a deployment setting.
const checkboxPdf = 'pw-checkbox-pdf-disposable-only-v1';

function checked(origin, port) {
  if (typeof origin !== 'string' || !/^http:\/\/localhost:[1-9]\d{0,4}$/.test(origin) ||
      Number(origin.split(':')[2]) > 65535 || (port && origin !== 'http://localhost:' + port)) {
    throw new Error('Expected the configured loopback Playwright portal');
  }
  return checkboxPdf;
}

exports.portalSeed = function portalSeed(env) {
  if (!env.PLAYWRIGHT_GENERATION_KEY || env.RBPORTAL_GENERATION_BRUNO_KEY ||
      (env.RBPORTAL_EXPRESS_TEST_PROFILE || 'general') !== 'general') {
    throw new Error('Expected the Playwright integration profile');
  }
  return checked(env.REDBOX_PUBLIC_URL, env.REDBOX_PORT || env.PORT || '1500');
};

exports.runnerSeed = function runnerSeed(baseURL, env) {
  if (env.CI !== 'true' || !env.PLAYWRIGHT_BROWSER_STUB_URL || baseURL !== env.PLAYWRIGHT_BASE_URL) {
    throw new Error('Expected the Playwright integration runner');
  }
  return checked(baseURL, env.RBPORTAL_PLAYWRIGHT_PORT);
};
