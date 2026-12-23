import { repositoryFixtures } from '../helpers/repositoryFixtures';
import { installIdentityRepositoryMock } from '../helpers/identityMock';
let expect: Chai.ExpectStatic;
import('chai').then(mod => (expect = mod.expect));
import sinon from 'sinon';
import { stubCacheEntryRepository } from '../helpers/cacheRepository';
import type { JsonValue } from '../../src/persistence/cache/CacheEntryRepository';
import fs from 'node:fs';
import path from 'node:path';
import { setupServiceTestGlobals, cleanupServiceTestGlobals, createMockSails } from './testHelper';

function buildWoff2(variant = 64): Buffer {
  const name = variant === 64 ? 'regular' : variant === 65 ? 'bold' : 'italic';
  return fs.readFileSync(path.resolve(__dirname, '../../../../test/resources/fonts/test-font-' + name + '.woff2'));
}

interface FakeRow {
  id: string;
  [key: string]: unknown;
}

function matches(row: FakeRow, criteria: Record<string, unknown>): boolean {
  return Object.entries(criteria).every(([key, value]) => (row[key] as unknown) === value);
}

class FakeDisk {
  objects = new Map<string, Buffer>();
  async exists(key: string): Promise<boolean> {
    return this.objects.has(key);
  }
  async getBytes(key: string): Promise<Uint8Array> {
    const bytes = this.objects.get(key);
    if (!bytes) {
      const error = new Error('NoSuchKey') as Error & { code?: string };
      error.code = 'NoSuchKey';
      throw error;
    }
    return bytes;
  }
  async getMetaData(key: string): Promise<{ contentLength: number; etag: string; lastModified: Date }> {
    const bytes = this.objects.get(key);
    if (!bytes) {
      const error = new Error('NoSuchKey') as Error & { code?: string };
      error.code = 'NoSuchKey';
      throw error;
    }
    return { contentLength: bytes.length, etag: 'etag', lastModified: new Date() };
  }
  async put(key: string, contents: Uint8Array): Promise<void> {
    this.objects.set(key, Buffer.from(contents));
  }
  async delete(key: string): Promise<void> {
    this.objects.delete(key);
  }
  async listAll(): Promise<{ paginationToken?: string; objects: Iterable<unknown> }> {
    return { objects: [...this.objects.keys()].map(key => ({ key })), paginationToken: undefined };
  }
}

function brandFixture(overrides: Record<string, unknown> = {}): FakeRow {
  return {
    id: 'brand-1',
    name: 'default',
    variables: { primary: '#112233' },
    css: '',
    hash: '',
    version: 0,
    typeface: null,
    draftTypeface: null,
    draftRevision: 0,
    ...overrides,
  };
}

function historyFixture(version: number, overrides: Record<string, unknown> = {}): FakeRow {
  return {
    id: `history-${version}`,
    branding: 'brand-1',
    version,
    hash: `hash-${version}`,
    css: `css-${version}`,
    variables: { primary: '#112233' },
    typeface: null,
    dateCreated: '2026-01-01T00:00:00.000Z',
    ...overrides,
  };
}

describe('BrandingService lifecycle', function () {
  let disk: FakeDisk;
  let brands: FakeRow[];
  let histories: FakeRow[];
  let cacheRepository: ReturnType<typeof stubCacheEntryRepository>;
  let previews: Map<string, { data?: JsonValue; ts_added: number }>;
  let brandWrites = 0;
  let historyWrites = 0;
  let failNextBrandUpdate = false;
  let updateError: { code?: string; commit?: boolean } | undefined;
  let failNextHistoryCreate: null | 'unique' = null;
  let service: {
    brandings: Array<Record<string, unknown>>;
    hasActiveCustomTypeface(branding: string): boolean;
    getAdminState(branding: string): Promise<Record<string, unknown>>;
    listVersions(branding: string): Promise<Array<Record<string, unknown>>>;
    uploadImage(input: Record<string, unknown>): Promise<any>;
    resetDraft(input: Record<string, unknown>): Promise<any>;
    draftImage(branding: string, kind: string): Promise<any>;
    previewImage(branding: string, portal: string, token: string, kind: string): Promise<any>;
    saveDraft(input: Record<string, unknown>): Promise<Record<string, unknown>>;
    uploadTypefaceFace(input: Record<string, unknown>): Promise<Record<string, unknown>>;
    removeTypefaceFace(input: Record<string, unknown>): Promise<Record<string, unknown>>;
    useDefaultTypography(input: Record<string, unknown>): Promise<Record<string, unknown>>;
    revertTypefaceDraft(input: Record<string, unknown>): Promise<Record<string, unknown>>;
    preview(branding: string, portal: string, expectedDraftRevision?: number): Promise<Record<string, unknown>>;
    previewVersion(input: Record<string, unknown>): Promise<Record<string, unknown>>;
    fetchPreview(token: string): Promise<Record<string, unknown>>;
    publish(
      branding: string,
      portal: string,
      actor: unknown,
      opts?: Record<string, unknown>
    ): Promise<Record<string, unknown>>;
    restore(input: Record<string, unknown>): Promise<Record<string, unknown>>;
    rollback(versionId: string, actor: unknown, opts?: Record<string, unknown>): Promise<Record<string, unknown>>;
  };

  function brandQuery(value: unknown) {
    return {
      populate: () => Promise.resolve(value),
      then: (resolve?: (v: unknown) => unknown, reject?: (e: unknown) => unknown) =>
        Promise.resolve(value).then(resolve, reject),
    };
  }

  beforeEach(function () {
    const identity = installIdentityRepositoryMock();
    sinon.stub(identity, 'list').resolves([]);
    const mockSails = createMockSails({
      config: {
        appPath: '/app',
        http: { rootContext: '' },
        appUrl: 'http://localhost:1500',
        auth: { defaultBrand: 'default', defaultPortal: 'portal' },
        branding: {},
      },
    });
    setupServiceTestGlobals(mockSails);
    disk = new FakeDisk();
    brands = [brandFixture()];
    histories = [];
    previews = new Map();
    brandWrites = 0;
    historyWrites = 0;
    failNextBrandUpdate = false;
    updateError = undefined;
    failNextHistoryCreate = null;
    let historySeq = 100;

    (global as unknown as Record<string, unknown>).StorageManagerService = { primaryDisk: () => disk };
    const logoModule = require('../../src/services/BrandingLogoService');
    (global as any).BrandingLogoService = new logoModule.Services.BrandingLogo();
    const themeCss = require('../../src/services/BrandingThemeCssService');
    (global as unknown as Record<string, unknown>).BrandingThemeCssService = new themeCss.Services.BrandingThemeCss();
    const typeface = require('../../src/services/BrandingTypefaceService');
    (global as unknown as Record<string, unknown>).BrandingTypefaceService = new typeface.Services.BrandingTypeface();
    repositoryFixtures.BrandingConfig = {
      findOne: (criteria: Record<string, unknown>) =>
        brandQuery(structuredClone(brands.find(row => matches(row, criteria)) ?? null)),
      find: () => Promise.resolve(brands.map(row => ({ ...row }))),
      updateOne: (criteria: Record<string, unknown>) => ({
        set: async (patch: Record<string, unknown>) => {
          if (updateError && !updateError.commit) throw Object.assign(new Error('update failed'), updateError);
          if (failNextBrandUpdate) {
            failNextBrandUpdate = false;
            return undefined;
          }
          const row = brands.find(candidate => matches(candidate, criteria));
          if (!row) return undefined;
          Object.assign(row, patch);
          brandWrites += 1;
          if (updateError?.commit) throw Object.assign(new Error('response lost'), updateError);
          return { ...row };
        },
        usingConnection: function () {
          throw new Error('must not attach a transaction connection');
        },
      }),

    };
    repositoryFixtures.BrandingConfigHistory = {
      find: (criteria: Record<string, unknown>) => {
        const rows = histories.filter(row => matches(row, criteria));
        return {
          sort: (spec: string) => {
            const desc = spec.includes('DESC');
            const sorted = [...rows].sort((a, b) =>
              desc ? (b.version as number) - (a.version as number) : (a.version as number) - (b.version as number)
            );
            return Promise.resolve(sorted.map(row => ({ ...row })));
          },
        };
      },
      findOne: (criteria: Record<string, unknown>) =>
        Promise.resolve(histories.find(row => matches(row, criteria)) ?? null),
      updateOne: (criteria: Record<string, unknown>) => ({
        set: async (patch: Record<string, unknown>) => {
          const row = histories.find(row => matches(row, criteria));
          if (row) Object.assign(row, patch);
          return row;
        },
      }),
      create: async (values: Record<string, unknown>) => {
        if (failNextHistoryCreate === 'unique') {
          failNextHistoryCreate = null;
          const error = new Error('E_UNIQUE: duplicate key') as Error & { code?: string };
          error.code = 'E_UNIQUE';
          throw error;
        }
        const key = `${String(values.branding)}:${String(values.version)}`;
        if (histories.some(row => `${String(row.branding)}:${String(row.version)}` === key)) {
          const error = new Error('E_UNIQUE: duplicate key') as Error & { code?: string };
          error.code = 'E_UNIQUE';
          throw error;
        }
        const row: FakeRow = { id: `history-new-${historySeq++}`, dateCreated: new Date().toISOString(), ...values };
        histories.push(row);
        historyWrites += 1;
        return { ...row };
      },
      destroy: async (criteria: Record<string, unknown>) => {
        histories = histories.filter(row => !matches(row, criteria));
        historyWrites += 1;
      },
    };
    cacheRepository = stubCacheEntryRepository();
    cacheRepository.create.callsFake(async values => {
      previews.set(values.name, { data: values.data, ts_added: values.ts_added });
    });
    cacheRepository.findByName.callsFake(async name =>
      previews.has(name)
        ? { id: name, name, ts_added: previews.get(name)!.ts_added, data: previews.get(name)?.data }
        : null
    );
    cacheRepository.deleteById.callsFake(async id => {
      previews.delete(id);
    });
    const { Services } = require('../../src/services/BrandingService');
    service = new Services.Branding();
  });

  afterEach(function () {
    cleanupServiceTestGlobals();
    delete repositoryFixtures.BrandingConfig;
    delete repositoryFixtures.BrandingConfigHistory;
    sinon.restore();
    delete (global as unknown as Record<string, unknown>).BrandingLogoService;
    delete (global as unknown as Record<string, unknown>).BrandingThemeCssService;
    delete (global as unknown as Record<string, unknown>).BrandingTypefaceService;
    delete (global as unknown as Record<string, unknown>).StorageManagerService;
  });

  async function conflictOf(
    promise: Promise<unknown>
  ): Promise<{ code?: string; current?: { version: number; draftRevision: number } }> {
    try {
      await promise;
    } catch (error) {
      return error as { code?: string; current?: { version: number; draftRevision: number } };
    }
    throw new Error('expected conflict');
  }

  function adminStateOf(state: Record<string, unknown>): {
    active: { version: number; typeface: { mode: string; faces: Record<string, unknown> } };
    draft: {
      revision: number;
      variables: Record<string, unknown>;
      typeface: { mode: string; faces: Record<string, unknown> };
      dirty: { colours: boolean; typeface: boolean };
    };
    versions: Array<Record<string, unknown>>;
    healthWarnings: Array<Record<string, unknown>>;
  } {
    return state as unknown as {
      active: { version: number; typeface: { mode: string; faces: Record<string, unknown> } };
      draft: {
        revision: number;
        variables: Record<string, unknown>;
        typeface: { mode: string; faces: Record<string, unknown> };
        dirty: { colours: boolean; typeface: boolean };
      };
      versions: Array<Record<string, unknown>>;
      healthWarnings: Array<Record<string, unknown>>;
    };
  }

  it('isolates both image drafts, previews draft bytes and versions image-only publications and restores', async function () {
    brands[0].logo = {
      storageKey: 'legacy-logo',
      sha256: require('crypto').createHash('sha256').update('live').digest('hex'),
      contentType: 'image/png',
    };
    disk.objects.set('legacy-logo', Buffer.from('live'));
    const initial = (await service.getAdminState('default')) as any;
    expect(initial.active.images.logo).to.deep.equal(brands[0].logo);
    for (const kind of ['logo', 'favicon']) {
      await service.uploadImage({
        branding: 'default',
        kind,
        fileBuffer: Buffer.from('draft-' + kind),
        contentType: 'image/png',
        expectedDraftRevision: kind === 'logo' ? 0 : 1,
      });
    }
    expect(disk.objects.get('legacy-logo')?.toString()).to.equal('live');
    expect((brands[0].logo as any).storageKey).to.equal('legacy-logo');
    expect(brands[0].favicon).to.equal(undefined);
    const state = (await service.getAdminState('default')) as any;
    expect(state.draft.dirty).to.include({ logo: true, favicon: true });
    expect((await service.draftImage('default', 'logo')).buffer.toString()).to.equal('draft-logo');
    expect((service as any)._exportedMethods).to.include('previewImage');
    const preview = (await service.preview('default', 'portal', 2)) as any;
    expect(preview.images.logo).to.equal(`/default/portal/app/branding/draft/images/logo?preview=${preview.token}`);
    await service.fetchPreview(preview.token); // CSS consumption must not consume images.
    expect((await service.previewImage('default', 'portal', preview.token, 'logo')).buffer.toString()).to.equal(
      'draft-logo'
    );
    for (const [brand, portal] of [
      ['other', 'portal'],
      ['default', 'other'],
    ]) {
      try {
        await service.previewImage(brand, portal, preview.token, 'logo');
        throw new Error('expected rejection');
      } catch (error) {
        expect((error as Error).message).to.contain('Preview image not found');
      }
    }
    const first = (await service.publish(
      'default',
      'portal',
      {},
      { expectedVersion: 0, expectedDraftRevision: 2 }
    )) as any;
    expect(first.state.active.images).to.deep.equal(state.draft.images);
    expect(first.state.versions[0].images).to.deep.equal(state.draft.images);
    const firstHash = first.hash;
    await service.uploadImage({
      branding: 'default',
      kind: 'logo',
      fileBuffer: Buffer.from('next'),
      contentType: 'image/png',
      expectedDraftRevision: 3,
    });
    const second = (await service.publish(
      'default',
      'portal',
      {},
      { expectedVersion: 1, expectedDraftRevision: 4 }
    )) as any;
    expect(second.version).to.equal(2); // Same CSS, different logo must publish.
    expect(second.hash).to.equal(firstHash);
    const restored = (await service.restore({
      branding: 'default',
      versionId: first.state.versions[0].id,
      expectedVersion: 2,
      expectedDraftRevision: 5,
    })) as any;
    expect(restored.state.active.images).to.deep.equal(state.draft.images);
    expect(restored.state.draft.dirty.logo).to.equal(false);
    expect(restored.state.versions[0].images).to.deep.equal(state.draft.images);
    const versionPreview = (await service.previewVersion({
      branding: 'default',
      portal: 'portal',
      versionId: first.state.versions[0].id,
    })) as any;
    expect((await service.previewImage('default', 'portal', versionPreview.token, 'logo')).buffer.toString()).to.equal(
      'draft-logo'
    );
    await service.resetDraft({ branding: 'default', expectedVersion: 3, expectedDraftRevision: 6 });
    expect((await service.previewImage('default', 'portal', preview.token, 'logo')).buffer.toString()).to.equal(
      'draft-logo'
    );
    previews.get(`branding-preview-images:${preview.token}`)!.ts_added = 0;
    try {
      await service.previewImage('default', 'portal', preview.token, 'logo');
      throw new Error('expected expiry');
    } catch (error) {
      expect((error as Error).message).to.contain('Preview image expired');
    }
  });

  it('resets every saved draft field atomically, survives a storage partial failure and retries cleanup', async function () {
    await service.publish('default', 'portal', {}, { expectedVersion: 0, expectedDraftRevision: 0 });
    const published = structuredClone(brands[0]);
    await service.uploadTypefaceFace({
      branding: 'default',
      slot: 'regular',
      bytes: buildWoff2(),
      expectedDraftRevision: 1,
    });
    await service.saveDraft({ branding: 'default', variables: { primary: '#abcdef' }, expectedDraftRevision: 2 });
    const staged = await service.uploadImage({
      branding: 'default',
      kind: 'logo',
      fileBuffer: Buffer.from('draft'),
      contentType: 'image/png',
      expectedDraftRevision: 3,
    });
    const key = staged.draft.images.logo.storageKey;
    updateError = {};
    let failure: any;
    try {
      await service.resetDraft({ branding: 'default', expectedVersion: 1, expectedDraftRevision: 4 });
    } catch (error) {
      failure = error;
    }
    expect(failure.message).to.equal('update failed');
    expect(brands[0].variables).to.deep.equal({ primary: '#abcdef' });
    expect((brands[0].draftTypeface as any).mode).to.equal('custom');
    expect((brands[0].draftImages as any).logo.storageKey).to.equal(key);
    expect(disk.objects.has(key)).to.equal(true);
    updateError = undefined;
    const remove = disk.delete.bind(disk);
    disk.delete = async () => {
      throw new Error('storage temporarily unavailable');
    };
    const reset = await service.resetDraft({ branding: 'default', expectedVersion: 1, expectedDraftRevision: 4 });
    expect(reset.draft.variables).to.deep.equal(published.variables);
    expect(reset.draft.typeface.mode).to.equal('default');
    expect(reset.draft.images).to.deep.equal(reset.active.images);
    expect(reset.draft.dirty).to.deep.equal({ colours: false, typeface: false, logo: false, favicon: false });
    expect(brands[0].imageCleanup).to.include(key);
    expect(brands[0].css).to.equal(published.css);
    expect(histories).to.have.lengthOf(1);
    disk.delete = remove;
    await service.resetDraft({ branding: 'default', expectedVersion: 1, expectedDraftRevision: 5 });
    expect(disk.objects.has(key)).to.equal(false);
    expect(brands[0].imageCleanup).to.deep.equal([]);
  });

  it('retries a committed reset after its response is lost without advancing revision again', async function () {
    await service.uploadImage({
      branding: 'default',
      kind: 'logo',
      fileBuffer: Buffer.from('draft'),
      contentType: 'image/png',
      expectedDraftRevision: 0,
    });
    updateError = { commit: true };
    try {
      await service.resetDraft({ branding: 'default', expectedVersion: 0, expectedDraftRevision: 1 });
    } catch (error) {
      expect((error as Error).message).to.equal('response lost');
    }
    expect(brands[0].draftRevision).to.equal(2);
    updateError = undefined;
    const retry = await service.resetDraft({ branding: 'default', expectedVersion: 0, expectedDraftRevision: 1 });
    expect(retry.draft.revision).to.equal(2);
    expect(retry.draft.dirty.logo).to.equal(false);
    expect(disk.objects.size).to.equal(0);
  });

  it('refuses image publication and restore if persisted bytes are missing or corrupt', async function () {
    const staged = await service.uploadImage({
      branding: 'default',
      kind: 'logo',
      fileBuffer: Buffer.from('draft'),
      contentType: 'image/png',
      expectedDraftRevision: 0,
    });
    const key = staged.draft.images.logo.storageKey;
    // Prime the reader cache: publish must still verify persisted bytes freshly.
    await service.draftImage('default', 'logo');
    disk.objects.set(key, Buffer.from('corrupt'));
    let failure: any;
    try {
      await service.publish('default', 'portal', {}, { expectedVersion: 0, expectedDraftRevision: 1 });
    } catch (error) {
      failure = error;
    }
    expect(failure.code).to.equal('branding-invalid');
    expect(histories).to.have.lengthOf(0);
    expect(brands[0].version).to.equal(0);
    disk.objects.set(key, Buffer.from('draft'));
    const published = (await service.publish(
      'default',
      'portal',
      {},
      { expectedVersion: 0, expectedDraftRevision: 1 }
    )) as any;
    disk.objects.delete(key);
    try {
      await service.restore({
        branding: 'default',
        versionId: published.state.versions[0].id,
        expectedVersion: 1,
        expectedDraftRevision: 2,
      });
    } catch (error) {
      failure = error;
    }
    expect(failure.code).to.equal('branding-invalid');
    expect(brands[0].version).to.equal(1);
    expect(histories).to.have.lengthOf(1);
  });

  it('keeps image mutations brand-scoped and rejects stale counters before storing', async function () {
    brands.push(brandFixture({ id: 'brand-2', name: 'other' }));
    const other = structuredClone(brands[1]);
    const failed = await conflictOf(
      service.uploadImage({
        branding: 'default',
        kind: 'logo',
        fileBuffer: Buffer.from('draft'),
        contentType: 'image/png',
        expectedDraftRevision: 4,
      })
    );
    expect(failed.code).to.equal('branding-conflict');
    expect(disk.objects.size).to.equal(0);
    await service.uploadImage({
      branding: 'default',
      kind: 'favicon',
      fileBuffer: Buffer.from('draft'),
      contentType: 'image/png',
      expectedDraftRevision: 0,
    });
    await service.resetDraft({ branding: 'default', expectedVersion: 0, expectedDraftRevision: 1 });
    expect(brands[1]).to.deep.equal(other);
  });

  it('captures existing live images in a legacy active version before promotion', async function () {
    brands[0].version = 1;
    brands[0].logo = { storageKey: 'legacy-logo', contentType: 'image/png' };
    disk.objects.set('legacy-logo', Buffer.from('live'));
    histories.push(historyFixture(1));
    await service.uploadImage({
      branding: 'default',
      kind: 'logo',
      fileBuffer: Buffer.from('draft'),
      contentType: 'image/png',
      expectedDraftRevision: 0,
    });
    await service.publish('default', 'portal', {}, { expectedVersion: 1, expectedDraftRevision: 1 });
    expect((histories[0].images as any).logo.storageKey).to.equal('legacy-logo');
    await service.restore({
      branding: 'default',
      versionId: histories[0].id,
      expectedVersion: 2,
      expectedDraftRevision: 2,
    });
    expect((brands[0].logo as any).storageKey).to.equal('legacy-logo');
  });

  it('increments revision once per colour mutation and rejects stale or missing revisions', async function () {
    const state = adminStateOf(
      await service.saveDraft({ branding: 'default', variables: { primary: '#ffffff' }, expectedDraftRevision: 0 })
    );
    expect(state.draft.revision).to.equal(1);
    expect(state.draft.variables).to.deep.equal({ primary: '#ffffff' });
    const conflict = await conflictOf(
      service.saveDraft({ branding: 'default', variables: { primary: '#000000' }, expectedDraftRevision: 0 })
    );
    expect(conflict.code).to.equal('branding-conflict');
    expect(conflict.current).to.deep.equal({ version: 0, draftRevision: 1 });
    expect(brands[0].variables).to.deep.equal({ primary: '#ffffff' });
    const missing = await conflictOf(service.saveDraft({ branding: 'default', variables: {} }));
    expect(missing.code).to.equal('branding-conflict');
  });

  it('previews and publishes the focus colours and reloads the normalized stored value', async function () {
    const key = 'main-menu-selected-item-background-color';
    const textKey = 'main-menu-selected-item-color';
    const colours = { [key]: '#f1f3f4', [textKey]: '#333333' };
    const declaration = '--rb-main-menu-selected-item-background-color:';
    const legacyPreview = await service.preview('default', 'portal', 0);
    expect((await service.fetchPreview(String(legacyPreview.token))).css).to.contain(`${declaration} #b1101a;`);
    expect((await service.getAdminState('default')).active)
      .to.have.property('variables')
      .that.does.not.have.property(textKey);
    expect(adminStateOf(await service.getAdminState('default')).draft.variables).to.not.have.property(key);

    await service.saveDraft({
      branding: 'default',
      variables: { 'main-menu-selected-item-background-colour': '#F1F3F4', 'main-menu-selected-item-colour': '#333' },
      expectedDraftRevision: 0,
    });
    const preview = await service.preview('default', 'portal', 1);
    const snapshot = await service.fetchPreview(String(preview.token));
    expect(snapshot.css).to.contain(`${declaration} #f1f3f4;`);
    expect(snapshot.css).to.contain('--rb-main-menu-selected-item-color: #333333;');
    await service.publish('default', 'portal', {}, { expectedVersion: 0, expectedDraftRevision: 1 });
    expect(brands[0].css).to.equal(snapshot.css);
    expect(histories[0].variables).to.deep.equal(colours);
    expect(histories[0].css).to.contain(`${declaration} #f1f3f4;`);
    const reloaded = await service.getAdminState('default');
    expect(reloaded.active).to.have.property('variables').that.deep.equals(colours);
    expect(adminStateOf(reloaded).draft.variables).to.deep.equal(colours);
  });

  it('saves, previews, publishes and restores contextual text colours and older drafts', async function () {
    const oldPreview = await service.preview('default', 'portal', 0);
    const oldSnapshot = await service.fetchPreview(String(oldPreview.token));
    expect(oldSnapshot.css).to.not.contain('--bs-btn-color:');
    expect(oldSnapshot.css).to.not.contain('--bs-btn-disabled-');
    await service.publish('default', 'portal', {}, { expectedVersion: 0, expectedDraftRevision: 0 });
    expect(brands[0].css).to.equal(oldSnapshot.css);
    const oldVersion = histories[0].id;
    await service.saveDraft({
      branding: 'default',
      variables: { info: '#003087', 'info-text-colour': '#FFF' },
      expectedDraftRevision: 1,
    });
    expect(brands[0].variables).to.deep.equal({ info: '#003087', 'info-text-color': '#ffffff' });
    const preview = await service.preview('default', 'portal', 2);
    const snapshot = await service.fetchPreview(String(preview.token));
    expect(snapshot.css).to.contain('--rb-info-text-color: #ffffff;');
    for (const state of ['color', 'hover-color', 'active-color', 'disabled-color']) {
      expect(snapshot.css).to.contain(`--bs-btn-${state}: var(--rb-info-text-color);`);
    }
    expect(snapshot.css).to.contain('--bs-btn-disabled-bg: var(--rb-info);');
    expect(snapshot.css).to.contain('--bs-btn-disabled-border-color: var(--rb-info);');
    expect(snapshot.css).to.not.contain('--bs-btn-color: var(--rb-secondary-text-color);');
    await service.publish('default', 'portal', {}, { expectedVersion: 1, expectedDraftRevision: 2 });
    expect(histories[1].variables).to.deep.equal(brands[0].variables);
    expect(brands[0].css).to.contain('--rb-info-text-color: #ffffff;');
    expect(brands[0].css).to.equal(snapshot.css);
    await service.restore({ branding: 'default', versionId: oldVersion, expectedVersion: 2, expectedDraftRevision: 3 });
    expect(brands[0].variables).to.deep.equal({ primary: '#112233' });
    expect(brands[0].css).to.contain('--rb-info-text-color: #000000;');
    expect(brands[0].css).to.equal(oldSnapshot.css);
  });

  it('treats equivalent generated colour CSS as unchanged and aligns the draft', async function () {
    await service.publish('default', 'portal', {}, { expectedVersion: 0, expectedDraftRevision: 0 });
    await service.saveDraft({
      branding: 'default',
      variables: { primary: '#112233', secondary: '#6c757d' },
      expectedDraftRevision: 1,
    });
    const result = await service.publish('default', 'portal', {}, { expectedVersion: 1, expectedDraftRevision: 2 });
    expect(result.idempotent).to.equal(true);
    expect(histories).to.have.lengthOf(1);
    expect(brands[0].variables).to.deep.equal(histories[0].variables);
  });

  it('identical font reupload does not create or prune a publication', async function () {
    const bytes = buildWoff2();
    await service.uploadTypefaceFace({
      branding: 'default',
      slot: 'regular',
      bytes,
      originalFilename: 'first.woff2',
      expectedDraftRevision: 0,
    });
    await service.publish('default', 'portal', {}, { expectedVersion: 0, expectedDraftRevision: 1 });
    await service.uploadTypefaceFace({
      branding: 'default',
      slot: 'regular',
      bytes,
      originalFilename: 'renamed.woff2',
      expectedDraftRevision: 2,
    });
    const result = await service.publish('default', 'portal', {}, { expectedVersion: 1, expectedDraftRevision: 3 });
    expect(result.idempotent).to.equal(true);
    expect(histories).to.have.lengthOf(1);
    expect(brands[0].draftTypeface).to.deep.equal(brands[0].typeface);
  });

  it('does not resurrect removed faces when adding Regular to an empty draft', async function () {
    for (const [revision, slot] of ['regular', 'bold', 'italic'].entries()) {
      await service.uploadTypefaceFace({
        branding: 'default',
        slot,
        bytes: buildWoff2(),
        expectedDraftRevision: revision,
      });
    }
    await service.publish('default', 'portal', {}, { expectedVersion: 0, expectedDraftRevision: 3 });
    for (const [index, slot] of ['bold', 'italic', 'regular'].entries()) {
      await service.removeTypefaceFace({ branding: 'default', slot, expectedDraftRevision: 4 + index });
    }
    const result = adminStateOf(
      await service.uploadTypefaceFace({
        branding: 'default',
        slot: 'regular',
        bytes: buildWoff2(),
        expectedDraftRevision: 7,
      })
    );
    expect(Object.keys(result.draft.typeface.faces)).to.deep.equal(['regular']);
  });

  for (const operation of ['publish', 'restore']) {
    it(`cleans history on certified ${operation} failure but preserves uncertain committed history`, async function () {
      await service.publish('default', 'portal', {}, { expectedVersion: 0, expectedDraftRevision: 0 });
      const versionId = histories[0].id;
      await service.saveDraft({ branding: 'default', variables: { primary: '#ffffff' }, expectedDraftRevision: 1 });
      const attempt = () =>
        operation === 'publish'
          ? service.publish('default', 'portal', {}, { expectedVersion: 1, expectedDraftRevision: 2 })
          : service.restore({ branding: 'default', versionId, expectedVersion: 1, expectedDraftRevision: 2 });
      updateError = { code: 'E_INVALID_VALUES_TO_SET' };
      try {
        await attempt();
        throw new Error('expected failure');
      } catch (error) {
        expect((error as Error).message).to.equal('update failed');
      }
      expect(histories).to.have.lengthOf(1);
      expect(brands[0].version).to.equal(1);
      updateError = { commit: true };
      try {
        await attempt();
        throw new Error('expected failure');
      } catch (error) {
        expect((error as Error).message).to.equal('response lost');
      }
      expect(histories).to.have.lengthOf(2);
      expect(brands[0].version).to.equal(2);
    });
  }

  it('keeps colour and typeface drafts independent', async function () {
    const bytes = buildWoff2();
    await service.uploadTypefaceFace({
      branding: 'default',
      slot: 'regular',
      bytes,
      originalFilename: 'r.woff2',
      expectedDraftRevision: 0,
    });
    const afterColour = adminStateOf(
      await service.saveDraft({ branding: 'default', variables: { primary: '#ffffff' }, expectedDraftRevision: 1 })
    );
    expect(afterColour.draft.typeface.mode).to.equal('custom');
    expect(afterColour.draft.variables).to.deep.equal({ primary: '#ffffff' });
    const afterRevert = adminStateOf(
      await service.revertTypefaceDraft({ branding: 'default', expectedDraftRevision: 2 })
    );
    expect(afterRevert.draft.typeface.mode).to.equal('default');
    expect(afterRevert.draft.variables).to.deep.equal({ primary: '#ffffff' });
  });

  it('holds an incomplete custom draft but refuses to publish it', async function () {
    const bytes = buildWoff2(65);
    const state = adminStateOf(
      await service.uploadTypefaceFace({
        branding: 'default',
        slot: 'bold',
        bytes,
        originalFilename: 'b.woff2',
        expectedDraftRevision: 0,
      })
    );
    expect(state.draft.typeface.mode).to.equal('custom');
    expect(state.draft.typeface.faces.regular).to.equal(undefined);
    try {
      await service.preview('default', 'portal', 1);
      throw new Error('expected preview to fail');
    } catch (error) {
      expect((error as { code?: string }).code).to.equal('branding-invalid');
      expect((error as Error).message).to.contain('cannot be previewed without a Regular face');
    }
    expect(previews.size).to.equal(0);
    try {
      await service.publish('default', 'portal', { id: 'u1' }, { expectedVersion: 0, expectedDraftRevision: 1 });
      throw new Error('expected publish to fail');
    } catch (error) {
      expect((error as Error).message).to.contain('branding-invalid');
    }
    expect(brands[0].version).to.equal(0);
    expect(histories).to.have.lengthOf(0);
  });

  it('publishes Default Typography without faces and is idempotent on repeat', async function () {
    const actor = { id: 'u1', displayName: 'Admin User' };
    const first = await service.publish('default', 'portal', actor, { expectedVersion: 0, expectedDraftRevision: 0 });
    expect(first.version).to.equal(1);
    expect(first.idempotent).to.equal(undefined);
    expect(histories).to.have.lengthOf(1);
    expect(histories[0].actorId).to.equal('u1');
    expect(histories[0].actorDisplayName).to.equal('Admin User');
    const state = adminStateOf(await service.getAdminState('default'));
    expect(state.active.version).to.equal(1);
    expect(state.draft.revision).to.equal(1);
    expect(state.draft.dirty).to.deep.equal({ colours: false, typeface: false, logo: false, favicon: false });
    const second = await service.publish('default', 'portal', actor, { expectedVersion: 1, expectedDraftRevision: 1 });
    expect(second.version).to.equal(1);
    expect(second.idempotent).to.equal(true);
    expect(histories).to.have.lengthOf(1);
  });

  it('publishes a custom typeface and reports health without failing config', async function () {
    const bytes = buildWoff2();
    await service.uploadTypefaceFace({
      branding: 'default',
      slot: 'regular',
      bytes,
      originalFilename: 'r.woff2',
      expectedDraftRevision: 0,
    });
    const published = await service.publish(
      'default',
      'portal',
      { id: 'u1' },
      { expectedVersion: 0, expectedDraftRevision: 1 }
    );
    expect(published.version).to.equal(1);
    const state = adminStateOf(await service.getAdminState('default'));
    expect(state.active.typeface.mode).to.equal('custom');
    expect(state.healthWarnings).to.deep.equal([]);
    expect(state.versions).to.have.lengthOf(1);
    expect(state.versions[0].typeface).to.deep.equal(state.active.typeface);
    // Corrupt the stored bytes: config retrieval still succeeds with a warning.
    const key = `branding-fonts/brand-1/${(state.active.typeface.faces.regular as { sha256: string }).sha256}.woff2`;
    disk.objects.set(key, Buffer.from('tampered'));
    const degraded = adminStateOf(await service.getAdminState('default'));
    expect(degraded.healthWarnings).to.have.lengthOf(1);
    expect(degraded.healthWarnings[0].code).to.equal('face-corrupt');
    // Missing object reports unavailability instead.
    disk.objects.delete(key);
    const missing = adminStateOf(await service.getAdminState('default'));
    expect(missing.healthWarnings[0].code).to.equal('face-unavailable');
    const changedDraft = adminStateOf(
      await service.useDefaultTypography({
        branding: 'default',
        expectedDraftRevision: missing.draft.revision,
      })
    );
    expect(changedDraft.healthWarnings).to.deep.equal(missing.healthWarnings);
  });

  it('includes health warnings when storage becomes unavailable after publish or restore validation', async function () {
    await service.uploadTypefaceFace({
      branding: 'default',
      slot: 'regular',
      bytes: buildWoff2(),
      expectedDraftRevision: 0,
    });
    const stored = new Map(disk.objects);
    const getBytes = disk.getBytes.bind(disk);
    disk.getBytes = async (key: string) => {
      const bytes = await getBytes(key);
      disk.objects.delete(key);
      return bytes;
    };
    const published = await service.publish(
      'default',
      'portal',
      { id: 'u1' },
      {
        expectedVersion: 0,
        expectedDraftRevision: 1,
      }
    );
    const state = adminStateOf(published.state as Record<string, unknown>);
    expect(state.healthWarnings[0].code).to.equal('face-unavailable');
    disk.objects = stored;
    const restored = await service.restore({
      branding: 'default',
      versionId: state.versions[0].id,
      expectedVersion: state.active.version,
      expectedDraftRevision: state.draft.revision,
    });
    expect(adminStateOf(restored.state as Record<string, unknown>).healthWarnings[0].code).to.equal('face-unavailable');
  });

  it('fails publish on integrity errors without mutating active state', async function () {
    const bytes = buildWoff2();
    await service.uploadTypefaceFace({
      branding: 'default',
      slot: 'regular',
      bytes,
      originalFilename: 'r.woff2',
      expectedDraftRevision: 0,
    });
    const key = `branding-fonts/brand-1/${(adminStateOf(await service.getAdminState('default')).draft.typeface.faces.regular as { sha256: string }).sha256}.woff2`;
    disk.objects.delete(key);
    try {
      await service.publish('default', 'portal', { id: 'u1' }, { expectedVersion: 0, expectedDraftRevision: 1 });
      throw new Error('expected publish to fail');
    } catch (error) {
      expect((error as { code?: string }).code).to.equal('typeface-not-found');
    }
    expect(brands[0].version).to.equal(0);
    expect(histories).to.have.lengthOf(0);
  });

  it('binds preview to an exact revision and previews history without mutation', async function () {
    await service.saveDraft({ branding: 'default', variables: { primary: '#ffffff' }, expectedDraftRevision: 0 });
    const preview = await service.preview('default', 'portal', 1);
    expect(preview.revision).to.equal(1);
    const fetched = await service.fetchPreview(preview.token as string);
    expect(fetched.css).to.contain('#ffffff');
    const conflict = await conflictOf(service.preview('default', 'portal', 0));
    expect(conflict.code).to.equal('branding-conflict');
    await service.publish('default', 'portal', { id: 'u1' }, { expectedVersion: 0, expectedDraftRevision: 1 });
    await service.saveDraft({ branding: 'default', variables: { primary: '#000000' }, expectedDraftRevision: 2 });
    const historical = await service.previewVersion({
      branding: 'default',
      portal: 'portal',
      versionId: 'history-new-100',
    });
    const historicalFetched = await service.fetchPreview(historical.token as string);
    expect(historicalFetched.css).to.contain('#ffffff');
    const state = adminStateOf(await service.getAdminState('default'));
    expect(state.draft.variables).to.deep.equal({ primary: '#000000' });
    expect(state.draft.revision).to.equal(3);
  });

  it('restores with same-brand scoping, fresh versions, and aligned drafts', async function () {
    await service.publish(
      'default',
      'portal',
      { id: 'u1', displayName: 'U One' },
      { expectedVersion: 0, expectedDraftRevision: 0 }
    );
    await service.saveDraft({ branding: 'default', variables: { primary: '#000000' }, expectedDraftRevision: 1 });
    await service.publish(
      'default',
      'portal',
      { id: 'u2', displayName: 'U Two' },
      { expectedVersion: 1, expectedDraftRevision: 2 }
    );
    const firstId = histories.find(row => row.version === 1)?.id as string;
    const restored = await service.restore({
      branding: 'default',
      versionId: firstId,
      expectedVersion: 2,
      expectedDraftRevision: 3,
      actor: { id: 'u3', displayName: 'U Three' },
    });
    expect(restored.version).to.equal(3);
    const created = histories.find(row => row.version === 3);
    expect(created?.restoredFromVersion).to.equal(1);
    expect(created?.actorId).to.equal('u3');
    const state = adminStateOf(await service.getAdminState('default'));
    expect(state.active.version).to.equal(3);
    expect(state.draft.revision).to.equal(4);
    expect(state.draft.dirty).to.deep.equal({ colours: false, typeface: false, logo: false, favicon: false });
    // Restoring the currently active snapshot still creates an audited version.
    const activeId = histories.find(row => row.version === 3)?.id as string;
    const repeat = await service.restore({
      branding: 'default',
      versionId: activeId,
      expectedVersion: 3,
      expectedDraftRevision: 4,
      actor: { id: 'u3' },
    });
    expect(repeat.version).to.equal(4);
    // Cross-brand restore is rejected.
    brands.push(brandFixture({ id: 'brand-2', name: 'other' }));
    histories.push(historyFixture(1, { id: 'history-other-1', branding: 'brand-2' }));
    try {
      await service.restore({
        branding: 'default',
        versionId: 'history-other-1',
        expectedVersion: 4,
        expectedDraftRevision: 5,
        actor: {},
      });
      throw new Error('expected restore to fail');
    } catch (error) {
      expect((error as Error).message).to.contain('history-not-found');
    }
    const stale = await conflictOf(
      service.restore({
        branding: 'default',
        versionId: firstId,
        expectedVersion: 0,
        expectedDraftRevision: 5,
        actor: {},
      })
    );
    expect(stale.code).to.equal('branding-conflict');
  });

  it('regenerates restore CSS and rechecks bytes before mutation', async function () {
    const bytes = buildWoff2();
    await service.uploadTypefaceFace({
      branding: 'default',
      slot: 'regular',
      bytes,
      originalFilename: 'r.woff2',
      expectedDraftRevision: 0,
    });
    await service.publish('default', 'portal', { id: 'u1' }, { expectedVersion: 0, expectedDraftRevision: 1 });
    await service.useDefaultTypography({ branding: 'default', expectedDraftRevision: 2 });
    await service.publish('default', 'portal', { id: 'u1' }, { expectedVersion: 1, expectedDraftRevision: 3 });
    const firstId = histories.find(row => row.version === 1)?.id as string;
    const stored = histories.find(row => row.version === 1);
    if (stored) stored.css = 'stale-css';
    const restored = await service.restore({
      branding: 'default',
      versionId: firstId,
      expectedVersion: 2,
      expectedDraftRevision: 4,
      actor: { id: 'u1' },
    });
    expect(restored.version).to.equal(3);
    expect(histories.find(row => row.version === 3)?.css).to.contain('ReDBox Brand Typeface');
    // Delete the underlying bytes: restore must fail before any active mutation.
    const sha = (
      adminStateOf(await service.getAdminState('default')).active.typeface.faces.regular as { sha256: string }
    ).sha256;
    disk.objects.delete(`branding-fonts/brand-1/${sha}.woff2`);
    const otherId = histories.find(row => row.version === 1)?.id as string;
    try {
      await service.restore({
        branding: 'default',
        versionId: otherId,
        expectedVersion: 3,
        expectedDraftRevision: 5,
        actor: { id: 'u1' },
      });
      throw new Error('expected restore to fail');
    } catch (error) {
      expect((error as { code?: string }).code).to.equal('typeface-not-found');
    }
    expect(brands[0].version).to.equal(3);
  });

  it('prunes to the newest three versions', async function () {
    const colours = ['#111111', '#222222', '#333333', '#444444'];
    let version = 0;
    let revision = 0;
    for (const colour of colours) {
      await service.saveDraft({ branding: 'default', variables: { primary: colour }, expectedDraftRevision: revision });
      revision += 1;
      const published = await service.publish(
        'default',
        'portal',
        { id: 'u1' },
        { expectedVersion: version, expectedDraftRevision: revision }
      );
      version = published.version as number;
      revision += 1;
    }
    expect(version).to.equal(4);
    expect(histories.map(row => row.version).sort()).to.deep.equal([2, 3, 4]);
    expect((await service.listVersions('default')).map(entry => entry.version)).to.deep.equal([4, 3, 2]);
  });

  it('maps version-allocation conflicts to 409 without attempting transactions', async function () {
    await service.publish('default', 'portal', { id: 'u1' }, { expectedVersion: 0, expectedDraftRevision: 0 });
    await service.saveDraft({ branding: 'default', variables: { primary: '#ffffff' }, expectedDraftRevision: 1 });
    // A concurrent publisher wins the next version: the duplicate insert maps to 409.
    histories.push(historyFixture(2, { id: 'history-racing-2' }));
    failNextHistoryCreate = 'unique';
    const conflict = await conflictOf(
      service.publish('default', 'portal', { id: 'u1' }, { expectedVersion: 1, expectedDraftRevision: 2 })
    );
    expect(conflict.code).to.equal('branding-conflict');
    expect(brands[0].version).to.equal(1);
    await service.saveDraft({ branding: 'default', variables: { primary: '#ffffff' }, expectedDraftRevision: 2 });
    const published = await service.publish(
      'default',
      'portal',
      { id: 'u1' },
      { expectedVersion: 1, expectedDraftRevision: 3 }
    );
    expect(published.version).to.equal(3);
    await service.saveDraft({ branding: 'default', variables: { primary: '#000000' }, expectedDraftRevision: 4 });
    const fallback = await service.publish(
      'default',
      'portal',
      { id: 'u1' },
      { expectedVersion: 3, expectedDraftRevision: 5 }
    );
    expect(fallback.version).to.equal(4);
  });

  it('cleans up history after a definite failure without a transaction', async function () {
    await service.publish('default', 'portal', { id: 'u1' }, { expectedVersion: 0, expectedDraftRevision: 0 });
    await service.saveDraft({ branding: 'default', variables: { primary: '#ffffff' }, expectedDraftRevision: 1 });
    failNextBrandUpdate = true;
    const conflict = await conflictOf(
      service.publish('default', 'portal', { id: 'u1' }, { expectedVersion: 1, expectedDraftRevision: 2 })
    );
    expect(conflict.code).to.equal('branding-conflict');
    expect(brands[0].version).to.equal(1);
    expect(histories.map(row => row.version).sort()).to.deep.equal([1]);
  });

  it('heals public cached CSS and version on retry after a committed write loses its response', async function () {
    service.brandings = structuredClone(brands);
    await service.publish('default', 'portal', {}, { expectedVersion: 0, expectedDraftRevision: 0 });
    await service.saveDraft({ branding: 'default', variables: { primary: '#ffffff' }, expectedDraftRevision: 1 });
    await service.publish('default', 'portal', {}, { expectedVersion: 1, expectedDraftRevision: 2 });
    await service.saveDraft({ branding: 'default', variables: { primary: '#000000' }, expectedDraftRevision: 3 });
    await service.publish('default', 'portal', {}, { expectedVersion: 2, expectedDraftRevision: 4 });
    await service.saveDraft({ branding: 'default', variables: { primary: '#ff0000' }, expectedDraftRevision: 5 });
    await service.uploadTypefaceFace({
      branding: 'default',
      slot: 'regular',
      bytes: buildWoff2(),
      expectedDraftRevision: 6,
    });
    updateError = { commit: true };
    try {
      await service.publish('default', 'portal', {}, { expectedVersion: 3, expectedDraftRevision: 7 });
    } catch (error) {
      expect((error as Error).message).to.equal('response lost');
    }
    expect(brands[0].version).to.equal(4);
    expect(service.brandings[0].version).to.equal(3);
    expect(service.hasActiveCustomTypeface('default')).to.equal(false);
    updateError = undefined;
    const state = adminStateOf(await service.getAdminState('default'));
    const retry = await service.publish(
      'default',
      'portal',
      {},
      { expectedVersion: state.active.version, expectedDraftRevision: state.draft.revision }
    );
    expect(retry.idempotent).to.equal(true);
    expect(service.brandings[0].version).to.equal(4);
    expect(service.hasActiveCustomTypeface('default')).to.equal(true);
    expect(service.brandings[0].hash).to.equal(brands[0].hash);
    expect(service.brandings[0].css).to.equal(brands[0].css);
    expect(service.brandings[0].css).to.contain('--rb-primary: #ff0000');
    expect(histories).to.have.lengthOf(3);
    expect(histories.map(row => row.version).sort()).to.deep.equal([2, 3, 4]);
  });

  it('does not let an ambiguous publication consume a retained history slot on retry', async function () {
    await service.publish('default', 'portal', {}, { expectedVersion: 0, expectedDraftRevision: 0 });
    await service.saveDraft({ branding: 'default', variables: { primary: '#ffffff' }, expectedDraftRevision: 1 });
    await service.publish('default', 'portal', {}, { expectedVersion: 1, expectedDraftRevision: 2 });
    await service.saveDraft({ branding: 'default', variables: { primary: '#000000' }, expectedDraftRevision: 3 });
    await service.publish('default', 'portal', {}, { expectedVersion: 2, expectedDraftRevision: 4 });
    await service.saveDraft({ branding: 'default', variables: { primary: '#ff0000' }, expectedDraftRevision: 5 });

    updateError = {};
    try {
      await service.publish('default', 'portal', {}, { expectedVersion: 3, expectedDraftRevision: 6 });
      throw new Error('expected ambiguous failure');
    } catch (error) {
      expect((error as Error).message).to.equal('update failed');
    }
    expect(brands[0].version).to.equal(3);
    expect(histories.map(row => row.version).sort()).to.deep.equal([1, 2, 3, 4]);

    updateError = undefined;
    const retry = await service.publish('default', 'portal', {}, { expectedVersion: 3, expectedDraftRevision: 6 });
    expect(retry.version).to.equal(5);
    expect(histories.map(row => row.version).sort()).to.deep.equal([2, 3, 5]);
  });

  it('refreshes the cache only after a committed active change', async function () {
    service.brandings = [{ ...brands[0] }];
    await service.publish('default', 'portal', { id: 'u1' }, { expectedVersion: 0, expectedDraftRevision: 0 });
    expect((service.brandings[0] as { version?: number }).version).to.equal(1);
    await service.saveDraft({ branding: 'default', variables: { primary: '#ffffff' }, expectedDraftRevision: 1 });
    failNextBrandUpdate = true;
    await conflictOf(
      service.publish('default', 'portal', { id: 'u1' }, { expectedVersion: 1, expectedDraftRevision: 2 })
    );
    expect((service.brandings[0] as { version?: number }).version).to.equal(1);
  });

  it('keeps rollback as a restore-semantics alias', async function () {
    await service.publish('default', 'portal', { id: 'u1' }, { expectedVersion: 0, expectedDraftRevision: 0 });
    const firstId = histories.find(row => row.version === 1)?.id as string;
    const rolled = await service.rollback(
      firstId,
      { id: 'u9' },
      { branding: 'default', expectedVersion: 1, expectedDraftRevision: 1 }
    );
    expect(rolled.version).to.equal(2);
    expect(histories.find(row => row.version === 2)?.restoredFromVersion).to.equal(1);
  });

  it('supports face removal, default switch, and slot validation', async function () {
    const bytes = buildWoff2();
    await service.uploadTypefaceFace({
      branding: 'default',
      slot: 'regular',
      bytes,
      originalFilename: 'r.woff2',
      expectedDraftRevision: 0,
    });
    try {
      await service.uploadTypefaceFace({ branding: 'default', slot: 'medium', bytes, expectedDraftRevision: 1 });
      throw new Error('expected upload to fail');
    } catch (error) {
      expect((error as Error).message).to.contain('branding-invalid');
    }
    const removed = adminStateOf(
      await service.removeTypefaceFace({ branding: 'default', slot: 'regular', expectedDraftRevision: 1 })
    );
    expect(removed.draft.typeface.mode).to.equal('default');
    try {
      await service.removeTypefaceFace({ branding: 'default', slot: 'regular', expectedDraftRevision: 2 });
      throw new Error('expected remove to fail');
    } catch (error) {
      expect((error as Error).message).to.contain('branding-face-not-found');
    }
    await service.uploadTypefaceFace({
      branding: 'default',
      slot: 'regular',
      bytes,
      originalFilename: 'r.woff2',
      expectedDraftRevision: 2,
    });
    const defaulted = adminStateOf(
      await service.useDefaultTypography({ branding: 'default', expectedDraftRevision: 3 })
    );
    expect(defaulted.draft.typeface.mode).to.equal('default');
    expect(defaulted.draft.revision).to.equal(4);
  });
  it('awaits both draft and retained-version preview writes and propagates their failures', async function () {
    const failure = new Error('synthetic preview write failure');
    await service.saveDraft({ branding: 'default', variables: { primary: '#ffffff' }, expectedDraftRevision: 0 });
    await service.publish('default', 'portal', null, { expectedVersion: 0, expectedDraftRevision: 1 });
    const versionId = histories[0].id;
    for (const createPreview of [
      () => service.preview('default', 'portal', Number(brands[0].draftRevision)),
      () => service.previewVersion({ branding: 'default', portal: 'portal', versionId }),
    ]) {
      let rejectWrite!: (error: Error) => void;
      cacheRepository.create.returns(
        new Promise<void>((_resolve, reject) => {
          rejectWrite = reject;
        })
      );
      let finished = false;
      const result = createPreview().finally(() => {
        finished = true;
      });
      await new Promise<void>(resolve => setImmediate(resolve));
      expect(finished).to.equal(false);
      rejectWrite(failure);
      try {
        await result;
        throw new Error('Expected preview failure');
      } catch (error) {
        expect(error).to.equal(failure);
      }
    }
  });
});
