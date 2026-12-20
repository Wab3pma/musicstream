// Static hosted prototype uses browser-local data. The Fastify server overrides
// this module at runtime, so no API URLs or credentials are baked into a build.
export const runtime = { apiBaseUrl: '', catalogProvider: 'demo-catalog', audioProviders: [] }
