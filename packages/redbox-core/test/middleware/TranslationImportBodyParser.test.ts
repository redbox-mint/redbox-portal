import assert from 'node:assert/strict';
import { once } from 'node:events';
import express from 'express';
import { translationAdminParser } from '../../src/http/express/translationAdmin';

describe('translation import parser boundaries', () => {
  const app = express();
  const target = '/default/portal/admin/translation/en/common/';
  const limit = 5 * 1024 * 1024;
  let server: ReturnType<typeof app.listen>;
  let origin: string;
  let forwarded = 0;

  before(async () => {
    app.use(translationAdminParser);
    app.use((req, res) => {
      forwarded++;
      res.json({ parsed: typeof req.body?.json === 'string' });
    });
    server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const address = server.address();
    assert(address && typeof address !== 'string');
    origin = 'http://127.0.0.1:' + address.port;
  });
  after(async () => {
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  });
  beforeEach(() => { forwarded = 0; });

  function post(action: string, body: string) {
    return fetch(origin + target + action, { method: 'POST', headers: { 'content-type': 'application/json' }, body });
  }

  const marker = 'private-parser-marker';
  const envelope = JSON.stringify({ json: JSON.stringify({ value: marker }) });
  const exact = envelope.replace(marker, marker.padEnd(limit - envelope.length + marker.length, 'x'));
  for (const action of ['import/preview', 'import/apply']) {
    it(`parses the full escaped envelope once for ${action}`, async () => {
      const response = await post(action, exact);
      assert.equal(response.status, 200);
      assert.deepEqual(await response.json(), { parsed: true });
      assert.equal(forwarded, 1);
    });
    for (const [status, body] of [[400, envelope.slice(0, -1)], [413, exact + ' ']] as const) {
      it(`returns a sanitized ${status} without forwarding ${action}`, async () => {
        const response = await post(action, body);
        assert.equal(response.status, status);
        assert.match(response.headers.get('content-type')!, /application[/]json/);
        assert(!(await response.text()).includes(marker));
        assert.equal(forwarded, 0);
      });
    }
  }
  it('keeps the ordinary limit for display-name and bypasses unrelated paths', async () => {
    const ordinary = await post('display-name', exact);
    assert.equal(ordinary.status, 413);
    assert(!(await ordinary.text()).includes(marker));
    assert.equal(forwarded, 0);
    const unrelated = await post('unrelated', envelope);
    assert.deepEqual(await unrelated.json(), { parsed: false });
    assert.equal(forwarded, 1);
  });
});
