import { fakeAsync, TestBed, tick } from '@angular/core/testing';
import { FormConfigFrame } from '@researchdatabox/sails-ng-common';
import { createFormAndWaitForReady, createTestbedModule } from '../helpers.spec';
import { IntegrationStatusComponent } from './integration-status.component';
import { FormService } from '../form.service';
import { SimpleInputComponent } from './simple-input.component';
import { of } from 'rxjs';
import { RecordService, UserService } from '@researchdatabox/portal-ng-common';
import { FigshareAdminApiService } from '@researchdatabox/portal-ng-common/figshare-admin';
import { FormComponentEventBus, createFormSaveSuccessEvent } from '../form-state';

const componentConfig = {
  name: 'integration_status',
  component: {
    class: 'IntegrationStatusComponent' as const,
    config: { integrationNames: ['doi'], pollIntervalMs: 100, maxPollAttempts: 60 },
  },
};

let formConfig: FormConfigFrame;

describe('IntegrationStatusComponent', () => {
  let admin: { inspect: jasmine.Spy; reconcile: jasmine.Spy; preview: jasmine.Spy; apply: jasmine.Spy };
  let formHost: jasmine.Spy;
  let activeBrandRoles: string[] | undefined;
  let mockRecordService: jasmine.SpyObj<RecordService>;

  beforeEach(async () => {
    activeBrandRoles = ['Admin'];
    formHost = spyOnProperty(IntegrationStatusComponent.prototype as any, 'formComponent', 'get').and.returnValue({
      getExpressionRuntimeContext: () => ({ user: { roles: activeBrandRoles } }),
    });
    mockRecordService = jasmine.createSpyObj('RecordService', ['getRecordIntegrationStatus', 'waitForInit']);
    mockRecordService.waitForInit.and.returnValue(Promise.resolve());
    mockRecordService.getRecordIntegrationStatus.and.returnValue(Promise.resolve({ integrations: [] }));

    admin = {
      inspect: jasmine.createSpy('inspect').and.returnValue(
        of({
          snapshot: 'snapshot',
          summary: {
            oid: 'stored',
            title: 'Saved title',
            status: 'repair_required',
            blockingReason: 'unresolved_create',
            nextAction: 'reconcile',
            publication: 'unknown',
            sourceIntent: 'imported',
          },
          actionBlocks: { reconcile: null, resume: null },
          availableActions: ['reconcile', 'resume'],
          receipts: [],
          history: { corrections: [], limit: 50, workerObservation: null },
        })
      ),
      preview: jasmine.createSpy('preview'),
      apply: jasmine.createSpy('apply'),
      reconcile: jasmine.createSpy('reconcile').and.returnValue(of({ outcome: 'unique', articleId: '123' })),
    };
    await createTestbedModule({
      imports: { IntegrationStatusComponent },
      declarations: {
        SimpleInputComponent: SimpleInputComponent,
      },
      providers: [
        { provide: RecordService, useValue: mockRecordService },
        { provide: FigshareAdminApiService, useValue: { ...admin, portalContext$: of('/context/brand/portal') } },
        {
          provide: UserService,
          useValue: {
            waitForInit: () => Promise.resolve(),
            getInfo: () => Promise.resolve({ user: { roles: [{ name: 'Admin', branding: 'other-brand' }] } }),
          },
        },
      ],
    });
    formConfig = {
      name: 'testing',
      debugValue: true,
      domElementType: 'form',
      defaultComponentConfig: {
        defaultComponentCssClasses: 'row',
      },
      editCssClasses: 'redbox-form form',
      enabledValidationGroups: ['none'],
      componentDefinitions: [
        {
          name: 'text_1_event',
          model: {
            class: 'SimpleInputModel',
            config: { value: 'hello world default!' },
          },
          component: { class: 'SimpleInputComponent' },
        },
        componentConfig,
      ],
    };
  });

  async function loadAdminForm(
    options: {
      grant?: boolean;
      names?: string[];
      visible?: boolean;
      duplicate?: boolean;
      oid?: string;
      roles?: string[];
    } = {}
  ) {
    formHost.and.callThrough();
    const service = TestBed.inject(FormService);
    const createMap = service.createFormComponentsMap.bind(service);
    const oid = options.oid ?? 'stored';
    spyOn(service, 'createFormComponentsMap').and.callFake((config, paths, meta, mode, concurrency) =>
      createMap(
        config,
        paths,
        {
          ...meta,
          oid,
          figshareAdministration: options.grant ?? true,
          runtimeContext: { user: { roles: options.roles ?? ['Admin'] } },
        },
        mode,
        concurrency
      )
    );
    const field = {
      ...componentConfig,
      component: {
        ...componentConfig.component,
        config: {
          integrationNames: options.names,
          visible: options.visible ?? true,
          hideWhenInactive: true,
        },
      },
    };
    formConfig.componentDefinitions![1] = field;
    if (options.duplicate) formConfig.componentDefinitions!.push({ ...field, name: 'second_status' });
    return createFormAndWaitForReady(formConfig, { oid, editMode: true });
  }

  it('offers one collapsed panel without a sync row and isolates every read from ordinary submission', async () => {
    const { fixture, formComponent } = await loadAdminForm({ duplicate: true });
    const root: HTMLElement = fixture.nativeElement;
    const panels = root.querySelectorAll('rb-figshare-admin-panel');
    expect(panels.length).toBe(1);
    const panel = panels[0];
    expect(panel.closest('[aria-live]')).toBeNull();
    expect(root.querySelector('.rb-int-meta')?.closest('[aria-live]')?.getAttribute('aria-live')).toBe('polite');
    const disclosure = panel.querySelector('button')!;
    expect(disclosure.getAttribute('aria-expanded')).toBe('false');
    expect(admin.inspect).not.toHaveBeenCalled();
    const values = formComponent.getDebugFormValue();
    const controls = Object.keys(formComponent.form!.controls);
    const container = document.createElement('form');
    root.before(container);
    container.appendChild(root);
    const submit = jasmine.createSpy('submit');
    container.addEventListener('submit', event => {
      event.preventDefault();
      submit();
    });
    try {
      disclosure.click();
      fixture.detectChanges();
      expect(admin.inspect).toHaveBeenCalledOnceWith('stored');
      panel.querySelector<HTMLButtonElement>('.btn-primary')!.click();
      fixture.detectChanges();
      expect(admin.reconcile).toHaveBeenCalledOnceWith('stored', 'snapshot');
      panel.querySelector<HTMLButtonElement>('.card-body button')!.click();
      fixture.detectChanges();
      expect(admin.inspect).toHaveBeenCalledTimes(2);
      expect(submit).not.toHaveBeenCalled();
      expect(panel.querySelector('form,input,textarea,select')).toBeNull();
      expect(formComponent.form!.pristine).toBeTrue();
      expect(Object.keys(formComponent.form!.controls)).toEqual(controls);
      expect(formComponent.getDebugFormValue()).toEqual(values);
      formComponent.form!.markAsDirty();
      fixture.detectChanges();
      expect(panel.textContent).toContain('figshare-admin-dirty');
      panel.querySelector<HTMLButtonElement>('.btn-primary')!.click();
      fixture.detectChanges();
      expect(admin.reconcile).toHaveBeenCalledTimes(2);
      expect(formComponent.form!.dirty).toBeTrue();
      expect(formComponent.getDebugFormValue()).toEqual(values);
      container.requestSubmit();
      expect(submit).toHaveBeenCalledTimes(1);
    } finally {
      container.replaceWith(root);
    }
  });

  it('keeps binding IDs and their native validation outside record submission and blocks dirty previews', async () => {
    admin.inspect.and.returnValue(
      of({
        snapshot: 'snapshot',
        summary: {
          oid: 'stored',
          articleId: null,
          ownerIdRequiredForLink: true,
          status: 'no_row',
          publication: 'unknown',
          nextAction: 'link',
          sourceIntent: 'none',
        },
        actionBlocks: { link: null },
        availableActions: ['link'],
        receipts: [],
        history: { corrections: [], limit: 50 },
      })
    );
    const { fixture, formComponent } = await loadAdminForm();
    const root: HTMLElement = fixture.nativeElement;
    const panel = root.querySelector('rb-figshare-admin-panel')!;
    const form = document.createElement('form');
    root.before(form);
    form.appendChild(root);
    const values = formComponent.getDebugFormValue();
    const submit = jasmine.createSpy('submit');
    form.addEventListener('submit', event => {
      event.preventDefault();
      submit();
    });
    try {
      for (const selector of ['button', '.card-body > button.btn-primary']) {
        panel.querySelector<HTMLButtonElement>(selector)!.click();
        fixture.detectChanges();
      }
      const fields = panel.querySelectorAll<HTMLInputElement>('input[type=text]');
      expect(fields.length).toBe(2);
      fields.forEach(field => {
        field.value = 'invalid';
        field.dispatchEvent(new Event('input', { bubbles: true }));
        fixture.detectChanges();
        expect(field.form).toBeNull();
        expect(field.validity.patternMismatch).toBeTrue();
        expect(
          field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
        ).toBeFalse();
      });
      expect(submit).not.toHaveBeenCalled();
      form.requestSubmit();
      expect(submit).toHaveBeenCalledTimes(1);
      fields.forEach(field => {
        field.value = '55';
        field.dispatchEvent(new Event('input', { bubbles: true }));
      });
      const reason = panel.querySelector('textarea')!;
      reason.value = 'Support 23';
      reason.dispatchEvent(new Event('input', { bubbles: true }));
      fixture.detectChanges();
      const preview = panel.querySelector<HTMLButtonElement>('.actions .btn-primary')!;
      expect(preview.disabled).toBeFalse();
      expect(formComponent.form!.pristine).toBeTrue();
      expect(formComponent.getDebugFormValue()).toEqual(values);
      formComponent.form!.markAsDirty();
      fixture.detectChanges();
      expect(preview.disabled).toBeTrue();
      preview.click();
      expect(admin.preview).not.toHaveBeenCalled();
    } finally {
      form.replaceWith(root);
    }
  });

  it('preserves the entered reason and the completed preview across outer Integrations collapses', async () => {
    const { fixture } = await loadAdminForm();
    const root: HTMLElement = fixture.nativeElement;
    const click = (selector: string) => {
      root.querySelector<HTMLButtonElement>(selector)!.click();
      fixture.detectChanges();
    };
    const collapseAndReopen = () => {
      click('.rb-int-collapse');
      expect(root.querySelector<HTMLElement>('#integration-status-body')!.hidden).toBeTrue();
      click('.rb-int-collapse');
      expect(root.querySelector<HTMLElement>('#integration-status-body')!.hidden).toBeFalse();
    };
    click('rb-figshare-admin-panel button');
    click('rb-figshare-admin-panel .card-body > button.btn-outline-secondary');
    const reason = root.querySelector('textarea')!;
    reason.value = 'Support 23';
    reason.dispatchEvent(new Event('input', { bubbles: true }));
    collapseAndReopen();
    expect(root.querySelector('textarea')?.value).toBe('Support 23');
    admin.preview.and.returnValue(
      of({
        previewId: 'review',
        action: 'resume',
        expiresAt: new Date(Date.now() + 600000).toISOString(),
        actor: 'Operator',
        target: { oid: 'stored', title: 'Saved title', articleId: null },
        before: { status: 'repair_required' },
        after: { status: 'queued' },
        checks: [],
        warnings: [],
        work: { kind: 'sync', increment: 1 },
        nextStep: 'await_worker',
      })
    );
    click('.actions .btn-primary');
    const diff = root.querySelector('.rb-fs-diff');
    expect(diff).toBeTruthy();
    collapseAndReopen();
    expect(root.querySelector('.rb-fs-diff')).toBe(diff);
    expect(root.textContent).toContain('Support 23');
    expect(admin.inspect).toHaveBeenCalledTimes(1);
    expect(admin.preview).toHaveBeenCalledTimes(1);
    expect(admin.apply).not.toHaveBeenCalled();
  });

  it('blocks preview and apply on dirty records without saving, submitting or changing the form model', async () => {
    const { fixture, formComponent } = await loadAdminForm();
    const panel = fixture.nativeElement.querySelector('rb-figshare-admin-panel') as HTMLElement;
    const button = (selector: string) => panel.querySelector<HTMLButtonElement>(selector)!;
    const click = (selector: string) => {
      button(selector).click();
      fixture.detectChanges();
    };
    const primary = '.actions .btn-primary';
    const form = formComponent.form!;
    const values = formComponent.getDebugFormValue();
    const controls = Object.keys(form.controls);
    const submit = jasmine.createSpy('submit');
    fixture.nativeElement.addEventListener('submit', submit);
    const before = {
      status: 'repair_required',
      syncRequested: 0,
      pendingCreation: true,
      pendingMetadata: false,
      pendingPublication: false,
      fileReceipts: 0,
    };
    admin.preview.and.returnValue(
      of({
        previewId: 'review',
        action: 'resume',
        expiresAt: new Date(Date.now() + 600000).toISOString(),
        actor: 'Operator',
        target: { oid: 'stored', title: 'Saved title', articleId: null },
        before,
        after: { ...before, status: 'queued', syncRequested: 1 },
        checks: [],
        warnings: [],
        work: { kind: 'sync', increment: 1 },
        nextStep: 'await_worker',
      })
    );
    form.markAsDirty();
    click('button');
    const resume = '.card-body > button.btn-outline-secondary';
    expect(button(resume).disabled).toBeTrue();
    expect(button(resume).getAttribute('aria-describedby')).toBe('rb-fs-dirty-stored');
    click(resume);
    expect(panel.querySelector('textarea')).toBeNull();
    form.markAsPristine();
    fixture.detectChanges();
    expect(button(resume).disabled).toBeFalse();
    click(resume);
    form.markAsDirty();
    const note = panel.querySelector('textarea')!;
    note.value = ' Support 23 ';
    note.dispatchEvent(new Event('input', { bubbles: true }));
    fixture.detectChanges();
    expect(button(primary).disabled).toBeTrue();
    expect(button(primary).getAttribute('aria-describedby')).toBe('rb-fs-dirty-stored');
    click(primary);
    expect(admin.preview).not.toHaveBeenCalled();
    expect(form.dirty).toBeTrue();
    form.markAsPristine();
    fixture.detectChanges();
    click(primary);
    expect(admin.preview).toHaveBeenCalledOnceWith('stored', jasmine.objectContaining({ action: 'resume' }), {
      arguments: {},
      acknowledgements: {},
      reason: 'Support 23',
      snapshot: 'snapshot',
    });
    expect(form.pristine).toBeTrue();
    expect(panel.querySelector('.rb-fs-diff')).toBeTruthy();
    expect(button(primary).hasAttribute('aria-describedby')).toBeFalse();
    form.markAsDirty();
    fixture.detectChanges();
    expect(button(primary).disabled).toBeTrue();
    expect(button(primary).getAttribute('aria-describedby')).toBe('rb-fs-dirty-stored');
    click(primary);
    expect(admin.apply).not.toHaveBeenCalled();
    expect(form.dirty).toBeTrue();
    expect(formComponent.getDebugFormValue()).toEqual(values);
    expect(Object.keys(form.controls)).toEqual(controls);
    expect(submit).not.toHaveBeenCalled();
    expect(panel.querySelector('form, button:not([type=button])')).toBeNull();
    formComponent.branding.set('another');
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).not.toContain('Support 23');
  });

  for (const grant of [true, false]) {
    it(
      'distinguishes the last Figshare report from current status only with administration access (' + grant + ')',
      async () => {
        mockRecordService.getRecordIntegrationStatus.and.resolveTo({
          integrations: [
            {
              integrationName: 'figshare',
              status: 'failed',
              traceId: 'audit',
              startedAt: '',
              outcome: {
                state: 'error',
                severity: 'error',
                labelKey: 'report-error',
                helpKey: '@integration-status-outcome-figshare-error-help',
              },
            },
          ],
        });
        const { fixture } = await loadAdminForm({
          names: ['figshare'],
          grant,
          roles: grant ? ['Admin'] : ['Researcher'],
        });
        const root: HTMLElement = fixture.nativeElement;
        expect(root.textContent).toContain('report-error');
        expect(root.textContent?.includes('figshare-admin-last-report')).toBe(grant);
        expect(root.textContent?.includes('figshare-admin-panel-current')).toBe(grant);
        expect(root.textContent?.includes('@integration-status-outcome-figshare-error-help')).toBe(!grant);
      }
    );
  }

  for (const state of ['publication_rejected', 'publication_confirmation', 'curation']) {
    it('shows the live ' + state + ' label once and omits pending only for a rejection', async () => {
      const fixture = TestBed.createComponent(IntegrationStatusComponent);
      const component = fixture.componentInstance;
      component.componentDefinition = componentConfig.component;
      component['oid'].set('stored');
      fixture.detectChanges();
      await fixture.whenStable();
      component['integrations'].set([
        {
          integrationName: 'figshare',
          status: 'pending',
          traceId: 'live',
          startedAt: '',
          outcome: { state, severity: 'pending', labelKey: '@figshare-live-' + state },
          keyResult: { articleId: '700110', publication: 'pending' },
        },
      ]);
      fixture.detectChanges();
      const root: HTMLElement = fixture.nativeElement;
      expect(root.querySelector('.rb-int-badge')?.textContent).toContain('@figshare-live-' + state);
      expect(root.textContent).toContain('700110');
      expect(root.textContent?.includes('@figshare-publication-pending')).toBe(state !== 'publication_rejected');
      expect(root.querySelector('.rb-int-technical-toggle')).toBeNull();
      component['integrations'].update(([report]) => [{ ...report, startedBy: 'Operator' }]);
      fixture.detectChanges();
      root.querySelector<HTMLButtonElement>('.rb-int-technical-toggle button')!.click();
      fixture.detectChanges();
      const details = root.querySelector('#integration-technical-details')!;
      expect(details.textContent).toContain('Operator');
      expect(details.querySelector('.rb-int-badge, .fw-semibold')).toBeNull();
      expect(root.querySelector('.rb-int-badge')?.textContent).toContain('@figshare-live-' + state);
    });
  }

  for (const state of ['repair_required', 'failed']) {
    it('hides only the matching report badge when the panel shows Needs repair, report ' + state, async () => {
      mockRecordService.getRecordIntegrationStatus.and.resolveTo({
        integrations: [
          {
            integrationName: 'figshare',
            status: 'failed',
            traceId: 'live',
            startedAt: '',
            message: 'Check the binding',
            outcome: { state, severity: 'error', labelKey: '@figshare-live-' + state },
          },
        ],
      });
      const { fixture } = await loadAdminForm({ names: ['figshare'] });
      const root: HTMLElement = fixture.nativeElement;
      expect(root.querySelector('.rb-int-badge')).toBeTruthy();
      root.querySelector<HTMLButtonElement>('rb-figshare-admin-panel button')!.click();
      fixture.detectChanges();
      expect(root.querySelector('.card-header rb-figshare-admin-status-badge')).toBeTruthy();
      expect(!!root.querySelector('.rb-int-badge')).toBe(state !== 'repair_required');
      root.querySelector<HTMLButtonElement>('.rb-int-technical-toggle button')!.click();
      fixture.detectChanges();
      expect(root.querySelector('#integration-technical-details .rb-int-badge')).toBeNull();
      expect(root.querySelector('#integration-technical-details')?.textContent).toContain('Check the binding');
    });
  }

  it('uses the live Figshare label in both lists while keeping other integrations independent', async () => {
    const fixture = TestBed.createComponent(IntegrationStatusComponent);
    const component = fixture.componentInstance;
    component.componentDefinition = componentConfig.component;
    component['oid'].set('stored');
    fixture.detectChanges();
    await fixture.whenStable();
    component['integrations'].set([
      {
        integrationName: 'figshare',
        status: 'started',
        traceId: 'live',
        startedAt: '',
        outcome: { state: 'running', severity: 'in-progress', labelKey: '@figshare-live-running' },
        keyResult: { articleId: '42' },
      },
      { integrationName: 'other', status: 'success', traceId: 'other', startedAt: '' },
    ]);
    fixture.detectChanges();
    const root: HTMLElement = fixture.nativeElement;
    root.querySelector<HTMLButtonElement>('.rb-int-technical-toggle button')!.click();
    fixture.detectChanges();
    expect(root.querySelectorAll('ul#integration-technical-details > li').length).toBe(2);
    expect(root.querySelectorAll('.rb-int-figshare.rb-int-info').length).toBe(2);
    for (const badge of Array.from(root.querySelectorAll('.rb-int-figshare'))) {
      expect(badge.textContent).toContain('@figshare-live-running');
    }
    expect(root.querySelector('.rb-int-article')?.textContent).toBe('42');
    expect(root.querySelector('#integration-technical-details .rb-int-article')).toBeNull();
    expect(root.querySelector('.rb-int-badge[role=status]')).toBeNull();
    expect(root.querySelectorAll('.rb-int-badge.text-bg-success').length).toBe(2);
  });

  it('uses categories supplied by each Figshare report and preserves different historical article IDs', async () => {
    const live = {
      integrationName: 'figshare',
      status: 'failed',
      traceId: 'live',
      startedAt: '',
      message: 'Check the binding',
      outcome: { state: 'repair_required', severity: 'error' as const, labelKey: '@figshare-live-repair_required' },
      keyResult: { articleId: '42' },
    };
    mockRecordService.getRecordIntegrationStatus.and.resolveTo({
      integrations: [
        live,
        {
          ...live,
          traceId: 'prior',
          keyResult: { articleId: '41' },
          message: 'Missing configuration',
          outcome: { state: 'configuration_error', severity: 'error', labelKey: '@figshare-live-configuration_error' },
        },
      ],
    });
    const { fixture } = await loadAdminForm({ names: ['figshare'] });
    const root: HTMLElement = fixture.nativeElement;
    root.querySelector<HTMLButtonElement>('.rb-int-technical-toggle button')!.click();
    fixture.detectChanges();
    const rows = root.querySelectorAll('#integration-technical-details li');
    expect(rows[0].querySelector('.rb-int-article')).toBeNull();
    expect(rows[1].querySelector('.rb-int-article')?.textContent).toBe('41');
    expect(rows[0].textContent).toMatch(/figshare-admin-category-repair\.\s*Check the binding/);
    expect(rows[1].textContent).toMatch(/figshare-admin-category-configuration_or_operation\.\s*Missing configuration/);
    expect(admin.inspect).not.toHaveBeenCalled();
  });

  for (const observedAt of [null, '2026-10-01T10:00:00.000Z']) {
    it('does not attach a later transport error to a 403 report sharing observation ' + observedAt, async () => {
      mockRecordService.getRecordIntegrationStatus.and.resolveTo({
        integrations: [
          {
            integrationName: 'figshare',
            status: 'failed',
            traceId: 'previous',
            startedAt: '',
            message: 'HTTP 403 Forbidden',
            outcome: { state: 'failed', severity: 'error', labelKey: '@figshare-live-failed' },
            keyResult: { articleId: '42', lastObservation: observedAt },
          },
        ],
      });
      admin.inspect.and.returnValue(
        of({
          snapshot: 'snapshot',
          summary: {
            oid: 'stored',
            articleId: '42',
            observedAt,
            status: 'failed',
            blockingReason: 'failed',
            nextAction: 'resume',
            publication: 'private',
            sourceIntent: 'imported',
          },
          actionBlocks: { resume: null },
          availableActions: ['resume'],
          receipts: [],
          history: {
            corrections: [],
            limit: 50,
            workerObservation: { status: 'failed', observedAt, errorCategory: 'transport' },
          },
        })
      );
      const { fixture } = await loadAdminForm({ names: ['figshare'] });
      const root: HTMLElement = fixture.nativeElement;
      root.querySelector<HTMLButtonElement>('.rb-int-technical-toggle button')!.click();
      fixture.detectChanges();
      root.querySelector<HTMLButtonElement>('rb-figshare-admin-panel button')!.click();
      fixture.detectChanges();
      expect(admin.inspect).toHaveBeenCalledOnceWith('stored');
      expect(root.querySelector('.rb-fs-guidance')?.textContent).toContain('figshare-admin-category-transport');
      expect(root.querySelector('#integration-technical-details .text-danger')?.textContent?.trim()).toBe(
        'HTTP 403 Forbidden'
      );
    });
  }

  it('stays outside repeated attempts and technical details and clears the panel on a host brand change', async () => {
    mockRecordService.getRecordIntegrationStatus.and.resolveTo({
      integrations: ['one', 'two'].map(traceId => ({
        integrationName: 'figshare',
        status: 'failed' as const,
        traceId,
        startedAt: new Date().toISOString(),
      })),
    });
    const { fixture, formComponent } = await loadAdminForm({ names: ['doi', ' Figshare '] });
    const root: HTMLElement = fixture.nativeElement;
    root.querySelector<HTMLButtonElement>('.rb-int-technical-toggle button')!.click();
    fixture.detectChanges();
    expect(root.querySelectorAll('#integration-technical-details li').length).toBe(2);
    expect(root.querySelectorAll('rb-figshare-admin-panel').length).toBe(1);
    root.querySelector<HTMLButtonElement>('rb-figshare-admin-panel button')!.click();
    fixture.detectChanges();
    expect(root.textContent).toContain('Saved title');
    formComponent.branding.set('another');
    fixture.detectChanges();
    expect(root.querySelector('rb-figshare-admin-panel')).toBeNull();
    expect(root.textContent).not.toContain('Saved title');
  });

  for (const [scenario, options] of [
    ['a researcher', { grant: false, roles: ['Researcher'] }],
    ['a disabled feature or restricted record type', { grant: false }],
    ['a DOI-only field', { names: ['doi'] }],
    ['a hidden field', { visible: false }],
    ['an unsaved record', { oid: '' }],
  ] as const) {
    it('does not mount or inspect for ' + scenario, async () => {
      mockRecordService.getRecordIntegrationStatus.and.resolveTo({
        integrations: [
          { integrationName: 'doi', status: 'failed', traceId: 'failed', startedAt: new Date().toISOString() },
        ],
      });
      const { fixture } = await loadAdminForm(structuredClone(options) as Parameters<typeof loadAdminForm>[0]);
      expect(fixture.nativeElement.querySelector('rb-figshare-admin-panel')).toBeNull();
      expect(admin.inspect).not.toHaveBeenCalled();
    });
  }

  it('excludes administration from PDF print media on initial render', async () => {
    const media = window.matchMedia.bind(window);
    spyOn(window, 'matchMedia').and.callFake(query => (query === 'print' ? media('all') : media(query)));
    const { fixture } = await loadAdminForm();
    expect(fixture.nativeElement.querySelector('rb-figshare-admin-panel')).toBeNull();
    expect(admin.inspect).not.toHaveBeenCalled();
  });

  it('removes open administration from browser print and clears it when the persisted OID changes', async () => {
    const { fixture, formComponent } = await loadAdminForm();
    const root: HTMLElement = fixture.nativeElement;
    root.querySelector<HTMLButtonElement>('rb-figshare-admin-panel button')!.click();
    fixture.detectChanges();
    window.dispatchEvent(new Event('beforeprint'));
    fixture.detectChanges();
    expect(root.querySelector('rb-figshare-admin-panel')).toBeNull();
    window.dispatchEvent(new Event('afterprint'));
    fixture.detectChanges();
    expect(root.querySelector('rb-figshare-admin-panel button')?.getAttribute('aria-expanded')).toBe('false');
    formComponent.oid.set('another');
    fixture.detectChanges();
    expect(root.querySelector('rb-figshare-admin-panel')).toBeNull();
    expect(admin.inspect).toHaveBeenCalledTimes(1);
  });

  it('shows the starter and update time in technical details for an integration task', async () => {
    const fixture = TestBed.createComponent(IntegrationStatusComponent);
    const component = fixture.componentInstance;
    component.componentDefinition = componentConfig.component;
    component['oid'].set('record-1');
    fixture.detectChanges();
    await fixture.whenStable();
    component['integrations'].set([
      {
        integrationName: 'oni',
        integrationAction: 'publishOniDataset',
        traceId: 'fixture',
        status: 'success',
        startedAt: '2026-06-01T12:00:00Z',
        completedAt: '2026-06-01T12:01:00Z',
        updatedAt: '2026-06-01T12:01:00Z',
        startedBy: 'fixture-reviewer',
        message: 'Fixture published',
      },
    ]);
    component['technicalOpen'].set(true);
    fixture.detectChanges();
    const text = fixture.nativeElement.querySelector('#integration-technical-details').textContent;
    expect(text).toContain('fixture-reviewer');
    expect(text).toContain('@asynch-lastUpdate');
    expect(text).toContain('Fixture published');
    fixture.destroy();
  });

  it('uses the latest retry for status and polling and retains old attempts in technical details', async () => {
    const fixture = TestBed.createComponent(IntegrationStatusComponent);
    const component = fixture.componentInstance;
    component.componentDefinition = componentConfig.component;
    component['oid'].set('record-1');
    fixture.detectChanges();
    mockRecordService.getRecordIntegrationStatus.and.resolveTo({
      integrations: [
        { integrationName: 'doi', traceId: 'retry', status: 'success', startedAt: '2026-06-03T12:00:00Z' },
        {
          integrationName: 'doi',
          traceId: 'failed',
          status: 'failed',
          startedAt: '2026-06-02T12:00:00Z',
          message: 'Old failure',
        },
        { integrationName: 'doi', traceId: 'abandoned', status: 'started', startedAt: '2026-06-01T12:00:00Z' },
      ],
    });
    await component['fetchStatus']();
    fixture.detectChanges();
    expect(component['displayIntegrations']().map(item => item.traceId)).toEqual(['retry']);
    expect(component['isPolling']()).toBeFalse();
    expect(component['seenInProgress']().size).toBe(0);
    expect(fixture.nativeElement.textContent).not.toContain('Old failure');
    component['technicalOpen'].set(true);
    fixture.detectChanges();
    const details = fixture.nativeElement.querySelector('#integration-technical-details');
    expect(details.querySelectorAll('li').length).toBe(3);
    expect(details.textContent).toContain('Old failure');
    fixture.destroy();
  });

  it('does not transfer researcher visibility to another trace of the same integration', async () => {
    activeBrandRoles = ['Researcher'];
    const fixture = TestBed.createComponent(IntegrationStatusComponent);
    const component = fixture.componentInstance;
    component.componentDefinition = componentConfig.component;
    component['oid'].set('record-1');
    fixture.detectChanges();
    const started = { integrationName: 'doi', traceId: 'old', status: 'started', startedAt: '2026-06-01T12:00:00Z' };
    mockRecordService.getRecordIntegrationStatus.and.resolveTo({ integrations: [started] });
    await component['fetchStatus']();
    expect(component['isPolling']()).toBeTrue();
    mockRecordService.getRecordIntegrationStatus.and.resolveTo({
      integrations: [
        { ...started, traceId: 'retry', status: 'success', startedAt: '2026-06-02T12:00:00Z' },
        started,
        { ...started, integrationName: 'storage', traceId: 'storage', status: 'failed' },
      ],
    });
    await component['fetchStatus']();
    expect(component['isPolling']()).toBeFalse();
    expect(component['displayIntegrations']().map(item => item.traceId)).toEqual(['storage']);
    fixture.destroy();
  });

  it('keeps pending Figshare visible to researchers after reload without changing other integrations', async () => {
    activeBrandRoles = ['Researcher'];
    const fixture = TestBed.createComponent(IntegrationStatusComponent);
    const component = fixture.componentInstance;
    component.componentDefinition = componentConfig.component;
    component['oid'].set('record-1');
    fixture.detectChanges();
    await fixture.whenStable();
    component['integrations'].set([
      {
        integrationName: 'figshare',
        status: 'pending',
        startedAt: '',
        traceId: 'live',
        outcome: { state: 'review', severity: 'pending', labelKey: '@figshare-live-review' },
        keyResult: { publication: 'published', embargoed: true },
      },
      {
        integrationName: 'doi',
        status: 'pending',
        startedAt: '',
        traceId: 'other',
        outcome: { state: 'reserved', severity: 'pending', labelKey: 'reserved' },
      },
    ]);
    fixture.detectChanges();
    expect(component['displayIntegrations']().map(item => item.integrationName)).toEqual(['figshare']);
    expect(component['shouldRender']()).toBeTrue();
    expect(fixture.nativeElement.textContent).toContain('figshare');
    fixture.destroy();
  });

  it('keeps Figshare completion visible after observing pending status without a started poll', fakeAsync(() => {
    activeBrandRoles = ['Researcher'];
    const fixture = TestBed.createComponent(IntegrationStatusComponent);
    const component = fixture.componentInstance as any;
    component.componentDefinition = componentConfig.component;
    component.oid.set('record-1');
    fixture.detectChanges();
    mockRecordService.getRecordIntegrationStatus.and.returnValue(
      Promise.resolve({
        integrations: [
          {
            integrationName: 'figshare',
            status: 'pending',
            startedAt: '',
            traceId: 'live',
            outcome: { state: 'review', severity: 'pending', labelKey: '@figshare-live-review' },
          },
          {
            integrationName: 'doi',
            status: 'pending',
            startedAt: '',
            traceId: 'other',
            outcome: { state: 'reserved', severity: 'pending', labelKey: 'reserved' },
          },
        ],
      })
    );
    component.fetchStatus();
    tick(0);
    expect(component.displayIntegrations().map((item: any) => item.integrationName)).toEqual(['figshare']);
    mockRecordService.getRecordIntegrationStatus.and.returnValue(
      Promise.resolve({
        integrations: [
          {
            integrationName: 'figshare',
            status: 'success',
            startedAt: '',
            traceId: 'live',
            outcome: { state: 'synced', severity: 'success', labelKey: '@figshare-live-synced' },
          },
          {
            integrationName: 'doi',
            status: 'success',
            startedAt: '',
            traceId: 'other',
            outcome: { state: 'published', severity: 'success', labelKey: 'published' },
          },
        ],
      })
    );
    component.fetchStatus();
    tick(0);
    expect(component.seenInProgress().has('live')).toBeTrue();
    expect(component.seenInProgress().has('other')).toBeFalse();
    expect(component.displayIntegrations().map((item: any) => item.integrationName)).toEqual(['figshare']);
    component.stopPolling();
    fixture.destroy();
  }));

  it('should create IntegrationStatusComponent', () => {
    const fixture = TestBed.createComponent(IntegrationStatusComponent);
    expect(fixture.componentInstance).toBeDefined();
  });

  it('should not fetch status when there is no oid', async () => {
    const fixture = TestBed.createComponent(IntegrationStatusComponent);
    fixture.detectChanges();
    await fixture.whenStable();
    expect(mockRecordService.getRecordIntegrationStatus).not.toHaveBeenCalled();
  });

  async function loadFormWithBrandRoles(roles: string[]) {
    formHost.and.callThrough();
    const service = TestBed.inject(FormService);
    const createMap = service.createFormComponentsMap.bind(service);
    spyOn(service, 'createFormComponentsMap').and.callFake((config, paths, meta, mode, concurrency) =>
      createMap(config, paths, { ...meta, runtimeContext: { user: { roles } } }, mode, concurrency)
    );
    return createFormAndWaitForReady(formConfig);
  }

  it('should show empty state when no integrations are returned', async () => {
    const { fixture } = await loadFormWithBrandRoles(['Admin']);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();

    const emptyText = fixture.nativeElement.querySelector('.panel-body');
    expect(emptyText).toBeTruthy();
  });

  it('should fetch status on save success with oid', fakeAsync(() => {
    mockRecordService.getRecordIntegrationStatus.and.returnValue(
      Promise.resolve({
        integrations: [
          { integrationName: 'doi', status: 'success', startedAt: new Date().toISOString(), traceId: 't1' },
        ],
      })
    );

    const fixture = TestBed.createComponent(IntegrationStatusComponent);
    const component = fixture.componentInstance as any;
    const eventBus = TestBed.inject(FormComponentEventBus);

    component.componentDefinition = componentConfig.component;
    fixture.detectChanges();

    eventBus.publish(createFormSaveSuccessEvent({ oid: 'test-oid' }));
    fixture.detectChanges();

    tick(1550);
    fixture.detectChanges();

    expect(mockRecordService.getRecordIntegrationStatus).toHaveBeenCalled();
  }));

  it('should start grace polling on save success even when no items are in flight', fakeAsync(() => {
    mockRecordService.getRecordIntegrationStatus.and.returnValue(Promise.resolve({ integrations: [] }));

    const fixture = TestBed.createComponent(IntegrationStatusComponent);
    const component = fixture.componentInstance as any;
    const eventBus = TestBed.inject(FormComponentEventBus);

    component.componentDefinition = componentConfig.component;
    component.oid.set('test-oid');
    fixture.detectChanges();

    eventBus.publish(createFormSaveSuccessEvent({ oid: 'test-oid' }));
    fixture.detectChanges();

    tick(1550);
    fixture.detectChanges();

    expect(component.gracePollActive()).toBe(true);
    expect(mockRecordService.getRecordIntegrationStatus).toHaveBeenCalled();
  }));

  it('should stop polling when grace is exhausted and no items are started', fakeAsync(() => {
    mockRecordService.getRecordIntegrationStatus.and.returnValue(Promise.resolve({ integrations: [] }));

    const fixture = TestBed.createComponent(IntegrationStatusComponent);
    const component = fixture.componentInstance as any;

    component.componentDefinition = componentConfig.component;
    component.oid.set('test-oid');
    component.graceRemaining = 1;
    component.gracePollActive.set(true);
    fixture.detectChanges();

    component.fetchStatus();
    tick(0);
    fixture.detectChanges();

    expect(component.isPolling()).toBe(true);

    tick(300);
    fixture.detectChanges();

    expect(component.isPolling()).toBe(false);
  }));

  it('should stop grace polling early when a started item appears', fakeAsync(() => {
    let callCount = 0;
    mockRecordService.getRecordIntegrationStatus.and.callFake(() => {
      callCount++;
      if (callCount === 1) {
        return Promise.resolve({ integrations: [] });
      }
      return Promise.resolve({
        integrations: [
          { integrationName: 'doi', status: 'started', startedAt: new Date().toISOString(), traceId: 't1' },
        ],
      });
    });

    const fixture = TestBed.createComponent(IntegrationStatusComponent);
    const component = fixture.componentInstance as any;

    component.componentDefinition = componentConfig.component;
    component.oid.set('test-oid');
    component.graceRemaining = 3;
    component.gracePollActive.set(true);
    fixture.detectChanges();

    component.fetchStatus();
    tick(200);
    fixture.detectChanges();

    expect(component.gracePollActive()).toBe(false);
    expect(component.graceRemaining).toBe(0);
    expect(component.isPolling()).toBe(true);
  }));

  it('should show error state on fetch failure', fakeAsync(() => {
    mockRecordService.getRecordIntegrationStatus.and.rejectWith(new Error('network error'));

    const fixture = TestBed.createComponent(IntegrationStatusComponent);
    const component = fixture.componentInstance as any;

    component.componentDefinition = componentConfig.component;
    component.oid.set('test-oid');
    fixture.detectChanges();

    component.fetchStatus();
    tick(0);
    fixture.detectChanges();

    expect(component.hasError()).toBe(true);
  }));

  it('renders outcome badge with severity class for doi published', fakeAsync(() => {
    mockRecordService.getRecordIntegrationStatus.and.returnValue(
      Promise.resolve({
        integrations: [
          {
            integrationName: 'doi',
            status: 'success',
            startedAt: '',
            traceId: 't1',
            outcome: { state: 'published', severity: 'success', labelKey: '@integration-status-outcome-doi-published' },
            keyResult: { doi: '10.1234/test' },
          },
        ],
      })
    );

    const fixture = TestBed.createComponent(IntegrationStatusComponent);
    const component = fixture.componentInstance as any;
    component.componentDefinition = componentConfig.component;
    component.oid.set('test-oid');
    fixture.detectChanges();
    component.fetchStatus();
    tick(0);
    fixture.detectChanges();

    const badge = fixture.nativeElement.querySelector('.badge');
    expect(badge).toBeTruthy();
    expect(badge.classList.contains('text-bg-success')).toBe(true);
    const link = fixture.nativeElement.querySelector('a[href*="doi.org"]');
    expect(link).toBeTruthy();
  }));

  it('renders outcome help text when helpKey is present', fakeAsync(() => {
    mockRecordService.getRecordIntegrationStatus.and.returnValue(
      Promise.resolve({
        integrations: [
          {
            integrationName: 'doi',
            status: 'success',
            startedAt: '',
            traceId: 't1',
            outcome: {
              state: 'draft-assigned',
              severity: 'pending',
              labelKey: '@integration-status-outcome-doi-draft-assigned',
              helpKey: '@integration-status-outcome-doi-draft-assigned-help',
            },
          },
        ],
      })
    );

    const fixture = TestBed.createComponent(IntegrationStatusComponent);
    const component = fixture.componentInstance as any;
    component.componentDefinition = componentConfig.component;
    component.oid.set('test-oid');
    fixture.detectChanges();
    component.fetchStatus();
    tick(0);
    fixture.detectChanges();

    const helpIcons = fixture.nativeElement.querySelectorAll('.rb-int-meta i.fa-info-circle');
    expect(helpIcons.length).toBeGreaterThan(0);
  }));

  it('hides technical details for a researcher who is an admin only in another brand', async () => {
    mockRecordService.getRecordIntegrationStatus.and.resolveTo({
      integrations: [
        { integrationName: 'doi', traceId: 'failed', status: 'failed', startedAt: '2026-06-02T12:00:00Z' },
      ],
    });
    const { fixture } = await loadFormWithBrandRoles(['Researcher']);
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('.rb-integration-status')).toBeTruthy();
    expect(fixture.nativeElement.querySelector('button[aria-controls="integration-technical-details"]')).toBeNull();
  });

  it('technical toggle shown for Admin role', fakeAsync(() => {
    const fixture = TestBed.createComponent(IntegrationStatusComponent);
    const component = fixture.componentInstance as any;
    component.componentDefinition = componentConfig.component;
    fixture.detectChanges();

    expect(component.canSeeTechnicalDetails()).toBe(true);
  }));

  it('hides technical details when the brand role context is missing', fakeAsync(() => {
    activeBrandRoles = undefined;

    const fixture = TestBed.createComponent(IntegrationStatusComponent);
    const component = fixture.componentInstance as any;
    component.componentDefinition = componentConfig.component;
    fixture.detectChanges();

    expect(component.canSeeTechnicalDetails()).toBe(false);
  }));

  it('reveals technical rows when toggle is clicked', fakeAsync(() => {
    mockRecordService.getRecordIntegrationStatus.and.returnValue(
      Promise.resolve({
        integrations: [
          {
            integrationName: 'doi',
            status: 'success',
            startedAt: new Date().toISOString(),
            completedAt: new Date().toISOString(),
            durationMs: 100,
            traceId: 't1',
            message: 'completed ok',
          },
        ],
      })
    );

    const fixture = TestBed.createComponent(IntegrationStatusComponent);
    const component = fixture.componentInstance as any;
    component.componentDefinition = componentConfig.component;
    component.oid.set('test-oid');
    fixture.detectChanges();
    component.fetchStatus();
    tick(0);
    fixture.detectChanges();

    component.canSeeTechnicalDetails.set(true);
    fixture.detectChanges();

    const toggleBtn = fixture.nativeElement.querySelector('button[aria-controls="integration-technical-details"]');
    expect(toggleBtn).toBeTruthy();
    expect(toggleBtn.getAttribute('aria-expanded')).toBe('false');

    toggleBtn.click();
    fixture.detectChanges();

    expect(component.technicalOpen()).toBe(true);
    expect(toggleBtn.getAttribute('aria-expanded')).toBe('true');
    const technicalItems = fixture.nativeElement.querySelectorAll('#integration-technical-details .list-group-item');
    expect(technicalItems.length).toBe(1);
  }));

  it('synthesized rows excluded from technical details section', fakeAsync(() => {
    mockRecordService.getRecordIntegrationStatus.and.returnValue(
      Promise.resolve({
        integrations: [
          {
            integrationName: 'doi',
            status: 'none',
            startedAt: '',
            traceId: 'synthetic:doi',
            synthesized: true,
            outcome: { state: 'none', severity: 'none', labelKey: '@integration-status-outcome-doi-none' },
          },
          {
            integrationName: 'figshare',
            status: 'success',
            startedAt: new Date().toISOString(),
            completedAt: new Date().toISOString(),
            durationMs: 100,
            traceId: 't2',
          },
        ],
      })
    );

    const fixture = TestBed.createComponent(IntegrationStatusComponent);
    const component = fixture.componentInstance as any;
    component.componentDefinition = componentConfig.component;
    component.oid.set('test-oid');
    fixture.detectChanges();
    component.fetchStatus();
    tick(0);
    fixture.detectChanges();

    component.canSeeTechnicalDetails.set(true);
    component.technicalOpen.set(true);
    fixture.detectChanges();

    const technicalItems = fixture.nativeElement.querySelectorAll('#integration-technical-details .list-group-item');
    expect(technicalItems.length).toBe(1);
    expect(technicalItems[0].textContent).toContain('figshare');
  }));

  it('synthesized status none does not trigger polling', fakeAsync(() => {
    mockRecordService.getRecordIntegrationStatus.and.returnValue(
      Promise.resolve({
        integrations: [
          {
            integrationName: 'doi',
            status: 'none',
            startedAt: '',
            traceId: 'synthetic:doi',
            synthesized: true,
            outcome: { state: 'none', severity: 'none', labelKey: '@integration-status-outcome-doi-none' },
          },
        ],
      })
    );

    const fixture = TestBed.createComponent(IntegrationStatusComponent);
    const component = fixture.componentInstance as any;
    component.componentDefinition = componentConfig.component;
    component.oid.set('test-oid');
    fixture.detectChanges();
    component.fetchStatus();
    tick(0);
    fixture.detectChanges();

    expect(component.isPolling()).toBe(false);
    expect(fixture.nativeElement.querySelector('.rb-int-technical-toggle')).toBeNull();
  }));

  it('custom technicalDetailRoles respected', fakeAsync(() => {
    activeBrandRoles = ['Manager'];

    const customConfig = {
      name: 'integration_status',
      component: {
        class: 'IntegrationStatusComponent' as const,
        config: {
          integrationNames: ['doi'],
          pollIntervalMs: 100,
          maxPollAttempts: 60,
          technicalDetailRoles: ['Manager'],
        },
      },
    };

    const fixture = TestBed.createComponent(IntegrationStatusComponent);
    const component = fixture.componentInstance as any;
    component.componentDefinition = customConfig.component;
    fixture.detectChanges();

    expect(component.canSeeTechnicalDetails()).toBe(true);
  }));

  it('default Librarians role sees technical details', fakeAsync(() => {
    activeBrandRoles = ['Librarians'];

    const fixture = TestBed.createComponent(IntegrationStatusComponent);
    const component = fixture.componentInstance as any;
    component.componentDefinition = componentConfig.component;
    fixture.detectChanges();

    expect(component.canSeeTechnicalDetails()).toBe(true);
  }));

  it('keeps the polling glyph static with Integrations expanded or collapsed', async () => {
    const fixture = TestBed.createComponent(IntegrationStatusComponent);
    const component = fixture.componentInstance;
    component.componentDefinition = componentConfig.component;
    component['oid'].set('test-oid');
    fixture.detectChanges();
    mockRecordService.getRecordIntegrationStatus.and.resolveTo({
      integrations: [{ integrationName: 'doi', traceId: 'active', status: 'started', startedAt: '' }],
    });
    await component['fetchStatus']();
    fixture.detectChanges();

    const glyph = () => fixture.nativeElement.querySelector('.panel-heading .fa-refresh') as HTMLElement;
    expect(glyph().classList.contains('fa-spin')).toBeFalse();
    fixture.nativeElement.querySelector('.rb-int-collapse').click();
    fixture.detectChanges();
    expect(component['collapsed']()).toBeTrue();
    expect(component['isPolling']()).toBeTrue();
    expect(glyph().classList.contains('fa-spin')).toBeFalse();
    fixture.destroy();
  });

  it('collapse toggle hides the body and updates aria-expanded', fakeAsync(() => {
    mockRecordService.getRecordIntegrationStatus.and.returnValue(
      Promise.resolve({
        integrations: [
          {
            integrationName: 'doi',
            status: 'success',
            startedAt: '',
            traceId: 't1',
            outcome: { state: 'published', severity: 'success', labelKey: '@integration-status-outcome-doi-published' },
          },
        ],
      })
    );

    const fixture = TestBed.createComponent(IntegrationStatusComponent);
    const component = fixture.componentInstance as any;
    component.componentDefinition = componentConfig.component;
    component.oid.set('test-oid');
    fixture.detectChanges();
    component.fetchStatus();
    tick(0);
    fixture.detectChanges();

    const collapseBtn = fixture.nativeElement.querySelector('.rb-int-collapse');
    expect(collapseBtn).toBeTruthy();
    expect(collapseBtn.getAttribute('aria-expanded')).toBe('true');
    expect(fixture.nativeElement.querySelector('#integration-status-body')).toBeTruthy();

    collapseBtn.click();
    fixture.detectChanges();

    expect(component.collapsed()).toBe(true);
    expect(collapseBtn.getAttribute('aria-expanded')).toBe('false');
    expect(fixture.nativeElement.querySelector('#integration-status-body').hidden).toBeTrue();
    // Heading (with the toggle) remains so it can be re-expanded.
    expect(fixture.nativeElement.querySelector('.panel-heading')).toBeTruthy();
  }));

  it('researcher does not see an already-successful integration on fresh load', fakeAsync(() => {
    activeBrandRoles = ['Researcher'];
    mockRecordService.getRecordIntegrationStatus.and.returnValue(
      Promise.resolve({
        integrations: [
          {
            integrationName: 'doi',
            status: 'success',
            startedAt: '',
            traceId: 't1',
            outcome: { state: 'published', severity: 'success', labelKey: '@integration-status-outcome-doi-published' },
          },
        ],
      })
    );

    const fixture = TestBed.createComponent(IntegrationStatusComponent);
    const component = fixture.componentInstance as any;
    component.componentDefinition = componentConfig.component;
    component.oid.set('test-oid');
    fixture.detectChanges();
    component.fetchStatus();
    tick(0);
    fixture.detectChanges();

    expect(component.canSeeTechnicalDetails()).toBe(false);
    expect(component.displayIntegrations().length).toBe(0);
    expect(component.shouldRender()).toBe(false);
    expect(fixture.nativeElement.querySelector('.rb-integration-status')).toBeFalsy();
  }));

  it('researcher always sees an in-progress integration', fakeAsync(() => {
    activeBrandRoles = ['Researcher'];
    mockRecordService.getRecordIntegrationStatus.and.returnValue(
      Promise.resolve({
        integrations: [
          {
            integrationName: 'doi',
            status: 'started',
            startedAt: new Date().toISOString(),
            traceId: 't1',
            outcome: {
              state: 'in-progress',
              severity: 'in-progress',
              labelKey: '@integration-status-outcome-doi-in-progress',
            },
          },
        ],
      })
    );

    const fixture = TestBed.createComponent(IntegrationStatusComponent);
    const component = fixture.componentInstance as any;
    component.componentDefinition = componentConfig.component;
    component.oid.set('test-oid');
    fixture.detectChanges();
    component.fetchStatus();
    tick(0);
    fixture.detectChanges();

    expect(component.displayIntegrations().length).toBe(1);
    expect(component.shouldRender()).toBe(true);
    expect(fixture.nativeElement.querySelector('.rb-integration-status .badge')).toBeTruthy();

    component.stopPolling();
  }));

  it('researcher always sees a failed integration', fakeAsync(() => {
    activeBrandRoles = ['Researcher'];
    mockRecordService.getRecordIntegrationStatus.and.returnValue(
      Promise.resolve({
        integrations: [
          {
            integrationName: 'doi',
            status: 'failed',
            startedAt: new Date().toISOString(),
            traceId: 't1',
            message: 'boom',
            outcome: { state: 'error', severity: 'error', labelKey: '@integration-status-outcome-doi-error' },
          },
        ],
      })
    );

    const fixture = TestBed.createComponent(IntegrationStatusComponent);
    const component = fixture.componentInstance as any;
    component.componentDefinition = componentConfig.component;
    component.oid.set('test-oid');
    fixture.detectChanges();
    component.fetchStatus();
    tick(0);
    fixture.detectChanges();

    expect(component.displayIntegrations().length).toBe(1);
    expect(component.shouldRender()).toBe(true);
  }));

  it('hideWhenInactive hides the idle synthesized panel for privileged roles', fakeAsync(() => {
    mockRecordService.getRecordIntegrationStatus.and.returnValue(
      Promise.resolve({
        integrations: [
          {
            integrationName: 'doi',
            status: 'none',
            startedAt: '',
            traceId: 'synthetic:doi',
            synthesized: true,
            outcome: { state: 'none', severity: 'none', labelKey: '@integration-status-outcome-doi-none' },
          },
        ],
      })
    );

    const inactiveConfig = {
      name: 'integration_status',
      component: {
        class: 'IntegrationStatusComponent' as const,
        config: { integrationNames: ['doi'], pollIntervalMs: 100, maxPollAttempts: 60, hideWhenInactive: true },
      },
    };

    const fixture = TestBed.createComponent(IntegrationStatusComponent);
    const component = fixture.componentInstance as any;
    component.componentDefinition = inactiveConfig.component;
    component.oid.set('test-oid');
    fixture.detectChanges();
    component.fetchStatus();
    tick(0);
    fixture.detectChanges();

    component.canSeeTechnicalDetails.set(true);
    fixture.detectChanges();

    expect(component.displayIntegrations().length).toBe(0);
    expect(component.shouldRender()).toBe(false);
    expect(fixture.nativeElement.querySelector('.rb-integration-status')).toBeFalsy();
  }));

  it('hideWhenInactive still shows in-progress and failed integrations for privileged roles', fakeAsync(() => {
    mockRecordService.getRecordIntegrationStatus.and.returnValue(
      Promise.resolve({
        integrations: [
          {
            integrationName: 'doi',
            status: 'failed',
            startedAt: new Date().toISOString(),
            traceId: 't1',
            message: 'boom',
            outcome: { state: 'error', severity: 'error', labelKey: '@integration-status-outcome-doi-error' },
          },
        ],
      })
    );

    const inactiveConfig = {
      name: 'integration_status',
      component: {
        class: 'IntegrationStatusComponent' as const,
        config: { integrationNames: ['doi'], pollIntervalMs: 100, maxPollAttempts: 60, hideWhenInactive: true },
      },
    };

    const fixture = TestBed.createComponent(IntegrationStatusComponent);
    const component = fixture.componentInstance as any;
    component.componentDefinition = inactiveConfig.component;
    component.oid.set('test-oid');
    fixture.detectChanges();
    component.fetchStatus();
    tick(0);
    fixture.detectChanges();

    component.canSeeTechnicalDetails.set(true);
    fixture.detectChanges();

    expect(component.displayIntegrations().length).toBe(1);
    expect(component.shouldRender()).toBe(true);
    expect(fixture.nativeElement.querySelector('.rb-integration-status .badge')).toBeTruthy();
  }));

  it('researcher sees success only after watching it go in-progress', fakeAsync(() => {
    activeBrandRoles = ['Researcher'];
    let call = 0;
    mockRecordService.getRecordIntegrationStatus.and.callFake(() => {
      call++;
      if (call === 1) {
        return Promise.resolve({
          integrations: [
            {
              integrationName: 'doi',
              status: 'started',
              startedAt: new Date().toISOString(),
              traceId: 't1',
              outcome: {
                state: 'in-progress',
                severity: 'in-progress',
                labelKey: '@integration-status-outcome-doi-in-progress',
              },
            },
          ],
        });
      }
      return Promise.resolve({
        integrations: [
          {
            integrationName: 'doi',
            status: 'success',
            startedAt: new Date().toISOString(),
            completedAt: new Date().toISOString(),
            traceId: 't1',
            outcome: { state: 'published', severity: 'success', labelKey: '@integration-status-outcome-doi-published' },
          },
        ],
      });
    });

    const fixture = TestBed.createComponent(IntegrationStatusComponent);
    const component = fixture.componentInstance as any;
    component.componentDefinition = componentConfig.component;
    component.oid.set('test-oid');
    fixture.detectChanges();

    component.fetchStatus();
    tick(0);
    fixture.detectChanges();
    expect(component.displayIntegrations().length).toBe(1); // in-progress shown

    component.fetchStatus();
    tick(0);
    fixture.detectChanges();
    expect(component.seenInProgress().has('t1')).toBe(true);
    expect(component.displayIntegrations().length).toBe(1); // success still shown because it was watched live

    component.stopPolling();
  }));
});
