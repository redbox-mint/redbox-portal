'use strict';
// Explicit local deployment data. Production deployments supply their own module.
const drive = { key: process.env.UPPY_GOOGLE_KEY || '', secret: process.env.UPPY_GOOGLE_SECRET || '' };
const onedrive = { key: process.env.UPPY_ONEDRIVE_KEY || '', secret: process.env.UPPY_ONEDRIVE_SECRET || '' };
const companionEnabled = process.env.UPPY_COMPANION_ENABLED === 'true';
if (companionEnabled && !((drive.key && drive.secret) || (onedrive.key && onedrive.secret)))
  throw new Error('Enabled development Companion requires a complete Google or OneDrive credential pair.');
module.exports = {
  generation: {
    adapters: (process.env.RBPORTAL_GENERATION_ADAPTERS || 'bedrock,fake').split(',').map(value => value.trim()),
    limits: {
      perUserConcurrentRuns: Number(process.env.RBPORTAL_GENERATION_PER_USER_CONCURRENT_RUNS || 1000),
      perBrandConcurrentRuns: Number(process.env.RBPORTAL_GENERATION_PER_BRAND_CONCURRENT_RUNS || 10000),
      perUserDailyRuns: Number(process.env.RBPORTAL_GENERATION_PER_USER_DAILY_RUNS || 1000),
      perBrandDailyRuns: Number(process.env.RBPORTAL_GENERATION_PER_BRAND_DAILY_RUNS || 10000),
    },
  },
  redboxSession: { name: 'redbox.v6.sid', cookie: { secure: false } },
  storage: { disks: {
    staging: { driver: 'fs', config: { root: '/attachments/staging' } },
    primary: { driver: 'fs', config: { root: '/attachments/primary' } },
    'figshare-staging': { driver: 'fs', config: { root: '/attachments/figshare' } },
  } },
  redbox: { apiKey: process.env.REDBOX_ADMIN_TOKEN || 'c8e844fc-8550-497f-b970-7900ec8741ca' },
  brandingConfigurationDefaults: {
    auth: { active: ['local'] },
    mcp: { enabled: process.env.RBPORTAL_MCP_ENABLED === 'true', brand: 'default' },
  },
  vocab: { bootstrapRvaImports: false, bootstrapFigshareImports: false },
  solr: { clientSleepTimeMillis: 0, cores: { default: { options: { host: 'solr', port: 8983, core: 'redbox' } } } },
  record: { baseUrl: { redbox: 'http://redbox:9000/redbox', mint: 'https://demo.redboxresearchdata.com.au/mint' } },
  companion: {
    enabled: companionEnabled,
    secret: process.env.UPPY_COMPANION_SECRET || '',
    bearerToken: process.env.UPPY_COMPANION_BEARER_TOKEN || '',
    attachmentSecret: process.env.UPPY_COMPANION_ATTACHMENT_SECRET || process.env.UPPY_COMPANION_SECRET || '',
    uploadUrls: (process.env.UPPY_COMPANION_UPLOAD_URLS || '').split(',').map(value => value.trim()).filter(Boolean),
    server: { host: process.env.UPPY_COMPANION_HOST || 'localhost:1500', protocol: process.env.UPPY_COMPANION_PROTOCOL || 'http', path: '/companion' },
    providerOptions: { drive, onedrive },
  },
};
