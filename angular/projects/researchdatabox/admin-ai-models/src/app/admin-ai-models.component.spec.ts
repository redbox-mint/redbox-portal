import { provideZonelessChangeDetection } from '@angular/core';
import { By } from '@angular/platform-browser';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { Subject } from 'rxjs';
import english from '../../../../../../language-defaults/en/translation.json';
import { TranslationService } from '@researchdatabox/portal-ng-common';
import { AdminAiModelsComponent } from './admin-ai-models.component';
import { ModelApiError, ModelApiService } from './model-api.service';
import { ProviderCardComponent } from './provider-card.component';
import { clone, modelDraft } from './model-settings';
import { model, overview } from './test-fixtures';

describe('AI models overview and editors', () => {
  let fixture: ComponentFixture<AdminAiModelsComponent>;
  let component: AdminAiModelsComponent;
  let api: jasmine.SpyObj<ModelApiService>;
  let originalUrl: string;
  const changes = new Subject<void>();
  const t = (key: string, options?: Record<string, string | number | boolean> | string): string => {
    const value = typeof options === 'string' ? options : (english as Record<string, string>)[key] || key;
    return value.replace(/{{(\w+)}}/g, (_, name) => String(typeof options === 'object' ? (options?.[name] ?? '') : ''));
  };
  beforeEach(async () => {
    originalUrl = location.pathname + location.search + location.hash;
    history.replaceState(null, '', location.pathname);
    api = jasmine.createSpyObj<ModelApiService>('api', [
      'waitForInit',
      'overview',
      'saveConnection',
      'testConnection',
      'createModel',
      'saveModel',
      'version',
      'publish',
      'retire',
      'tryPrompt',
      'deleteConnection',
      'discardDraft',
      'deleteModel',
    ]);
    api.brandingAndPortalUrl = '/brand/portal';
    api.waitForInit.and.resolveTo(api);
    api.overview.and.callFake(async () => clone(overview));
    api.saveModel.and.callFake(async (_id, body) => ({ ...clone(model), ...modelDraft(body) }));
    api.createModel.and.callFake(async body => ({ ...clone(model), ...body, version: 1 }));
    api.version.and.resolveTo({ ...clone(model), id: 'model-v3', version: 3 });
    api.publish.and.resolveTo({ ...clone(model), status: 'published' });
    api.retire.and.resolveTo({ ...clone(model), status: 'retired' });
    api.testConnection.and.resolveTo({
      ok: true,
      secretConfigured: true,
      checkedAt: '2026-11-17T00:00:00Z',
      capabilities: {},
      latencyMs: 15,
    });
    api.tryPrompt.and.resolveTo({
      output: '<img src=x onerror=alert(1)>',
      requestedModel: model.modelId,
      latencyMs: 15,
    });
    api.deleteModel.and.resolveTo({ deleted: true, uses: [] });
    api.deleteConnection.and.resolveTo({ deleted: true, uses: [] });
    api.discardDraft.and.resolveTo({ deleted: true, uses: [] });
    await TestBed.configureTestingModule({
      imports: [AdminAiModelsComponent],
      providers: [
        {
          provide: TranslationService,
          useValue: {
            t,
            waitForInit: async () => undefined,
            isInitializing: () => false,
            translationChanges$: changes,
          },
        },
      ],
    })
      .overrideComponent(AdminAiModelsComponent, { set: { providers: [{ provide: ModelApiService, useValue: api }] } })
      .compileComponents();
    fixture = TestBed.createComponent(AdminAiModelsComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
    await component.waitForInit();
    await fixture.whenStable();
    fixture.detectChanges();
  });
  afterEach(() => {
    fixture.destroy();
    history.replaceState(null, '', originalUrl);
  });
  const query = <T extends HTMLElement = HTMLElement>(selector: string): T =>
    fixture.nativeElement.querySelector(selector);
  const text = (): string => fixture.nativeElement.textContent;
  const open = (): void => {
    component.openModel(model.key);
    fixture.detectChanges();
  };
  const provider = (): ProviderCardComponent =>
    fixture.debugElement.query(By.directive(ProviderCardComponent)).componentInstance;

  it('switches between overview and model using the hash without fetching again', () => {
    expect(query('#ai-providers')).toBeTruthy();
    open();
    expect(location.hash).toContain('model=rdmp');
    component.openOverview();
    fixture.detectChanges();
    expect(query('#ai-providers')).toBeTruthy();
    expect(api.overview).toHaveBeenCalledTimes(1);
    expect(fixture.nativeElement.querySelectorAll('h1')).toHaveSize(1);
  });
  it('recovers from a failed load and reopens the linked version', async () => {
    history.replaceState(null, '', component.hash(model.key, 1));
    api.overview.and.rejectWith(new Error('offline'));
    await component.retryLoad();
    expect(component.loading).toBeFalse();
    expect(component.error).toBe('ai-models-provider-error-generation-provider-unavailable');
    api.overview.and.resolveTo(clone(overview));
    await component.retryLoad();
    expect(component.error).toBe('');
    expect(component.selected?.version).toBe(1);
  });
  it('rejects stale version and new-model links when no provider is enabled', () => {
    history.replaceState(null, '', component.hash(model.key, 99));
    component.onHashChange();
    expect(component.error).toBe('ai-models-provider-error-generation-action-not-available');
    component.overview!.connections.forEach(connection => (connection.enabled = false));
    history.replaceState(null, '', '#new=1');
    component.onHashChange();
    expect(component.error).toBe('ai-models-no-enabled-connection');
    expect(component.editor).toBeFalse();
  });
  it('moves between sections without losing local edits or asking to discard them', async () => {
    open();
    component.modelName('Local');
    const confirm = spyOn(window, 'confirm');
    const focus = spyOn(query('#ai-prompt'), 'focus');
    component.testModel();
    expect(location.hash).toBe('#model=rdmp&section=try');
    await new Promise(requestAnimationFrame);
    expect(focus).toHaveBeenCalled();
    history.replaceState(null, '', component.sectionHref('routing'));
    component.onHashChange();
    expect(component.activeSection).toBe('routing');
    expect(component.draft!.name).toBe('Local');
    expect(confirm).not.toHaveBeenCalled();
  });
  it('highlights the last section scrolled past the header', async () => {
    open();
    for (const section of component.rail) {
      const top = ['model', 'response'].includes(section.id) ? 100 : 400;
      spyOn(query('#ai-' + section.id), 'getBoundingClientRect').and.returnValue(new DOMRect(0, top));
    }
    component.onScroll();
    await new Promise(requestAnimationFrame);
    expect(component.activeSection).toBe('response');
  });
  it('prompts once for accepted external navigation and leaves modified clicks alone', () => {
    open();
    component.modelName('Local');
    const confirm = spyOn(window, 'confirm').and.returnValues(false, true);
    const click = (ctrlKey = false) => {
      const event = new MouseEvent('click', { cancelable: true, ctrlKey });
      spyOnProperty(event, 'target').and.returnValue(query('.rb-admin-crumbs a'));
      component.guardLink(event);
      return event.defaultPrevented;
    };
    expect(click(true)).toBeFalse();
    expect(click()).toBeTrue();
    expect(click()).toBeFalse();
    const unload = new Event('beforeunload', { cancelable: true }) as BeforeUnloadEvent;
    component.beforeUnload(unload);
    expect(unload.defaultPrevented).toBeFalse();
    expect(confirm).toHaveBeenCalledTimes(2);
  });
  it('guides first-time setup and has no overview save bar or section rail', () => {
    component.overview!.connections = [];
    component.overview!.models = [];
    component.providers = [];
    fixture.detectChanges();
    expect(text()).toContain('Add a provider first');
    expect(query<HTMLButtonElement>('header button.btn-primary').disabled).toBeTrue();
    expect(query('.rb-admin-save-bar')).toBeNull();
    expect(query('.rb-admin-section-rail')).toBeNull();
    component.newModel();
    expect(component.editor).toBeFalse();
  });
  it('renders disabled generation without configuration forms', () => {
    component.overview!.enabled = false;
    fixture.detectChanges();
    expect(text()).toContain('AI-assisted drafting is turned off');
    expect(query('#ai-providers')).toBeNull();
  });
  it('opens the dedicated provider editor with installed types and a generated key', () => {
    component.addProvider();
    fixture.detectChanges();
    expect(location.hash).toBe('#provider=new');
    expect(query('ai-provider-card').querySelectorAll('input[type=radio]')).toHaveSize(3);
    provider().changeName('My provider');
    fixture.detectChanges();
    expect(component.activeProvider!.draft.key).toBe('my-provider');
    expect(query('.rb-admin-save-bar')).toBeTruthy();
    expect(query('#ai-models')).toBeNull();
  });
  it('keeps saved keys hidden, supports replacement and preserves the reference', () => {
    component.openProvider('connection-or');
    fixture.detectChanges();
    const card = provider();
    expect(query<HTMLInputElement>('#provider-key').readOnly).toBeTrue();
    expect(query('#provider-api-key')).toBeNull();
    expect(text()).toContain('Set by the server administrator');
    card.replaceKey();
    fixture.detectChanges();
    expect(query<HTMLInputElement>('#provider-api-key').type).toBe('password');
    expect(query<HTMLInputElement>('#provider-api-key').autocomplete).toBe('off');
    card.draft.apiKey = 'replacement';
    expect(card.draft.secretRef).toBe('env:OPENROUTER_API_KEY');
  });
  it('requires a key for new API-key providers and uses whole-second time limits', () => {
    component.addProvider();
    fixture.detectChanges();
    const card = provider();
    card.changeName('New');
    card.adapterChange('openrouter');
    expect(card.issues['secretRef']).toBeTruthy();
    card.draft.apiKey = 'new-key';
    expect(card.issues['secretRef']).toBeFalsy();
    card.setTimeoutSeconds(1.5);
    expect(card.issues['timeoutMs']).toBeTruthy();
    card.setTimeoutSeconds(10);
    expect(card.draft.timeoutMs).toBe(10000);
  });
  it('resets key replacement and validation when switching providers', () => {
    component.openProvider('connection-or');
    fixture.detectChanges();
    const card = provider();
    card.replaceKey();
    card.touch('name');
    spyOn(window, 'confirm').and.returnValue(true);
    component.openProvider('connection-or');
    fixture.detectChanges();
    expect(provider()).toBe(card);
    expect(card.replacing).toBeFalse();
    expect(card.touched.size).toBe(0);
    expect(query('#provider-api-key')).toBeNull();
  });
  it('submits a replacement once and removes plaintext from local state after save', async () => {
    component.openProvider('connection-or');
    component.activeProvider!.draft.apiKey = 'PRIVATE';
    api.saveConnection.and.resolveTo({ ...clone(overview.connections[0]), secretRef: 'appconfig:brand:openrouter' });
    await component.saveProvider();
    expect(api.saveConnection).toHaveBeenCalledWith(jasmine.objectContaining({ apiKey: 'PRIVATE' }), 'connection-or');
    expect(component.activeProvider!.draft.apiKey).toBeUndefined();
    expect(component.isDirty).toBeFalse();
  });
  it('tests an unsaved provider and displays translated failures', async () => {
    component.openProvider('connection-or');
    component.activeProvider!.draft.apiKey = 'DRAFT';
    api.testConnection.and.resolveTo({
      ok: false,
      errorCode: 'GENERATION_PROVIDER_AUTH_FAILED',
      secretConfigured: true,
      checkedAt: 'now',
      capabilities: {},
      latencyMs: 12,
    });
    await component.testProvider(component.activeProvider!);
    fixture.detectChanges();
    expect(api.testConnection).toHaveBeenCalledWith(jasmine.objectContaining({ apiKey: 'DRAFT' }), 'connection-or');
    expect(text()).toContain('The API key was rejected');
    expect(api.saveConnection).not.toHaveBeenCalled();
  });
  it('blocks testing and saving duplicate header names regardless of case', async () => {
    component.openProvider('connection-or');
    fixture.detectChanges();
    const card = provider();
    card.addHeader();
    card.headers[1] = { name: 'x-title', value: 'Other' };
    card.updateHeaders();
    expect(card.invalid).toBeTrue();
    await component.testProvider(card.item);
    await component.saveProvider();
    expect(api.testConnection).not.toHaveBeenCalled();
    expect(api.saveConnection).not.toHaveBeenCalled();
    card.removeHeader(0);
    expect(card.invalid).toBeFalse();
    expect(component.providerInvalid).toBeFalse();
    expect(card.draft.nonSecretHeaders).toEqual({ 'x-title': 'Other' });
  });
  it('reports duplicate provider keys on submission and keeps the editor open', async () => {
    component.addProvider();
    fixture.detectChanges();
    const card = provider();
    card.changeName('OpenRouter');
    card.draft.apiKey = 'replacement';
    fixture.detectChanges();
    expect(card.issue('key')).toBe('');
    await component.saveProvider();
    expect(card.issue('key')).toBe('ai-models-validation-key-used');
    expect(api.saveConnection).not.toHaveBeenCalled();
  });
  it('uses an installed Bedrock region and clears credentials on adapter and authentication changes', () => {
    component.overview!.bedrockRegions = ['us-east-1'];
    component.addProvider();
    fixture.detectChanges();
    const card = provider();
    card.draft.apiKey = 'temporary';
    card.adapterChange('bedrock');
    expect(card.endpoint).toBe('https://bedrock-runtime.us-east-1.amazonaws.com');
    expect(card.draft.authStrategy).toBe('aws-default-chain');
    expect(card.draft.apiKey).toBeUndefined();
    card.draft.authStrategy = 'bearer';
    card.authChange();
    expect(card.issues['secretRef']).toBeTruthy();
    card.draft.apiKey = 'replacement';
    card.draft.secretRef = 'env:BEDROCK';
    card.draft.authStrategy = 'aws-default-chain';
    card.authChange();
    expect(card.draft.secretRef).toBeUndefined();
    expect(card.draft.apiKey).toBeUndefined();
  });
  it('clears a submitted API key even if reloading the saved provider fails', async () => {
    component.openProvider('connection-or');
    component.activeProvider!.draft.apiKey = 'temporary';
    api.saveConnection.and.resolveTo(overview.connections[0]);
    api.overview.and.rejectWith(new Error('offline'));
    await component.saveProvider();
    expect(component.activeProvider!.draft.apiKey).toBeUndefined();
    expect(component.error).toBe('ai-models-provider-error-generation-provider-unavailable');
    expect(component.busy).toBeFalse();
  });
  it('keeps the saved health check separate from subsequent provider edits', async () => {
    component.openProvider('connection-or');
    fixture.detectChanges();
    const card = provider();
    await component.testProvider(card.item);
    expect(card.health).toBe('healthy');
    expect(card.checkedAt).toBe('2026-11-17T00:00:00Z');
    card.changeName('Edited');
    expect(card.health).toBe('untested');
    expect(card.checkedAt).toBeUndefined();
    expect(component.healthKey('connection-or')).toBe('ai-models-provider-health-healthy');
  });
  it('shows rate limiting on the tested provider and pauses retries', async () => {
    component.openProvider('connection-or');
    const item = component.activeProvider!;
    api.testConnection.and.rejectWith(new ModelApiError(429, 'ai-models-provider-error-generation-rate-limited'));
    await component.testProvider(item);
    expect(item.error).toBe('ai-models-provider-error-generation-rate-limited');
    expect(item.testing).toBeFalse();
    await component.testProvider(item);
    expect(api.testConnection).toHaveBeenCalledTimes(1);
  });
  it('guards provider navigation with unsaved changes', () => {
    component.openProvider('connection-or');
    component.activeProvider!.draft.name = 'Changed';
    spyOn(window, 'confirm').and.returnValue(false);
    component.openOverview();
    expect(component.providerEditor).toBeTrue();
    (window.confirm as jasmine.Spy).and.returnValue(true);
    component.openOverview();
    expect(component.providerEditor).toBeFalse();
  });
  it('preserves dirty provider drafts when navigating the browser hash is refused', () => {
    component.openProvider('connection-or');
    component.activeProvider!.draft.name = 'Local';
    spyOn(window, 'confirm').and.returnValue(false);
    history.replaceState(null, '', location.pathname);
    component.onHashChange();
    expect(location.hash).toContain('provider=connection-or');
    expect(component.activeProvider!.draft.name).toBe('Local');
  });
  it('offers curated friendly model choices and Other for custom identifiers', () => {
    component.newModel();
    component.modelName('A new model');
    fixture.detectChanges();
    expect(component.modelKey).toBe('a-new-model');
    expect(query('#ai-model-picker').textContent).toContain('Claude Haiku 4.5');
    component.pickModel('other');
    fixture.detectChanges();
    expect(query('#ai-model-id')).toBeTruthy();
  });
  it('uses an explicit provider-default checkbox for creativity', () => {
    open();
    component.useDefaultTemperature(true);
    fixture.detectChanges();
    expect(query('#ai-temperature')).toBeNull();
    expect(component.draft!.parameters!.temperature).toBeUndefined();
    component.useDefaultTemperature(false);
    fixture.detectChanges();
    expect(query('#ai-temperature')).toBeTruthy();
  });
  it('shows published settings as a definition list and creates a new editable version', async () => {
    component.openModel('rdmp', 1);
    fixture.detectChanges();
    expect(component.readOnly).toBeTrue();
    expect(query('#ai-model dl')).toBeTruthy();
    expect(query('#ai-model input')).toBeNull();
    expect(query('.rb-admin-save-bar')).toBeNull();
    await component.newVersion();
    expect(api.version).toHaveBeenCalledWith('model-v1');
    expect(component.selected?.version).toBe(3);
  });
  it('publishes a locally clean model with the hash the administrator reviewed and reports a stale conflict', async () => {
    open();
    api.publish.and.rejectWith(new ModelApiError(409, 'ai-models-provider-error-generation-target-conflict'));
    await component.publish();
    expect(api.saveModel).not.toHaveBeenCalled();
    expect(api.publish).toHaveBeenCalledWith(model.id, { expectedContentHash: model.contentHash });
    expect(component.conflict).toBeTrue();
  });
  it('saves dirty settings before publishing and stops when the save fails', async () => {
    open();
    component.modelName('Updated');
    await component.publish();
    expect(api.saveModel).toHaveBeenCalled();
    expect(api.publish).toHaveBeenCalledWith('model-v2', { expectedContentHash: component.selected!.contentHash });
    component.openModel(model.key);
    component.modelName('Another');
    api.publish.calls.reset();
    api.saveModel.and.rejectWith(new ModelApiError(409, 'ai-models-provider-error-generation-target-conflict'));
    await component.publish();
    expect(api.publish).not.toHaveBeenCalled();
    expect(component.conflict).toBeTrue();
  });
  it('publishes a new model by creating its draft first', async () => {
    component.newModel();
    component.modelName('New model');
    await component.publish();
    expect(api.createModel).toHaveBeenCalled();
    expect(api.publish).toHaveBeenCalled();
  });
  it('keeps stale edits and can adopt a fresh content hash explicitly', async () => {
    open();
    component.modelName('Local');
    api.saveModel.and.rejectWith(new ModelApiError(409, 'ai-models-provider-error-generation-target-conflict'));
    await component.saveDraft();
    expect(component.draft!.name).toBe('Local');
    await component.reloadConflict();
    component.resolveConflict(true);
    expect(component.draft!.name).toBe('Local');
    expect(component.conflict).toBeFalse();
  });
  it('shows linked models and blocks deletion of a provider in use', async () => {
    component.askDeleteProvider('connection-or');
    fixture.detectChanges();
    expect(query('[role=alertdialog] a').getAttribute('href')).toContain('model=rdmp');
    expect(query('.rb-admin-danger-confirm')).toBeNull();
    await component.confirmDelete();
    expect(api.deleteConnection).not.toHaveBeenCalled();
  });
  it('deletes an unused provider only after the confirmation action', async () => {
    component.askDeleteProvider('connection-br');
    expect(api.deleteConnection).not.toHaveBeenCalled();
    await component.confirmDelete();
    expect(api.deleteConnection).toHaveBeenCalledWith('connection-br');
    expect(component.deleteConfirmation).toBeUndefined();
  });
  it('lists profile usage and offers retirement when model deletion is blocked', () => {
    component.overview!.models[0].uses = [{ key: 'profile', name: 'Drafting profile' }];
    component.askDeleteModel('rdmp');
    fixture.detectChanges();
    expect(query('[role=alertdialog] a').getAttribute('href')).toBe('/brand/portal/admin/ai-profiles#profile=profile');
    expect(query('[role=alertdialog]').textContent).toContain('Drafting profile');
    expect(query('.rb-admin-danger-confirm')).toBeNull();
    component.offerRetire();
    expect(component.selected?.status).toBe('published');
    expect(component.retireConfirmation).toBeTrue();
  });
  it('replaces deletion confirmation with newly discovered server usage', async () => {
    component.askDeleteModel('rdmp');
    api.deleteModel.and.resolveTo({ deleted: false, uses: [{ key: 'new', name: 'New profile' }] });
    await component.confirmDelete();
    expect(component.deleteConfirmation?.uses[0].name).toBe('New profile');
  });
  it('discards a draft version through its delete route', async () => {
    open();
    component.askDiscardDraft();
    await component.confirmDelete();
    expect(api.discardDraft).toHaveBeenCalledWith('model-v2');
    expect(component.editor).toBeFalse();
  });
  it('hides retired-only models from the overview', () => {
    component.overview!.models[0].versions.forEach(v => (v.status = 'retired'));
    fixture.detectChanges();
    expect(component.visibleModels).toHaveSize(0);
    expect(query('[data-model]')).toBeNull();
  });
  it('prefills a synthetic test and renders provider output as text', async () => {
    open();
    expect(component.prompt).toContain('synthetic');
    await component.runPrompt();
    fixture.detectChanges();
    expect(api.tryPrompt).toHaveBeenCalledWith(jasmine.objectContaining({ mode: 'sample' }));
    expect(query('.ai-prompt-output').textContent).toContain('<img');
    expect(query('.ai-prompt-output img')).toBeNull();
    expect(query('#ai-code')).toBeNull();
    expect(component.rail.some(s => s.id === 'code')).toBeFalse();
  });
  it('shares the visible cooldown across provider tests and model tests', async () => {
    component.openProvider('connection-or');
    await component.testProvider(component.activeProvider!);
    component.openModel('rdmp');
    await component.runPrompt();
    expect(api.tryPrompt).not.toHaveBeenCalled();
  });
  it('drops incompatible parameters and routing when changing provider', () => {
    open();
    component.draft!.connectionId = 'connection-br';
    component.changeConnection();
    expect(component.draft!.parameters!.seed).toBeUndefined();
    expect(component.draft!.routingPolicy).toEqual({});
  });
  it('blocks duplicate model keys and discards a new draft without a server deletion', async () => {
    component.newModel();
    component.modelName('RDMP');
    expect(component.modelIssues['key']).toBe('ai-models-validation-key-used');
    await component.publish();
    expect(api.createModel).not.toHaveBeenCalled();
    spyOn(window, 'confirm').and.returnValue(true);
    component.askDiscardDraft();
    expect(component.editor).toBeFalse();
    expect(api.discardDraft).not.toHaveBeenCalled();
  });
  it('edits stop sequences and routing lists and restores the saved values on discard', () => {
    open();
    const add = (selector: string, value: string) => {
      const input = query<HTMLInputElement>(selector);
      input.value = value;
      input.dispatchEvent(new Event('input'));
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
      fixture.detectChanges();
    };
    add('#ai-stops', '  DONE  ');
    expect(component.draft!.parameters?.stopSequences).toEqual(['END', 'DONE']);
    query('#ai-stops').parentElement!.querySelector('button')!.click();
    expect(component.draft!.parameters?.stopSequences).toEqual(['DONE']);
    add('#ai-routing-list-only', 'Another');
    component.setRouting('sort', '');
    component.setRouting('allow_fallbacks', true);
    expect(component.draft!.routingPolicy?.only).toEqual(['Anthropic', 'Another']);
    expect(component.draft!.routingPolicy?.sort).toBeUndefined();
    expect(component.draft!.routingPolicy?.allow_fallbacks).toBeTrue();
    spyOn(window, 'confirm').and.returnValue(true);
    component.discard();
    expect(component.draft).toEqual(modelDraft(model));
    expect(component.isDirty).toBeFalse();
  });
  it('requires confirmation before retiring the published version', async () => {
    component.openModel(model.key, 1);
    await component.retire();
    expect(api.retire).not.toHaveBeenCalled();
    api.retire.and.resolveTo({ ...component.selected!, status: 'retired' });
    component.retireConfirmation = true;
    await component.retire();
    expect(api.retire).toHaveBeenCalledOnceWith('model-v1');
    expect(component.retireConfirmation).toBeFalse();
    expect(component.selected?.status).toBe('retired');
    expect(component.busy).toBeFalse();
  });
  it('prevents overwriting a draft published by another editor', async () => {
    open();
    component.modelName('Local');
    api.saveModel.and.rejectWith(new ModelApiError(409, 'ai-models-provider-error-generation-target-conflict'));
    await component.saveDraft();
    const latest = clone(overview);
    latest.models[0].versions[0] = { ...model, name: 'Server', status: 'published' };
    api.overview.and.resolveTo(latest);
    await component.reloadConflict();
    fixture.detectChanges();
    expect(query('#ai-conflict').textContent).toContain('Server');
    component.resolveConflict(true);
    expect(component.conflict).toBeTrue();
    expect(component.draft!.name).toBe('Local');
    component.resolveConflict(false);
    expect(component.draft!.name).toBe('Server');
    expect(component.readOnly).toBeTrue();
    expect(component.isDirty).toBeFalse();
  });
  it('ignores prompt results when the request text changes in flight', async () => {
    open();
    const pending = component.runPrompt();
    component.prompt = 'Another example';
    await pending;
    expect(component.promptResult).toBeUndefined();
    expect(component.running).toBeFalse();
  });
  it('reports prompt rate limits and blocks immediate retries', async () => {
    open();
    api.tryPrompt.and.rejectWith(new ModelApiError(429, 'ai-models-provider-error-generation-rate-limited'));
    await component.runPrompt();
    expect(component.promptError).toBe('ai-models-provider-error-generation-rate-limited');
    expect(component.running).toBeFalse();
    await component.runPrompt();
    expect(api.tryPrompt).toHaveBeenCalledTimes(1);
  });
  it('warns before leaving a dirty editor', () => {
    open();
    component.modelName('Changed');
    const event = new Event('beforeunload', { cancelable: true }) as BeforeUnloadEvent;
    component.beforeUnload(event);
    expect(event.defaultPrevented).toBeTrue();
  });
});

describe('AdminAiModelsComponent zoneless rendering', () => {
  it('renders asynchronous completion without manual change detection', async () => {
    const originalUrl = location.pathname + location.search + location.hash;
    history.replaceState(null, '', location.pathname);
    const api = jasmine.createSpyObj<ModelApiService>('api', ['waitForInit', 'overview']);
    api.waitForInit.and.resolveTo(api);
    api.overview.and.callFake(async () => clone(overview));
    const translations = {
      t: (key: string) => (english as Record<string, string>)[key] || key,
      waitForInit: async () => undefined,
      isInitializing: () => false,
      translationChanges$: new Subject<void>(),
    };
    await TestBed.configureTestingModule({
      imports: [AdminAiModelsComponent],
      providers: [provideZonelessChangeDetection(), { provide: TranslationService, useValue: translations }],
    })
      .overrideComponent(AdminAiModelsComponent, { set: { providers: [{ provide: ModelApiService, useValue: api }] } })
      .compileComponents();
    const fixture = TestBed.createComponent(AdminAiModelsComponent);
    const component = fixture.componentInstance;
    try {
      fixture.detectChanges();
      await component.waitForInit();
      await fixture.whenStable();
      api.overview.and.resolveTo({ ...clone(overview), enabled: false });
      await component.refresh();
      await fixture.whenStable();
      expect(fixture.nativeElement.textContent).toContain('AI-assisted drafting is turned off');
      expect(fixture.nativeElement.querySelector('#ai-providers')).toBeNull();
    } finally {
      fixture.destroy();
      history.replaceState(null, '', originalUrl);
    }
  });
});
