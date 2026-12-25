import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import express, { type Request, type Response } from 'express';
import {
  canonicalHttpRoutePath,
  resolveExtensions,
  type ExtensionProvider,
  type RedboxExtension,
} from '../../src/extensions';

const makeModule = (name: string, requires?: string[]) => ({
  name,
  requires,
  create: () => ({ initialize: async () => {}, close: async () => {} }),
});
const provider = (name: string, declaration: Partial<RedboxExtension> = {}): ExtensionProvider => ({
  name,
  root: '/installed/' + name,
  declaration: { apiVersion: 1, ...declaration },
});

describe('v6 extension declarations', () => {
  it('preserves listed priority and descending-name lookup with low-to-high contributions', () => {
    const result = resolveExtensions(
      [
        provider('core'),
        provider('a', { views: ['views'], assets: ['assets'] }),
        provider('z', { views: ['views'] }),
        provider('low'),
        provider('high'),
      ],
      ['high', 'low']
    );
    assert.deepEqual(
      result.providers.map(item => item.name),
      ['core', 'a', 'z', 'low', 'high']
    );
    assert.deepEqual(result.views, ['/installed/z/views', '/installed/a/views']);
    assert.deepEqual(result.assets, ['/installed/a/assets']);
  });
  it('resolves replacements and lexical migrations without constructing anything', () => {
    let calls = 0;
    const first = {
      ...makeModule('storage'),
      create: () => {
        calls++;
        throw new Error('discarded core factory');
      },
    };
    const result = resolveExtensions([
      provider('core', {
        modules: [first],
        migrations: [
          {
            name: 'zLater',
            run: async () => {
              calls++;
            },
          },
        ],
      }),
      provider('hook', {
        modules: [{ ...makeModule('storage'), replaces: true }, makeModule('recordTypes', ['storage'])],
        migrations: [
          {
            name: 'aFirst',
            run: async () => {
              calls++;
            },
          },
        ],
      }),
    ]);
    assert.deepEqual(
      result.modules.map(item => item.declaration.name),
      ['storage', 'recordTypes']
    );
    assert.equal(result.modules[0].provider, 'hook');
    assert.deepEqual(
      result.migrations.map(item => item.declaration.name),
      ['aFirst', 'zLater']
    );
    assert.equal(calls, 0);
  });
  it('rejects missing contracts, invalid fields, duplicate entries, invalid replacements and cycles', () => {
    const invalid: ExtensionProvider[] = [
      provider('version', { apiVersion: 2 } as unknown as RedboxExtension),
      provider('duplicate', { modules: [makeModule('same'), makeModule('same')] }),
      provider('missing', { modules: [makeModule('a', ['absent'])] }),
      provider('cycle', { modules: [makeModule('a', ['b']), makeModule('b', ['a'])] }),
      provider('replacement', { modules: [{ ...makeModule('a'), replaces: true }] }),
      provider('traversal', { views: ['../escape'] }),
      provider('configModel', { configModels: [{ name: 'pdfgen', definition: null! }] }),
    ];
    for (const value of invalid) assert.throws(() => resolveExtensions([value]), /Extension /);
    assert.throws(
      () =>
        resolveExtensions([
          provider('core', { modules: [makeModule('a')] }),
          provider('hook', { modules: [makeModule('a')] }),
        ]),
      /requires replaces/
    );
  });
  it('matches repeated trailing slashes like the actual Express router', async () => {
    const router = express();
    router.get('/items/:item//', (_req, res) => res.send('matched'));
    const server = createServer(router);
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    try {
      const address = server.address();
      assert(address && typeof address !== 'string');
      for (const requestPath of ['/items/example', '/items/example/']) {
        const url: string = `http://127.0.0.1:${address.port}${requestPath}`;
        const response: Awaited<ReturnType<typeof fetch>> = await fetch(url);
        assert.equal(response.status, 200);
        assert.equal(await response.text(), 'matched');
        assert.equal((await fetch(url, { method: 'HEAD' })).status, 200);
      }
    } finally {
      await new Promise<void>((resolve, reject) => server.close(error => (error ? reject(error) : resolve())));
    }
  });
  for (const [first, second] of [
    ['/items/*first', '/ITEMS/*second/'],
    ['/items/{*first}', '/items/{*second}'],
    ['/items/:"first-name"', '/items/:"second-name"'],
    ['/items/:α', '/items/:β'],
    ['/items/:first', '/items/:"second"'],
    ['/items/:first', '/ITEMS/:second//'],
    ['//', '///'],
  ])
    it(`rejects equivalent Express 5 paths ${first} and ${second} before constructing handlers`, () => {
      const route = { name: 'first', method: 'get' as const, path: first, handler: 'read', access: 'public' as const };
      assert.throws(
        () =>
          resolveExtensions([
            provider('core', {
              handlers: [
                {
                  name: 'read',
                  create: () => {
                    throw new Error('must stay offline');
                  },
                },
              ],
              routes: [route, { ...route, name: 'second', path: second, access: ['brandActor'] }],
            }),
          ]),
        /collision/
      );
    });

  it('requires explicit named route replacements, unique method/path and access declarations', () => {
    const handler = {
      name: 'read',
      create: () => (_req: Request, res: Response) => {
        res.end();
      },
    };
    const route = {
      name: 'list',
      method: 'get' as const,
      path: '/:brand/items',
      handler: 'read',
      access: 'public' as const,
    };
    const core = provider('core', { handlers: [handler], routes: [route] });
    for (const path of ['/:tenant/items', '/:tenant/ITEMS/'])
      assert.throws(
        () => resolveExtensions([core, provider('collision', { routes: [{ ...route, name: 'other', path }] })]),
        /collision/
      );
    assert.throws(
      () => resolveExtensions([provider('private', { handlers: [handler], routes: [{ ...route, access: [] }] })]),
      /explicit public/
    );
    const result = resolveExtensions([
      core,
      provider('hook', { routes: [{ ...route, replaces: true, access: ['isAdmin'] }] }),
    ]);
    assert.equal(result.routes.length, 1);
    assert.equal(result.routes[0].provider, 'hook');
    assert.throws(() => resolveExtensions([provider('missingHandler', { routes: [route] })]), /missing HTTP handler/);
  });

  it('preserves root, slash-only and long trailing slash matcher identities', () => {
    const suffix = '/'.repeat(100000);
    assert.notEqual(canonicalHttpRoutePath('/'), canonicalHttpRoutePath('//'));
    assert.equal(canonicalHttpRoutePath(suffix), canonicalHttpRoutePath('//'));
    assert.equal(canonicalHttpRoutePath('/items' + suffix), canonicalHttpRoutePath('/items'));
  });

  it('places explicit HEAD policy before GET and protects owned methods', () => {
    const handlers = [{ name: 'read', create: () => () => {} }];
    const get = { name: 'list', method: 'get', path: '/list', handler: 'read', access: 'public' } as const;
    const head = { ...get, method: 'head', name: 'inspect', access: ['admin'] } as const;
    const result = resolveExtensions([provider('a', { handlers, routes: [get] }), provider('b', { routes: [head] })]);
    assert.deepEqual(
      result.routes.map(item => item.declaration),
      [head, get]
    );
    assert.throws(
      () =>
        resolveExtensions(
          [provider('a', { handlers, routes: [get] })],
          [],
          [{ ...get, name: 'reserved', method: 'all' }]
        ),
      /collision/
    );
    assert.throws(
      () =>
        resolveExtensions(
          [provider('a', { handlers, routes: [{ ...get, replaces: true }] })],
          [],
          [{ ...get, method: 'post' }]
        ),
      /retain its method/
    );
    for (const invalid of [{ method: ['get'] }, { access: undefined }, { access: [null] }, { access: new Array(1) }]) {
      const route = { ...get, ...invalid } as unknown as typeof get;
      assert.throws(
        () => resolveExtensions([provider('a', { handlers, routes: [route] })]),
        /invalid route|explicit public/
      );
    }
  });

  it('checks priorities and module prerequisites before creating handlers', () => {
    const handlers = [{ name: 'read', requires: ['privateValue'], create: () => () => {} }];
    const hook = provider('hook', { handlers });
    for (const priority of [['unknown'], [''], [null], 'hook'])
      assert.throws(() => resolveExtensions([hook], priority as string[]), /hookLoadPriority/);
    assert.throws(() => resolveExtensions([hook, hook]), /duplicate provider/);
    for (const invalid of [hook, provider('hook', { modules: [makeModule('a', ['privateValue'])] })])
      assert.throws(
        () => resolveExtensions([invalid]),
        error => error instanceof Error && /missing/.test(error.message) && !error.message.includes('privateValue')
      );
    const modules = [makeModule('consumer', ['privateValue']), makeModule('privateValue')];
    const result = resolveExtensions([provider('core', { modules }), hook]);
    assert.deepEqual(
      result.modules.map(item => item.declaration.name),
      ['privateValue', 'consumer']
    );
  });
});
