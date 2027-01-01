const assert = require('node:assert/strict');
const { once } = require('node:events');
const { createRequire } = require('node:module');
const path = require('node:path');
const { Readable } = require('node:stream');
const { buffer } = require('node:stream/consumers');
const { test } = require('node:test');
const zlib = require('node:zlib');
const core = createRequire(path.resolve('packages/redbox-core/package.json'));
const { createPortalRouter } = core('./dist/http/fastify/router.js');
const { prepareNativeParsers } = core('./dist/http/fastify/parsers.js');
const { StreamingMultipart } = core('./dist/http/integrations/multipart.js');

void test('Fastify parses compressed JSON, route captures and nested query values together', async t => {
  const app = createPortalRouter();
  t.after(() => app.close());
  prepareNativeParsers(app);
  app.post('/records/:id', async ({ params, query, body }) => ({ params, query, body }));
  const body = { title: 'Résumé', tags: ['Open', 'Data'] };
  const post = payload =>
    app.inject({
      method: 'POST',
      url: '/Records/CaseId/?filter[tags]=one&filter[tags]=two',
      headers: { 'content-type': 'application/json', 'content-encoding': 'gzip' },
      payload,
    });
  const result = await post(zlib.gzipSync(JSON.stringify(body)));
  assert.equal(result.statusCode, 200);
  assert.deepEqual(result.json(), { params: { id: 'CaseId' }, query: { filter: { tags: ['one', 'two'] } }, body });
  assert.equal((await post(Buffer.from('truncated'))).statusCode, 400);
});

void test('Fastify compression returns a readable gzip response', async t => {
  const app = createPortalRouter();
  t.after(() => app.close());
  await app.register(core('@fastify/compress'), { threshold: 1 });
  const content = 'ReDBox – export';
  app.get('/report', async () => content);
  const response = await app.inject({ url: '/report', headers: { 'accept-encoding': 'gzip' } });
  assert.equal(response.headers['content-encoding'], 'gzip');
  assert.equal(zlib.gunzipSync(response.rawPayload).toString(), content);
});

void test('Busboy streams a binary upload and text field, then removes the staged file', async t => {
  const files = new Map();
  const multipart = new StreamingMultipart(
    {
      async putStream(key, stream) {
        files.set(key, await buffer(stream));
      },
      async delete(key) {
        files.delete(key);
      },
      async exists(key) {
        return files.has(key);
      },
    },
    { files: 1, fields: 1, fileSize: 1024, fieldSize: 1024 }
  );
  t.after(() => multipart.close());
  const data = new FormData();
  data.set('title', 'Résumé');
  const bytes = Buffer.from([0, 1, 2, 255]);
  data.set('upload', new Blob([bytes]), 'example.bin');
  const encoded = new Response(data);
  const request = Readable.fromWeb(encoded.body);
  request.headers = Object.fromEntries(encoded.headers);
  await multipart.receive(request, async result => {
    assert.equal(result.fields.title, 'Résumé');
    assert.equal(result.files.length, 1);
    const [file] = result.files;
    assert.equal(file.filename, 'example.bin');
    assert.equal(file.size, bytes.length);
    assert.deepEqual(files.get(file.key), bytes);
  });
  assert.equal(files.size, 0);
});

void test('WebSocket fragments preserve UTF-8 content across message boundaries', async t => {
  const { WebSocket, WebSocketServer } = core('ws');
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  t.after(() => {
    for (const client of server.clients) client.terminate();
    return new Promise(resolve => server.close(resolve));
  });
  await once(server, 'listening');
  const connected = once(server, 'connection');
  const socket = new WebSocket('ws://127.0.0.1:' + server.address().port);
  t.after(() => socket.terminate());
  const [[peer]] = await Promise.all([connected, once(socket, 'open')]);
  const message = once(peer, 'message');
  socket.send('Émile, ', { fin: false });
  socket.send('Lovelace', { fin: true });
  const [received, binary] = await message;
  assert.equal(binary, false);
  assert.equal(received.toString(), 'Émile, Lovelace');
});
