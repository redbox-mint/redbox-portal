const assert = require('node:assert/strict');
const { once } = require('node:events');
const http = require('node:http');
const { createRequire } = require('node:module');
const path = require('node:path');
const { buffer } = require('node:stream/consumers');
const { test } = require('node:test');

for (const name of ['redbox-core', 'raido', 'rva-registry', 'redbox-dev-tools']) {
  const consumer = createRequire(path.resolve('packages', name, 'package.json'));
  void test(name + ' follows an Axios redirect and honours the configured redirect limit', async t => {
    const server = http.createServer((request, response) => {
      if (request.url === '/record') response.writeHead(302, { location: '/data?name=Ren%C3%A9e' });
      else {
        response.setHeader('content-type', 'application/json');
        response.write(JSON.stringify({ name: new URL(request.url, 'http://localhost').searchParams.get('name') }));
      }
      response.end();
    });
    t.after(
      () =>
        new Promise(resolve => {
          server.close(resolve);
          server.closeAllConnections();
        })
    );
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const client = consumer('axios').create({
      baseURL: 'http://127.0.0.1:' + server.address().port,
      proxy: false,
      timeout: 5000,
    });
    const response = await client.get('/record', { maxRedirects: 1 });
    assert.deepEqual(response.data, { name: 'Renée' });
    const direct = await client.get('/record', { maxRedirects: 0, validateStatus: status => status === 302 });
    assert.equal(direct.headers.location, '/data?name=Ren%C3%A9e');
  });
}

const core = createRequire(path.resolve('packages/redbox-core/package.json'));

void test('Axios multipart form data round-trips text and file bytes through the web platform', async () => {
  const axios = core('axios');
  const FormData = createRequire(core.resolve('axios'))('form-data');
  const form = axios.toFormData({ title: 'Résumé' }, new FormData());
  const bytes = Buffer.from([0, 18, 125, 255]);
  form.append('file', bytes, { filename: 'record.bin' });
  const parsed = await new Response(form.getBuffer(), { headers: form.getHeaders() }).formData();
  assert.equal(parsed.get('title'), 'Résumé');
  assert.equal(parsed.get('file').name, 'record.bin');
  assert.deepEqual(await buffer(parsed.get('file').stream()), bytes);
});

void test('Handlebars preserves escaped titles in compiled and precompiled templates', () => {
  const h = core('handlebars');
  const source = '{{#each records}}<p>{{title}}</p>{{/each}}';
  const records = [{ title: 'Lovelace & Co.' }, { title: '<Archive>' }];
  const expected = '<p>Lovelace &amp; Co.</p><p>&lt;Archive&gt;</p>';
  assert.equal(h.compile(source)({ records }), expected);
  const spec = require('node:vm').runInNewContext('(' + h.precompile(source) + ')');
  assert.equal(h.template(spec)({ records }), expected);
});

void test('qs round-trips nested filters, duplicate values and Unicode', () => {
  const qs = core('qs');
  const filter = { filter: { fields: ['Résumé', 'R&D'] }, page: '2' };
  assert.deepEqual(qs.parse(qs.stringify(filter, { arrayFormat: 'repeat' })), filter);
});
