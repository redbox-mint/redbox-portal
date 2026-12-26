// Each real production portal owns the pinned provider's process singleton.
// No uncaughtException/unhandledRejection handlers; Companion 7.3.0 uses an unreferenced cleanup timer.
require('ts-node/register/transpile-only');
require('../companionPortalProcess').run();
