const { current, service } = require('../../helpers/portalFixture.cjs');
type Task = () => Promise<unknown>;
async function release(...tasks: Task[]) {
  let failures = 0;
  for (const task of tasks) {
    try { await task(); } catch { failures++; }
  }
  if (failures) throw new Error('Fixture cleanup failures: ' + failures);
}
const observed = new WeakMap<supertest.Agent, string>();
function sessionField(response: supertest.Response) {
  const prefix = (current().config.redboxSession.name ?? 'redbox.v6.sid') + '=';
  const matches = ([] as string[]).concat(response.headers['set-cookie'] ?? [])
    .filter(field => field.startsWith(prefix));
  if (matches.length > 1) throw new Error('Ambiguous session cookie');
  return matches[0];
}
function remember(agent: supertest.Agent, response: supertest.Response) {
  const field = sessionField(response);
  if (field !== undefined) {
    const pair = field.split(';', 1)[0];
    if (pair.indexOf('=') === pair.length - 1) throw new Error('Unexpected empty session cookie');
    observed.set(agent, pair);
    return pair;
  }
  return undefined;
}
const sessions = new Map<supertest.Agent, string>();
async function csrfToken(agent: supertest.Agent, branding = sessions.get(agent) ?? 'default') {
  const response = await agent.get('/csrfToken').query({ branding, portal: 'rdmp' }).expect(200).catch(() => { throw new Error('CSRF handshake failed'); });
  remember(agent, response);
  const value = response.body._csrf;
  if (typeof value !== 'string' || !value.trim()) throw new Error('Missing session CSRF token');
  return value;
}
async function loginSession(username = 'admin', password = 'rbadmin', branding = 'default',
                            agent = supertest.agent(current().server)) {
  const token = await csrfToken(agent, branding);
  const anonymous = observed.get(agent);
  if (!anonymous) throw new Error('Missing anonymous session handshake');
  sessions.set(agent, branding);
  const response = await agent.post('/user/login_local').set('X-Source', 'jsclient')
    .set('X-CSRF-Token', token).send({ username, password, branding, portal: 'rdmp' }).expect(200).catch(() => { throw new Error('Login request failed'); });
  const authenticated = remember(agent, response);
  if (!authenticated || authenticated === anonymous) throw new Error('Login did not rotate the session cookie');
  if (response.body.user?.username !== username) throw new Error('Unexpected login identity');
  return agent;
}
async function closeSessions() {
  await release(...Array.from(sessions, ([agent, branding]) => async () => {
    const token = await csrfToken(agent);
    const previous = observed.get(agent);
    // Confirm the exact cookie under test worked before the logout request.
    let recognized = false;
    if (previous) {
      try {
        const profile = await supertest(current().server).get('/' + branding + '/rdmp/user/info')
          .set('Cookie', previous).expect(200);
        recognized = Boolean(profile.body.user?.username);
      } catch { /* Still attempt logout. */ }
    }
    const logout = await agent.post('/' + branding + '/rdmp/user/logout').set('X-CSRF-Token', token).send({}).expect(302);
    const cleared = sessionField(logout);
    const expires = cleared?.match(/;\s*expires=([^;]+)/i)?.[1];
    if (!cleared || cleared.split(';', 1)[0] !== (current().config.redboxSession.name ?? 'redbox.v6.sid') + '=' || !expires || !(Date.parse(expires) <= Date.now()))
      throw new Error('Logout did not expire the session cookie');
    if (!previous || !recognized) throw new Error('Missing authenticated session control');
    try {
      const denied = await supertest(current().server).get('/' + branding + '/rdmp/user/info')
        .set('Cookie', previous).expect(403);
      if (denied.body.message !== 'error-please-login') throw new Error('Unexpected logout denial');
    } catch {
      throw new Error('Logged-out session did not receive the expected authentication denial');
    }
    observed.delete(agent);
    sessions.delete(agent);
  }).reverse());
}
const { RequestChronicleHelper, toChronicleError } = require('@researchdatabox/redbox-core/dist/utilities/RequestChronicle.js');
const { recordServiceChronicle } = require('@researchdatabox/redbox-core/dist/utilities/serviceChronicle.js');
const { httpRequestChronicle } = require('@researchdatabox/redbox-core/dist/http/express/middleware.js');
const { StreamingMultipart } = require('@researchdatabox/redbox-core/dist/http/express/multipart.js');
import express from 'express';
import { createServer, type Server } from 'node:http';
import assert from 'node:assert/strict';
import { request as httpRequest } from 'node:http';
import { setTimeout as delay } from 'node:timers/promises';
import { inspect } from 'node:util';
import { firstValueFrom } from 'rxjs';
import supertest from 'supertest';


type LogLevel = 'error' | 'warn' | 'info' | 'debug' | 'verbose';
type CapturedLog = { level: LogLevel; args: unknown[] };
type ChronicleEvent = {
  requestId?: string;
  req?: { path?: string; method?: string };
  res?: { statusCode?: number; completed?: boolean };
  result?: { outcome?: string; classification?: string; severity?: string };
  errors?: Record<string, { message?: string }>;
  [key: string]: unknown;
};

class WarningService {
  public recordWarning(): void {
    recordServiceChronicle(current().log, { serviceWarning: 'retained' }, [], 'warn');
  }

  public recordUploadFailure(fileCount: number, error: Error): void {
    recordServiceChronicle(current().log, { serviceUploadFileCount: fileCount, serviceUploadOutcome: 'failed' }, [error]);
  }
}

class UploadHandler {
  public recordFailure(req: import('express').Request, error: Error): void {
    const helper = RequestChronicleHelper.fromReq(current().log, req);
    helper.addInfo({ controllerUploadOutcome: 'failed' });
    helper.addError(error);
  }
}

/**
 * Checks the selected host middleware, policies and async service capture over real HTTP.
 */
describe('Request chronicle in the application HTTP host', function () {
  this.timeout(60_000);

  const virtualPath = '/__fixture/chronicle-virtual';
  const translationFailurePath = '/default/rdmp/app/i18n/bundles/en/translation';
  const servicePaths = ['/request-chronicle-service-first', '/request-chronicle-service-second'];
  const warningPath = '/request-chronicle-service-warning';
  const uploadPath = '/request-chronicle-service-upload';
  const rdmpPath = '/request-chronicle-rdmp-privacy';
  const levels: LogLevel[] = ['error', 'warn', 'info', 'debug', 'verbose'];
  let captured: CapturedLog[] = [];
  let originalLog: Partial<Record<LogLevel, (...args: unknown[]) => void>> = {};
  let originalSettings: unknown;
  let anonymous: supertest.Agent;
  let admin: supertest.Agent;
  let multipart: InstanceType<typeof StreamingMultipart>;
  let server: Server;
  let probes: supertest.Agent;
  let bound = false;
  let configured = false;
  let hadSettings = false;
  let holdResponse: Promise<void> = Promise.resolve();
  let markParsed = () => {};
  let markUploadStarted: () => void = () => {};

  before(async () => {
    const app = current().server;
    const router = express();
    router.use(httpRequestChronicle(current().log, () => current().config.log.requestChronicle));
    current().routes.bind(virtualPath, async (req: object) => {
      assert.equal(RequestChronicleHelper.existing(req), undefined);
      const { HttpIdentity } = require('@researchdatabox/redbox-core/dist/http/express/identity.js');
      const { getIdentityRepositories } = require('@researchdatabox/redbox-core/dist/persistence/runtime.js');
      const identity = new HttpIdentity(getIdentityRepositories(current().owner));
      const user = await firstValueFrom<any>(service('UsersService').getUserWithUsername('admin'));
      const actor = await identity.session(user.id);
      assert.ok(actor && (await identity.profile(actor.id))?.username === 'admin');
      assert.equal(RequestChronicleHelper.existing(req), undefined);
    });
    bound = true;
    for (const [index, servicePath] of servicePaths.entries()) {
      router.get(servicePath, async (_req, res) => {
        await new Promise(resolve => setTimeout(resolve, index === 0 ? 20 : 1));
        const result = await service('EmailService').buildFromTemplateAsync(`missing-service-template-${index}`, {
          subject: 'PRIVATE SUBJECT',
          body: 'PRIVATE BODY',
        });
        // Keep the legacy HTTP 200 failure contract and let the service error retain the event.
        return res.json({ status: result.status });
      });
    }
    const warningService = new WarningService();
    const uploadController = new UploadHandler();
    multipart = new StreamingMultipart(service('StorageManagerService').stagingDisk(), {
      files: 1,
      fileSize: 2 * 1024 * 1024,
      fields: 2,
      fieldSize: 1024,
    });
    router.get(warningPath, (_req, res) => {
      warningService.recordWarning();
      res.json({ status: true });
    });
    router.post(uploadPath, async (req, res) => {
      const work = multipart.receive(req, async ({ files }: { files: unknown[] }) => {
        const error = new Error('upload service failed');
        warningService.recordUploadFailure(files.length, error);
        uploadController.recordFailure(req, error);
        markParsed();
        await holdResponse;
        res.json({ uploaded: files.length, parserFailed: false });
      });
      markUploadStarted();
      await work;
    });
    router.get(rdmpPath, async (req, res) => {
      const record = { metaMetadata: { createdBy: 'admin' }, metadata: { description: 'PRIVATE RDMP DESCRIPTION' } };
      const user = { username: 'admin', token: 'PRIVATE STORED TOKEN HASH' };
      if (req.query.failure === 'true') {
        try {
          await firstValueFrom(
            service('RDMPService').runTemplates(
              'privacy-rdmp',
              record,
              {
                templates: [
                  {
                    field: 'metadata.copied',
                    template: () => {
                      throw new Error('PRIVATE TEMPLATE FAILURE');
                    },
                  },
                ],
              },
              user
            )
          );
        } catch (error) {
          return res.status(500).end();
        }
      }
      const options = { templates: [{ field: 'metadata.copied', template: '<%= record.metadata.description %>' }] };
      await firstValueFrom(service('RDMPService').runTemplates('privacy-rdmp', record, options, user));
      await firstValueFrom(service('RDMPService').assignPermissions('privacy-rdmp', record, {}, user));
      await firstValueFrom(service('RDMPService').complexAssignPermissions('privacy-rdmp', record, {}));
      res.json({ status: true });
    });
    router.use((_error: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
      if (res.headersSent) res.destroy();
      else res.status(500).end();
    });
    server = createServer(router);
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', () => { server.off('error', reject); resolve(); });
    });
    probes = supertest.agent(server);
    anonymous = supertest.agent(app);
    admin = await loginSession();

    const logConfig = current().config.log as { requestChronicle?: unknown };
    hadSettings = Object.hasOwn(logConfig, 'requestChronicle');
    originalSettings = logConfig.requestChronicle;
    configured = true;
    // Retain every request, so each request produces an event.
    logConfig.requestChronicle = { successSampleRate: 1, successSampleExcludePattern: '' };

    const log = current().log as unknown as Record<LogLevel, (...args: unknown[]) => void>;
    for (const level of levels) {
      const original = log[level];
      originalLog[level] = original;
      log[level] = (...args: unknown[]) => {
        captured.push({ level, args });
        // Do not forward potentially sensitive test diagnostics.
      };
    }
  });

  after(async () => {
    if (configured) {
      if (hadSettings) current().config.log.requestChronicle = originalSettings;
      else delete current().config.log.requestChronicle;
    }
    const log = current().log as unknown as Record<LogLevel, (...args: unknown[]) => void>;
    for (const level of levels) {
      if (originalLog[level]) {
        log[level] = originalLog[level]!;
      }
    }
    originalLog = {};
    await release(closeSessions,
      async () => { if (bound) current().routes.unbind(virtualPath); },
      async () => {
        if (server?.listening) await new Promise<void>((resolve, reject) => {
          server.close(error => error ? reject(error) : resolve());
          server.closeAllConnections();
        });
      },
      async () => multipart?.close());

  });

  beforeEach(() => {
    captured = [];
  });

  async function settle(): Promise<void> {
    await new Promise(resolve => setTimeout(resolve, 100));
  }

  function events(path: string): { level: LogLevel; event: ChronicleEvent }[] {
    return captured
      .filter(item => item.args[1] === 'Request chronicle')
      .map(item => ({ level: item.level, event: item.args[0] as ChronicleEvent }))
      .filter(item => item.event.req?.path === path);
  }

  function chronicleWarnings(): CapturedLog[] {
    return captured.filter(
      item => item.level === 'warn' && JSON.stringify(item.args).includes('Request Chronicle Helper')
    );
  }

  it('logs one event for a controller route behind policies, with the controller details', async () => {
    const path = '/default/rdmp/user/info';
    await admin.get(path).set('X-Source', 'jsclient').expect(200);
    await settle();

    const logged = events(path);
    assert.equal(logged.length, 1);
    const { event, level } = logged[0];
    assert.equal(level, 'info');
    assert.equal(event.res?.statusCode, 200);
    assert.equal(event.result?.outcome, 'success');
    assert.equal(typeof event.requestId, 'string');
    assert.equal(event.userInfoSuccess, true);
    assert.equal(event.userUsername, 'admin');
    assert.equal(chronicleWarnings().length, 0);
  });

  it('logs an unmatched route as a client error, not at error level', async () => {
    const path = '/default/rdmp/request-chronicle-missing-page';
    await anonymous.get(path).expect(404);
    await settle();

    const logged = events(path);
    assert.equal(logged.length, 1);
    assert.equal(logged[0].level, 'info');
    assert.equal(logged[0].event.result?.outcome, 'failure');
    assert.equal(logged[0].event.result?.classification, 'client-error');
  });

  it('keeps the profile update failure response contract', async () => {
    const path = '/default/rdmp/user/update';
    const token = await csrfToken(admin);
    const response = await admin
      .post(path)
      .set('X-CSRF-Token', token)
      .set('X-Source', 'jsclient')
      .send({ details: { email: 'admin@example.edu.au' } })
      .expect(200);
    await settle();

    assert.ok(require('node:util').isDeepStrictEqual(response.body, { status: false, message: 'Error: name must not be null' }));
    const logged = events(path);
    assert.equal(logged.length, 1);
    assert.equal(logged[0].event.userDetailsUpdateSuccess, false);
  });

  it('records malformed JSON errors without exposing the body in any log', async () => {
    const path = '/default/rdmp/user/update';
    const token = await csrfToken(admin);
    const response = await admin
      .post(path)
      .set('X-CSRF-Token', token)
      .set('X-Source', 'jsclient')
      .set('Content-Type', 'application/json')
      .send('{"password":"PRIVATE MALFORMED PASSWORD",')
      .expect(400);
    await settle();

    const logged = events(path);
    assert.equal(logged.length, 1);
    assert.equal(logged[0].event.res?.statusCode, response.status);
    assert.equal(Object.values(logged[0].event.errors ?? {}).length, 1);
    assert.ok(!inspect(captured, { depth: null }).includes('PRIVATE MALFORMED PASSWORD'));
  });

  it('keeps safe RDMP summaries while excluding records and token hashes from every log level', async () => {
    await probes.get(rdmpPath).expect(200);
    await settle();
    const logged = events(rdmpPath);
    assert.equal(logged.length, 1);
    assert.equal(logged[0].event.rdmpTemplateOid, 'privacy-rdmp');
    assert.equal(logged[0].event.rdmpTemplateCount, 1);
    assert.equal(logged[0].event.rdmpTemplateOutcome, 'success');
    assert.equal(logged[0].event.rdmpPermissionOid, 'privacy-rdmp');
    assert.ok(!inspect(captured, { depth: null }).includes('PRIVATE'));
  });

  it('excludes preview tokens from policy logs as well as the request chronicle', async () => {
    const token = 'PRIVATE-PREVIEW-TOKEN';
    await admin.get(`/default/rdmp/preview/${token}.css`);
    await settle();
    const logged = events('/default/rdmp/preview/REDACTED.css');
    assert.equal(logged.length, 1);
    assert.ok(!inspect(captured, { depth: null }).includes(token));
  });

  it('retains one RDMP template failure without logging template or user content', async () => {
    await probes.get(rdmpPath).query({ failure: 'true' }).expect(500);
    await settle();
    const logged = events(rdmpPath);
    assert.equal(logged.length, 1);
    assert.equal(logged[0].event.rdmpTemplateOid, 'privacy-rdmp');
    assert.equal(logged[0].event.rdmpTemplateOutcome, 'failed');
    assert.equal(Object.values(logged[0].event.errors ?? {}).length, 1);
    assert.ok(!inspect(captured, { depth: null }).includes('PRIVATE'));
  });

  it('records a migrated translation failure once without native provider text or credentials', async () => {
    const entries = service('I18nEntriesService');
    const descriptor = Object.getOwnPropertyDescriptor(entries, 'getBundle');
    const sanitized = toChronicleError(new Error('Upstream rejected Authorization: Bearer private-runtime-token'));
    assert.ok(/Authorization: Bearer REDACTED/.test(sanitized.message ?? ''));
    assert.ok(!JSON.stringify(sanitized).includes('private-runtime-token'));
    service('I18nEntriesService').getBundle = async () => {
      throw new Error('Upstream rejected Authorization: Bearer private-runtime-token');
    };
    try {
      await admin.get(translationFailurePath).set('X-Source', 'jsclient').expect(500);
      await settle();
      const logged = events(translationFailurePath);
      assert.equal(logged.length, 1);
      assert.equal(logged[0].level, 'error');
      assert.equal(logged[0].event.translationGetBundleFailed, true);
      const errors = Object.values(logged[0].event.errors ?? {});
      assert.equal(errors.length, 1);
      assert.ok(errors[0].message === 'Translation read failed');
      assert.ok(!JSON.stringify(logged[0].event).includes('Upstream rejected'));
      assert.ok(!JSON.stringify(logged[0].event).includes('Authorization:'));
      assert.ok(!JSON.stringify(logged[0].event).includes('private-runtime-token'));
      assert.equal(chronicleWarnings().length, 0);
    } finally {
      if (descriptor) Object.defineProperty(entries, 'getBundle', descriptor);
      else delete entries.getBundle;
    }
  });

  it('isolates async service capture across simultaneous HTTP requests and retains HTTP 200 failures', async () => {
    const responses = await Promise.all(servicePaths.map(path => probes.get(path).expect(200)));
    await settle();
    const ids = new Set<string>();
    for (const [index, servicePath] of servicePaths.entries()) {
      assert.deepEqual(responses[index].body, { status: 500 });
      const logged = events(servicePath);
      assert.equal(logged.length, 1);
      const { event, level } = logged[0];
      assert.equal(level, 'error');
      assert.equal(event.result?.outcome, 'failure');
      assert.equal(event.emailTemplate, `missing-service-template-${index}`);
      assert.equal(event.emailTemplateOutcome, 'failed');
      assert.equal(Object.values(event.errors ?? {}).length, 1);
      assert.ok(!JSON.stringify(event).includes('PRIVATE'));
      ids.add(event.requestId ?? '');
    }
    assert.equal(ids.size, 2);
    assert.equal(chronicleWarnings().length, 0);
  });

  it('does not warn or create HTTP events for service operations outside a request', async () => {
    await current().routes.invoke(virtualPath, {});
    await firstValueFrom(service('UsersService').getUserWithUsername('admin'));
    await settle();
    assert.equal(chronicleWarnings().length, 0);
    assert.equal(events(virtualPath).length, 0, 'background operations do not produce HTTP events');
  });

  it('retains a successful service warning as one warn event when success sampling is disabled', async () => {
    const logConfig = current().config.log as { requestChronicle?: unknown };
    const settings = logConfig.requestChronicle;
    logConfig.requestChronicle = { successSampleRate: 0 };
    try {
      const response = await probes.get(warningPath).expect(200);
      await settle();
      assert.deepEqual(response.body, { status: true });
      const logged = events(warningPath);
      assert.equal(logged.length, 1);
      assert.equal(logged[0].level, 'warn');
      assert.equal(logged[0].event.serviceWarning, 'retained');
      assert.equal(logged[0].event.result?.classification, 'warning');
      assert.equal(logged[0].event.result?.outcome, 'success');
      assert.equal(chronicleWarnings().length, 0);
    } finally {
      logConfig.requestChronicle = settings;
    }
  });

  it('captures service details and one rethrown error through multipart parsing and the file upload callback', async () => {
    const uploadStarted = new Promise<void>(resolve => {
      markUploadStarted = resolve;
    });
    let resume = () => {};
    holdResponse = new Promise<void>(resolve => { resume = resolve; });
    const parsed = new Promise<void>(resolve => { markParsed = resolve; });
    const boundary = 'redbox-chronicle-streaming-fixture';
    const address = server.address();
    assert.ok(address && typeof address !== 'string');
    const request = httpRequest({ hostname: '127.0.0.1', port: address.port, path: uploadPath, method: 'POST',
      headers: { 'Content-Type': `multipart/form-data; boundary=${boundary}` } });
    request.setTimeout(15_000, () => request.destroy(new Error('Multipart fixture request timed out')));
    const result = new Promise<{ status: number; body: unknown }>((resolve, reject) => {
      request.once('error', reject);
      request.once('response', response => {
        let body = '';
        response.setEncoding('utf8');
        response.on('data', chunk => { body += chunk; });
        response.once('error', reject);
        response.once('end', () => {
          try { resolve({ status: response.statusCode!, body: JSON.parse(body) }); }
          catch { reject(new Error('Invalid multipart response')); }
        });
      });
    });
    try {
      request.flushHeaders();
      request.write(`--${boundary}\r\nContent-Disposition: form-data; name="marker"\r\n\r\nPRIVATE MARKER\r\n`);
      request.write(`--${boundary}\r\nContent-Disposition: form-data; name="attachment"; filename="test.txt"\r\nContent-Type: text/plain\r\n\r\nPRIVATE UPLOAD CONTENT`);
      await Promise.race([uploadStarted, result.then(() => { throw new Error('Premature upload response'); })]);
      for (let index = 0; index < 4; index++) {
        await delay(20);
        request.write(Buffer.alloc(256 * 1024, 'x'));
      }
      request.end(`\r\n--${boundary}--\r\n`);
      await Promise.race([parsed, result.then(() => { throw new Error('Upload finished before release'); })]);
      assert.equal(events(uploadPath).length, 0, 'No event before the held response finishes');
      resume();
      const response = await result;
      assert.equal(response.status, 200);
      await settle();
      assert.ok(require('node:util').isDeepStrictEqual(response.body, { uploaded: 1, parserFailed: false }));
    } finally {
      resume();
      request.destroy();
      await result.catch(() => undefined);
    }
    const logged = events(uploadPath);
    assert.equal(logged.length, 1);
    assert.equal(logged[0].level, 'error');
    assert.equal(logged[0].event.serviceUploadFileCount, 1);
    assert.equal(logged[0].event.serviceUploadOutcome, 'failed');
    assert.equal(logged[0].event.controllerUploadOutcome, 'failed');
    assert.equal(Object.values(logged[0].event.errors ?? {}).length, 1);
    assert.ok(!JSON.stringify(logged[0].event).includes('PRIVATE'));
    assert.equal(captured.filter(item => item.args[1] === 'Service operation failed.').length, 0);
    assert.equal(chronicleWarnings().length, 0);
  });
});
