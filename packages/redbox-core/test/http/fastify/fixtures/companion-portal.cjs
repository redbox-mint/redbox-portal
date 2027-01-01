// Each real production portal owns the pinned provider's process singleton.
// No uncaughtException/unhandledRejection handlers; public provider cron needs exit.
require('../../../../dist-test/redbox-core/test/http/fastify/companionPortalProcess').run();
