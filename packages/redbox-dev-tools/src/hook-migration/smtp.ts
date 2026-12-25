import { createRequire } from 'node:module';
import { isEqual } from 'lodash';
import { Blocked } from './bootstrap';
import { Config, Value, lookup, object, visitValues } from './static-config';

export const smtpPath = ['emailnotification', 'settings', 'serverOptions'];

// Only SMTP settings with a known non-secret representation can move. Never
// hydrate the hook with a snapshot's auth, private keys or transport plugins.
const options = new Set([
  'host', 'port', 'secure', 'tls', 'requireTLS', 'ignoreTLS', 'opportunisticTLS', 'name', 'localAddress',
  'connectionTimeout', 'greetingTimeout', 'socketTimeout', 'dnsTimeout', 'authMethod', 'pool', 'maxConnections',
  'maxMessages', 'rateDelta', 'rateLimit', 'servername', 'family', 'disableFileAccess', 'disableUrlAccess',
]);
const tlsOptions = new Set(['rejectUnauthorized', 'servername', 'minVersion', 'maxVersion', 'ciphers']);

function transport(value: Value): Config {
  if (!object(value)) throw new Blocked('SMTP_TRANSPORT_REVIEW');
  const settings = { ...value };
  delete settings.auth;
  const tls = settings.tls;
  if (Object.keys(settings).some(key => !options.has(key)) ||
      typeof settings.host !== 'string' || !settings.host.trim() ||
      typeof settings.port !== 'number' || !Number.isInteger(settings.port) || settings.port < 1 || settings.port > 65535 ||
      (Object.hasOwn(settings, 'tls') && (!object(tls) || Object.keys(tls).some(key => !tlsOptions.has(key)))) ||
      (object(tls) && tls.rejectUnauthorized !== undefined && typeof tls.rejectUnauthorized !== 'boolean'))
    throw new Blocked('SMTP_TRANSPORT_REVIEW');
  visitValues(settings, (keys, child) => {
    if (keys.length && !(keys.length === 1 && keys[0] === 'tls') && !['number', 'boolean', 'string'].includes(typeof child))
      throw new Blocked('SMTP_TRANSPORT_REVIEW');
    if (keys.length === 1 && ['secure', 'requireTLS', 'ignoreTLS', 'opportunisticTLS', 'pool'].includes(keys[0]) &&
        typeof child !== 'boolean') throw new Blocked('SMTP_TRANSPORT_REVIEW');
  });
  return structuredClone(settings);
}

export function projectSmtp(patch: Config, effective: Value) {
  const settings = transport(effective);
  // Make the v4 implicit defaults explicit before v5 merges its test relay.
  settings.secure ??= settings.port === 465;
  settings.tls = { rejectUnauthorized: true, ...(object(settings.tls) ? settings.tls : {}) };
  if (Object.hasOwn(patch, 'auth')) settings.auth = patch.auth;
  return settings;
}

// EmailService passes serverOptions straight to Nodemailer. Resolve the same
// dependency as core and inspect its transport without opening a connection.
function resolved(value: Value) {
  const settings = transport(value);
  const load = createRequire(require.resolve('@researchdatabox/redbox-core'));
  const mail = load('nodemailer').createTransport(settings);
  try {
    const opts = mail.transporter.options;
    const Connection = load('nodemailer/lib/smtp-connection');
    const connection = new Connection(opts);
    return { ...opts, port: connection.port, secure: connection.secureConnection,
      tls: { rejectUnauthorized: true, ...opts.tls } };
  } finally {
    mail.close();
  }
}

export function verifySmtp(owned: Config, effective: Config, merged: Config) {
  if (lookup(owned, smtpPath) === undefined) return;
  if (!isEqual(resolved(lookup(effective, smtpPath)), resolved(lookup(merged, smtpPath))))
    throw new Blocked('SMTP_TRANSPORT_REVIEW');
}
