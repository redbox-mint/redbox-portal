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
import { FigshareVocabularyApiService } from './figshare-vocabulary-api.service';

describe('FigshareVocabularyApiService', () => {
  let api: FigshareVocabularyApiService;
  let http: HttpTestingController;

  beforeEach(async () => {
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        FigshareVocabularyApiService,
        LoggerService,
        UtilityService,
        { provide: APP_BASE_HREF, useValue: '/context' },
        { provide: ConfigService, useValue: getStubConfigService() },
      ],
    });
    api = await TestBed.inject(FigshareVocabularyApiService).waitForInit();
    http = TestBed.inject(HttpTestingController);
  });

  afterEach(() => http.verify());

  const root = '/context/default/rdmp/api';
  const catalogues = root + '/figshare-vocabularies';
  const source = catalogues + '/sources/s%2F1';
  const crosswalks = root + '/figshare-crosswalks';
  const crosswalk = crosswalks + '/x%231';

  function get(url: string, params: Record<string, string> = {}) {
    const req = http.expectOne(request => request.url === url && request.method === 'GET');
    expect(req.request.params.keys().sort()).toEqual(Object.keys(params).sort());
    for (const [key, value] of Object.entries(params)) {
      expect(req.request.params.get(key)).withContext(key).toBe(value);
    }
    return req;
  }

  function write(method: string, url: string, body: object | null) {
    const req = http.expectOne({ method, url });
    expect(req.request.body).toEqual(body);
    expect(req.request.context.get(RB_HTTP_INTERCEPTOR_AUTH_CSRF)).toBe('testCsrfValue');
    return req;
  }

  it('discovers account taxonomies and keeps the source catalogue total across pages', async () => {
    const discovery = api.discoverTaxonomies('account');
    get(catalogues + '/catalogues', { scope: 'account' }).flush({ data: null });
    expect(await discovery).toEqual([]);

    const list = api.listSources('account', { offset: 0, limit: 1 });
    get(catalogues + '/sources', { scope: 'account', offset: '0', limit: '1' }).flush({
      data: { records: [{ id: 's/1' }], summary: { numFound: 12 } },
    });
    const page = await list;
    expect(page.total).toBe(12);
    expect(page.records[0].id).toBe('s/1');
  });

  it('sends the source revision with schedule edits and scopes history by the original id', async () => {
    const draft = {
      expectedRevision: 3,
      displayName: 'Fields',
      scope: 'public',
      archived: false,
      syncSchedule: 'daily',
    };
    const update = api.updateSource('s/1', draft);
    write('PUT', source, draft).flush({ data: { settingsRevision: 4 } });
    expect((await update).settingsRevision).toBe(4);

    const history = api.listSyncRuns('s/1');
    get(catalogues + '/sync-runs', { sourceId: 's/1' }).flush({ records: [{ id: 'r1' }] });
    expect((await history).total).toBe(1);
  });

  it('excludes external mirrors from local targets and returns the new clone and crosswalk ids', async () => {
    const targets = api.listLocalVocabularies();
    get(root + '/vocabulary', { limit: '200' }).flush({
      records: [{ source: 'external' }, { source: 'rva' }, { source: 'local' }],
    });
    expect((await targets).map(target => target.source)).toEqual(['rva', 'local']);

    const clone = api.cloneSource('s/1', { name: 'Copy' });
    const result = { localVocabularyId: 'v1', crosswalkId: 'x#1', entries: 6 };
    write('POST', source + '/clone', { name: 'Copy' }).flush({ data: result });
    await expectAsync(clone).toBeResolvedTo(result);
  });

  it('creates an import preview and applies only approved proposals against the reviewed hash', async () => {
    const input = { scope: 'public' as const, taxonomyId: 't1', localVocabularyId: 'v1' };
    const preview = api.createPreview(input);
    write('POST', catalogues + '/previews', input).flush({ data: { runId: 'r/1' } });
    const runId = (await preview).runId;
    const url = catalogues + '/previews/r%2F1';
    const page = api.getPreview(runId, { view: 'proposals', historicalOnly: false, q: '', offset: 0 });
    get(url, { view: 'proposals', historicalOnly: 'false', offset: '0' }).flush({ remoteHash: 'version' });
    const apply = api.applyPreview(runId, { remoteHash: (await page).remoteHash, approvedProposalIds: ['p1'] });
    write('POST', url + '/apply', { remoteHash: 'version', approvedProposalIds: ['p1'] }).flush({
      data: { state: 'applied' },
    });
    expect((await apply).state).toBe('applied');
  });

  it('targets the specified source and crosswalk when previewing a resync', async () => {
    const pending = api.createSourcePreview('s/1', { crosswalkId: 'x#1' });
    write('POST', source + '/preview', { crosswalkId: 'x#1' }).flush({ data: { runId: 'r1' } });
    expect((await pending).runId).toBe('r1');
  });

  it('requests unmapped terms and selectable categories without blank or inactive filters', async () => {
    const terms = api.listCrosswalkLocalEntries('x#1', { mapped: 'unmapped', revision: 3, q: '' });
    get(crosswalk + '/local-entries', { mapped: 'unmapped', revision: '3' }).flush({ records: [{ id: 'e1' }] });
    expect((await terms).records[0].id).toBe('e1');

    const categories = api.listSourceCategories('s/1', { q: 'Law', selectableOnly: true, includeHistorical: false });
    get(source + '/categories', { q: 'Law', selectableOnly: 'true' }).flush({ data: {} });
    expect(await categories).toEqual({ records: [], total: 0 });
  });

  it('loads a filtered crosswalk and its working revision before editing mappings', async () => {
    const list = api.listCrosswalks({ status: 'draft', sourceId: '' });
    get(crosswalks, { status: 'draft' }).flush({ records: [{ id: 'x#1' }] });
    const detail = api.getCrosswalk((await list).records[0].id);
    get(crosswalk).flush({ data: { workingRevision: 3 } });
    const mappings = api.listMappings('x#1', { revision: (await detail).workingRevision, q: 'Math' });
    get(crosswalk + '/mappings', { revision: '3', q: 'Math' }).flush({ records: [{ id: 'm1' }] });
    expect((await mappings).records[0].id).toBe('m1');
  });

  it('approves the revision returned after a mapping edit', async () => {
    const changes = [{ op: 'add' as const, localEntryId: 'e1', figshareCategoryId: 'c1' }];
    const save = api.saveMappings('x#1', { revision: 3, changes });
    write('PUT', crosswalk + '/mappings', { revision: 3, changes }).flush({ data: { workingRevision: 4 } });
    const approve = api.approveCrosswalk('x#1', (await save).workingRevision);
    write('POST', crosswalk + '/approve', { revision: 4 }).flush({ data: { approvedRevision: 4 } });
    expect((await approve).approvedRevision).toBe(4);
  });

  it('treats absent usage as an empty list and accepts a no-content deletion', async () => {
    const usage = api.getCrosswalkUsage('x#1');
    get(crosswalk + '/usage').flush({ data: null });
    expect(await usage).toEqual([]);
    const remove = api.deleteCrosswalk('x#1');
    write('DELETE', crosswalk, null).flush(null, { status: 204, statusText: 'No Content' });
    await expectAsync(remove).toBeResolved();
  });
});
