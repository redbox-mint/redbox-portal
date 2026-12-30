import type { FastifyInstance } from 'fastify';
import type { RouteBinding } from '../../../src/http/fastify/routes.js';

// The rate-limit plugin augments Fastify's otherwise empty config interface.
// Declare the portal and fixture keys alongside it for the test compilation.
declare module 'fastify' {
  interface FastifyContextConfig {
    redboxRoute?: RouteBinding | { route: { provider: string; declaration: { name: string } } };
    redboxHttpRegistration?: symbol;
    label?: string;
    metadata?: object;
    server?: FastifyInstance;
  }
}
