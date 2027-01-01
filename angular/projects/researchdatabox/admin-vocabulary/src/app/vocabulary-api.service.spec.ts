import { APP_BASE_HREF } from '@angular/common';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import {
  ConfigService,
  getStubConfigService,
  LoggerService,
  RB_HTTP_INTERCEPTOR_AUTH_CSRF,
  UtilityService,
} from '@researchdatabox/portal-ng-common';
import { VocabularyApiService, VocabularyDetail } from './vocabulary-api.service';

describe('VocabularyApiService', () => {
  let api: VocabularyApiService;
  let http: HttpTestingController;

  beforeEach(async () => {
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        VocabularyApiService,
        LoggerService,
        UtilityService,
        { provide: APP_BASE_HREF, useValue: '/context' },
        { provide: ConfigService, useValue: getStubConfigService() },
      ],
    });
    api = await TestBed.inject(VocabularyApiService).waitForInit();
    http = TestBed.inject(HttpTestingController);
  });

  afterEach(() => http.verify());

  const url = '/context/default/rdmp/api/vocabulary';
  const vocabulary: VocabularyDetail = { name: 'Fields', source: 'local', type: 'tree' };
  const records = [{ ...vocabulary, id: 'v1', slug: 'fields' }];
  const meta = { total: 21, limit: 10, offset: 20 };

  it('trims filters and uses the server start and total for a partial final page', async () => {
    const pending = api.list({ q: ' Fields ', type: 'tree', source: 'local', limit: 10, offset: 30, sort: ' name ' });
    const req = http.expectOne(request => request.method === 'GET' && request.url === url);
    const params = req.request.params;
    expect(Object.fromEntries(params.keys().map(key => [key, params.get(key)]))).toEqual({
      q: 'Fields',
      type: 'tree',
      source: 'local',
      limit: '10',
      offset: '30',
      sort: 'name',
    });
    req.flush({ data: { records, summary: { start: 20, numFound: 21 } } });
    await expectAsync(pending).toBeResolvedTo({ data: records, meta });
  });

  it('omits blank filters, retaining the requested offset without a summary', async () => {
    const pending = api.list({ q: ' ', sort: ' ', offset: 5 });
    http.expectOne(url + '?offset=5').flush({ records });
    await expectAsync(pending).toBeResolvedTo({ data: records, meta: { total: 1, limit: 1, offset: 5 } });
  });

  for (const wrapped of [true, false]) {
    const format = wrapped ? 'wrapped' : 'direct';
    const envelope = (page: object) => (wrapped ? { data: page } : page);

    it('preserves ' + format + ' page metadata', async () => {
      const pending = api.list();
      http.expectOne(url).flush(envelope({ data: records, meta }));
      await expectAsync(pending).toBeResolvedTo({ data: records, meta });
    });

    it('infers the page size of a ' + format + ' legacy list', async () => {
      const pending = api.list();
      http.expectOne(url).flush(envelope({ data: records }));
      await expectAsync(pending).toBeResolvedTo({ data: records, meta: { total: 1, limit: 1, offset: 0 } });
    });
  }

  it('reports malformed results instead of presenting an empty catalogue', async () => {
    const pending = api.list();
    http.expectOne(url).flush({ records: 'invalid' });
    await expectAsync(pending).toBeRejectedWithError(/Unexpected response.*vocabulary.*invalid/);
  });

  it('creates and fetches a vocabulary with its entries', async () => {
    const create = api.create(vocabulary);
    const req = http.expectOne({ method: 'POST', url });
    expect(req.request.context.get(RB_HTTP_INTERCEPTOR_AUTH_CSRF)).toBe('testCsrfValue');
    expect(req.request.body).toEqual(vocabulary);
    req.flush({ data: records[0] });
    const created = await create;
    expect(created).toEqual(records[0]);

    const detail = { vocabulary: created, entries: [{ label: 'Physics', value: '01' }] };
    const get = api.get(created.id!);
    http.expectOne({ method: 'GET', url: url + '/v1' }).flush(detail);
    await expectAsync(get).toBeResolvedTo(detail);
  });

  it('sends only edited fields and accepts an empty delete response', async () => {
    const update = api.update('v1', { name: 'Renamed' });
    const req = http.expectOne({ method: 'PUT', url: url + '/v1' });
    expect(req.request.body).toEqual({ name: 'Renamed' });
    req.flush({ ...vocabulary, name: 'Renamed' });
    expect((await update).name).toBe('Renamed');

    const remove = api.delete('v1');
    http.expectOne({ method: 'DELETE', url: url + '/v1' }).flush(null, { status: 204, statusText: 'No Content' });
    await expectAsync(remove).toBeResolved();
  });

  it('imports the selected RVA version and syncs the local id to a newer version', async () => {
    const imported = api.importRva('rva1', 'v2');
    const req = http.expectOne({ method: 'POST', url: url + '/import' });
    expect(req.request.body).toEqual({ rvaId: 'rva1', versionId: 'v2' });
    req.flush({ data: { ...vocabulary, source: 'rva', id: 'local1' } });

    const sync = api.sync((await imported).id!, 'v3');
    const syncReq = http.expectOne({ method: 'POST', url: url + '/local1/sync' });
    expect(syncReq.request.body).toEqual({ versionId: 'v3' });
    const result = { created: 1, updated: 2, skipped: 3, lastSyncedAt: '2026-01-01' };
    syncReq.flush({ data: result });
    await expectAsync(sync).toBeResolvedTo(result);
  });
});
