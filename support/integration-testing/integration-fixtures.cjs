'use strict';

const integrationTestAuthDefaults = {
  active: ['aaf', 'local', 'oidc'],
  aaf: {
    loginUrl: 'https://rapid.test.aaf.edu.au/jwt/authnrequest/research/OTG8tPdB2H_aT0yZ4s63zQ',
    opts: {
      secretOrKey:
        'Y30wY4xv1*6I7yUX%6v*Tzce8OEbVO&@R4hVb%2@Gehtx^xgOqQ97Slv!ZOkfHHmox&x0zAt*0o&4^8$9oW8WTf&r@&d31EFbQZr',
      jsonWebTokenOptions: {
        issuer: 'https://rapid.test.aaf.edu.au',
        audience: 'http://redboxportal:1500/default/rdmp/',
        ignoreNotBefore: true,
      },
    },
  },
  oidc: {
    discoverAttemptsMax: 5, // attempts at discovery before giving up
    discoverFailureSleep: 5000, // ms to pause before attempting another discovery attempt
    defaultRole: 'Researcher',
    postLoginRedir: 'researcher/home',
    claimMappings: {
      username: 'sub',
      name: 'name',
      email: 'email',
      givenname: 'given_name',
      surname: 'family_name',
      cn: 'name',
      displayName: 'name',
    },
    claimMappingOptions: {
      usernameToLowercase: true,
    },
    userInfoSource: 'tokenset_claims',
    opts: {
      issuer: 'http://keycloak:8080/realms/redbox/',
      client: {
        client_id: 'redbox',
        client_secret: 'w2snramgGaqehPiujV695iUfKmZAJ147',
        redirect_uris: ['http://redboxportal:1500/user/login_oidc'],
        post_logout_redirect_uris: ['http://redboxportal:1500/default/rdmp/user/logout'],
      },
      params: {
        scope: 'openid email profile',
        claims: {
          userinfo: {
            given_name: { essential: true },
            family_name: { essential: true },
            email: { essential: true },
          },
          id_token: {
            given_name: { essential: true },
            family_name: { essential: true },
            email: { essential: true },
          },
        },
      },
    },
    templatePath: 'openidconnect.ejs',
  },
};

function hasValue(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

function hasProviderCredentials(keyEnvVar, secretEnvVar) {
  return hasValue(process.env[keyEnvVar]) && hasValue(process.env[secretEnvVar]);
}

function isCompanionEnabledWithValidCredentials() {
  const enabled = process.env.UPPY_COMPANION_ENABLED === 'true';
  if (!enabled) {
    return false;
  }

  const hasDriveCredentials = hasProviderCredentials('UPPY_GOOGLE_KEY', 'UPPY_GOOGLE_SECRET');
  const hasOneDriveCredentials = hasProviderCredentials('UPPY_ONEDRIVE_KEY', 'UPPY_ONEDRIVE_SECRET');
  if (!hasDriveCredentials && !hasOneDriveCredentials) {
    const log = console;
    log.warn(
      'UPPY_COMPANION_ENABLED=true but no complete provider credentials were found. ' +
        'Provide UPPY_GOOGLE_KEY+UPPY_GOOGLE_SECRET and/or UPPY_ONEDRIVE_KEY+UPPY_ONEDRIVE_SECRET. ' +
        'Disabling Uppy Companion to prevent runtime provider initialization errors.'
    );
    return false;
  }

  return true;
}

module.exports = {
  auth: integrationTestAuthDefaults,
  companion: {
    enabled: isCompanionEnabledWithValidCredentials(),
    route: '/companion',
    secret: process.env.UPPY_COMPANION_SECRET || '',
    bearerToken: process.env.UPPY_COMPANION_BEARER_TOKEN || '',
    attachmentSecret: process.env.UPPY_COMPANION_ATTACHMENT_SECRET || process.env.UPPY_COMPANION_SECRET || '',
    attachmentSecretHeader: process.env.UPPY_COMPANION_ATTACHMENT_SECRET_HEADER || 'x-companion-secret',
    attachmentLocalOnly: process.env.UPPY_COMPANION_ATTACHMENT_LOCAL_ONLY !== 'false',
    filePath: process.env.UPPY_COMPANION_FILE_PATH || '/tmp/companion',
    uploadUrls: (process.env.UPPY_COMPANION_UPLOAD_URLS || '')
      .split(',')
      .map(v => v.trim())
      .filter(Boolean),
    tusDeferredUploadLength: process.env.UPPY_COMPANION_TUS_DEFERRED_UPLOAD_LENGTH !== 'false',
    server: {
      host: process.env.UPPY_COMPANION_HOST || '',
      protocol: process.env.UPPY_COMPANION_PROTOCOL || 'http',
      path: process.env.UPPY_COMPANION_PATH || '/companion',
    },
    providerOptions: {
      dropbox: {
        key: process.env.UPPY_DROPBOX_KEY || '',
        secret: process.env.UPPY_DROPBOX_SECRET || '',
      },
      drive: {
        key: process.env.UPPY_GOOGLE_KEY || '',
        secret: process.env.UPPY_GOOGLE_SECRET || '',
      },
      onedrive: {
        key: process.env.UPPY_ONEDRIVE_KEY || '',
        secret: process.env.UPPY_ONEDRIVE_SECRET || '',
      },
    },
  },
};
