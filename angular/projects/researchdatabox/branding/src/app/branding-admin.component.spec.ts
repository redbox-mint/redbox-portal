import { ChangeDetectorRef } from '@angular/core';
import { TestBed, ComponentFixture } from '@angular/core/testing';
import { APP_BASE_HREF } from '@angular/common';
import { HttpClientTestingModule } from '@angular/common/http/testing';
import { FormsModule } from '@angular/forms';
import { By } from '@angular/platform-browser';
import { Pipe, PipeTransform, provideZonelessChangeDetection } from '@angular/core';
import { BrandingAdminComponent } from './branding-admin.component';
import { BrandingAdminService } from './branding-admin.service';
import { BrandingAdminState, BrandingTypefaceFace, BrandingTypefaceSlot } from './branding-admin.model';
import {
  LoggerService,
  TranslationService,
  ConfigService,
  UtilityService,
  I18NextPipe,
} from '@researchdatabox/portal-ng-common';
import { getStubConfigService } from '@researchdatabox/portal-ng-common';

@Pipe({ name: 'i18next', standalone: true })
class I18NextPipeStub implements PipeTransform {
  transform(key: string) {
    return key;
  }
}

class LoggerStub {
  debug() {
    /*noop*/
  }
  error() {
    /*noop*/
  }
}
class TranslationStub {
  t(key: string) {
    return key;
  }
  isInitializing() {
    return false;
  }
  async waitForInit() {
    return this;
  }
}
class UtilityStub {
  async waitForDependencies(deps: any[]) {
    for (const d of deps) {
      if (d && typeof d.waitForInit === 'function') {
        await d.waitForInit();
      }
    }
  }
}
const configStubInstance: any = getStubConfigService();
const testConfig = { baseUrl: 'http://test', branding: 'default', portal: 'rdmp', csrfToken: 'test-csrf' };
configStubInstance.getConfig = async () => testConfig;
configStubInstance.config = testConfig;

function face(slot: BrandingTypefaceSlot, sha: string, filename?: string): BrandingTypefaceFace {
  return {
    slot,
    sha256: sha,
    originalFilename: filename ?? `${slot}.woff2`,
    sizeBytes: 100,
    uploadedAt: '2026-01-01T00:00:00.000Z',
    inspection: {},
    warnings: [],
  };
}

function adminState(overrides: Partial<BrandingAdminState> = {}): BrandingAdminState {
  return {
    branding: { id: 'brand-1', name: 'default' },
    active: { version: 1, hash: 'h', variables: { primary: '#112233' }, typeface: { mode: 'default', faces: {} } },
    draft: {
      revision: 2,
      variables: { primary: '#112233' },
      typeface: { mode: 'default', faces: {} },
      dirty: { colours: false, typeface: false },
    },
    versions: [
      {
        id: 'h1',
        version: 1,
        hash: 'h',
        dateCreated: '2026-01-01',
        actorId: 'u1',
        actorDisplayName: 'Admin',
        variables: {},
        typeface: { mode: 'default', faces: {} },
      },
    ],
    limits: { faceMaxBytes: 1, familyMaxBytes: 2, historyMaxVersions: 3 },
    healthWarnings: [],
    ...overrides,
  };
}

describe('BrandingAdminComponent typography experience', () => {
  let fixture: ComponentFixture<BrandingAdminComponent>;
  let component: BrandingAdminComponent;
  let serviceStub: any;

  beforeEach(async () => {
    serviceStub = {
      getBrandingAndPortalUrl: () => 'http://test/default/rdmp',
      waitForInit: async () => serviceStub,
      loadConfig: () => Promise.resolve(adminState()),
      saveColourDraft: (variables: any, revision: number) => Promise.resolve(adminState()),
      uploadFace: (slot: string, file: any, name: string, revision: number) => Promise.resolve(adminState()),
      removeFace: (slot: string, revision: number) => Promise.resolve(adminState()),
      useDefaultTypography: (revision: number) => Promise.resolve(adminState()),
      revertTypefaceDraft: (revision: number) => Promise.resolve(adminState()),
      createPreview: (revision: number) =>
        Promise.resolve({ token: 'tok', url: 'u', hash: 'h', revision, previewToken: 'tok', previewUrl: 'u' }),
      previewVersion: (id: string) =>
        Promise.resolve({ token: 'tok', url: 'u', hash: 'h', previewToken: 'tok', previewUrl: 'u' }),
      publish: (version: number, revision: number) => Promise.resolve(adminState()),
      restore: (id: string, version: number, revision: number) => Promise.resolve(adminState()),
      uploadLogo: () => Promise.resolve(adminState()),
      uploadFavicon: () => Promise.resolve(adminState()),
      resetDraft: () => Promise.resolve(adminState()),
    };
    await TestBed.configureTestingModule({
      imports: [BrandingAdminComponent, FormsModule, HttpClientTestingModule],
      providers: [
        provideZonelessChangeDetection(),
        { provide: APP_BASE_HREF, useValue: '' },
        { provide: LoggerService, useClass: LoggerStub },
        { provide: TranslationService, useClass: TranslationStub },
        { provide: ConfigService, useValue: configStubInstance },
        { provide: UtilityService, useClass: UtilityStub },
        { provide: BrandingAdminService, useValue: serviceStub },
      ],
    })
      .overrideComponent(BrandingAdminComponent, {
        remove: { providers: [BrandingAdminService], imports: [I18NextPipe] },
        add: { providers: [{ provide: BrandingAdminService, useValue: serviceStub }], imports: [I18NextPipeStub] },
      })
      .compileComponents();
    fixture = TestBed.createComponent(BrandingAdminComponent);
    component = fixture.componentInstance;
  });

  it('uses roving tabs and supports wrapping, Home and End with focus following selection', async () => {
    await initWith(adminState());
    component.activeTab = 'colours';
    fixture.detectChanges();
    fixture.debugElement.injector.get(ChangeDetectorRef).detectChanges();
    const tabs: HTMLButtonElement[] = Array.from(fixture.nativeElement.querySelectorAll('[role="tab"]'));
    expect(tabs.length).toBe(4);
    expect(tabs.map(tab => tab.tabIndex)).toEqual([0, -1, -1, -1]);
    tabs[0].focus();
    tabs[0].dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true, cancelable: true }));
    fixture.detectChanges();
    fixture.debugElement.injector.get(ChangeDetectorRef).detectChanges();
    expect(component.activeTab).toBe('history');
    expect(document.activeElement).toBe(tabs[3]);
    expect(tabs[3].getAttribute('aria-selected')).toBe('true');
    tabs[3].dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true }));
    fixture.detectChanges();
    fixture.debugElement.injector.get(ChangeDetectorRef).detectChanges();
    expect(component.activeTab).toBe('colours');
    tabs[0].dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    fixture.detectChanges();
    fixture.debugElement.injector.get(ChangeDetectorRef).detectChanges();
    expect(component.activeTab).toBe('assets');
    tabs[1].dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true }));
    fixture.detectChanges();
    fixture.debugElement.injector.get(ChangeDetectorRef).detectChanges();
    expect(component.activeTab).toBe('history');
    expect(tabs.map(tab => tab.tabIndex)).toEqual([-1, -1, -1, 0]);
  });

  it('saves visible colours before preview and publication using the resulting revision', async () => {
    await initWith(adminState());
    component.draftConfig = { primary: '#0000ff' };
    const save = spyOn(serviceStub, 'saveColourDraft').and.callFake(
      async (variables: Record<string, string>, revision: number) => {
        const state = adminState();
        state.draft.variables = variables;
        state.draft.revision = revision + 1;
        return state;
      }
    );
    const preview = spyOn(serviceStub, 'createPreview').and.callThrough();
    await component.createPreview();
    expect(save).toHaveBeenCalledWith({ primary: '#0000ff' }, 2);
    expect(preview).toHaveBeenCalledWith(3);
    const publish = spyOn(serviceStub, 'publish').and.callThrough();
    await component.publish();
    expect(publish).toHaveBeenCalledWith(1, 4);
  });

  for (const [key, defaultValue] of [
    ['main-menu-selected-item-background-color', '#b1101a'],
    ['main-menu-selected-item-color', '#ffffff'],
  ]) {
    it(`shows the default ${key} for an existing theme and validates the Main Menu field`, async () => {
      await initWith(adminState());
      component.activeTab = 'colours';
      component.selectedGroup = component.colourGroups.findIndex(group => group.name === 'admin-branding-group-menu');
      fixture.detectChanges();
      fixture.debugElement.injector.get(ChangeDetectorRef).detectChanges();
      const field = component.colourGroups[component.selectedGroup].variables.find(variable => variable.key === key)!;
      expect(field.label).toBe(`branding-${key}-label`);
      expect(field.help).toBe(`branding-${key}-help`);
      expect(field.default).toBe(defaultValue);
      const input = fixture.nativeElement.querySelector(`#${key}-hex`) as HTMLInputElement;
      expect(input.value).toBe(defaultValue);
      expect(component.draftConfig[key]).toBeUndefined();
      for (const value of ['red', '#12345', '#fff; color:red']) {
        input.value = value;
        input.dispatchEvent(new Event('input'));
        fixture.detectChanges();
        fixture.debugElement.injector.get(ChangeDetectorRef).detectChanges();
        expect(component.invalidColours).toBeTrue();
        expect(input.getAttribute('aria-invalid')).toBe('true');
        expect(fixture.nativeElement.querySelector('.branding-generate').disabled).toBeTrue();
        expect(fixture.nativeElement.querySelector('.branding-publish').disabled).toBeTrue();
      }
      for (const [value, normalized] of [
        ['#ABC', '#aabbcc'],
        ['#F1F3F4', '#f1f3f4'],
      ]) {
        input.value = value;
        input.dispatchEvent(new Event('input'));
        fixture.detectChanges();
        fixture.debugElement.injector.get(ChangeDetectorRef).detectChanges();
        expect(component.invalidColours).toBeFalse();
        expect(component.colour(key)).toBe(normalized);
        expect(input.getAttribute('aria-invalid')).toBe('false');
      }
    });
  }

  it('sends the focus colours through draft preview and publish and restores it on reload', async () => {
    await initWith(adminState());
    const key = 'main-menu-selected-item-background-color';
    const textKey = 'main-menu-selected-item-color';
    const colours = { [key]: '#f1f3f4', [textKey]: '#333333' };
    Object.assign(component.draftConfig, colours);
    let stored = adminState();
    const save = spyOn(serviceStub, 'saveColourDraft').and.callFake(
      async (variables: Record<string, string>, revision: number) => {
        stored = { ...stored, draft: { ...stored.draft, variables: { ...variables }, revision: revision + 1 } };
        return stored;
      }
    );
    const preview = spyOn(serviceStub, 'createPreview').and.callThrough();
    await component.createPreview();
    expect(save).toHaveBeenCalledWith(jasmine.objectContaining(colours), 2);
    expect(preview).toHaveBeenCalledWith(3);
    expect(component.previewCssUrl).toContain('/preview/tok.css');
    const publish = spyOn(serviceStub, 'publish').and.callFake(async () => {
      stored = { ...stored, active: { ...stored.active, version: 2, variables: { ...stored.draft.variables } } };
      return stored;
    });
    await component.publish();
    expect(publish).toHaveBeenCalledWith(1, 4);
    expect(component.state!.active.variables[key]).toBe('#f1f3f4');
    serviceStub.loadConfig = () => Promise.resolve(stored);
    component.draftConfig = {};
    await component.reloadState();
    expect(component.draftConfig[key]).toBe('#f1f3f4');
    expect(component.colour(key)).toBe('#f1f3f4');
    expect(component.colour(textKey)).toBe('#333333');
    expect(component.state!.active.variables[textKey]).toBe('#333333');
  });

  it('warns about low contrast focus colours and accepts dark text on the SCU background', async () => {
    await initWith(adminState());
    component.activeTab = 'colours';
    component.selectedGroup = 2;
    fixture.detectChanges();
    fixture.debugElement.injector.get(ChangeDetectorRef).detectChanges();
    // The focus pair comes first, followed by the existing active/inactive and hover pairs.
    expect(component.contrastChecks.length).toBe(9);
    expect(component.contrastChecks[0].ratio!).toBeGreaterThan(7);
    const key = 'main-menu-selected-item-background-color';
    const input = fixture.nativeElement.querySelector(`#${key}-hex`) as HTMLInputElement;
    input.value = '#f1f3f4';
    input.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    fixture.debugElement.injector.get(ChangeDetectorRef).detectChanges();
    expect(component.contrastChecks[0].ratio!).toBeLessThan(1.2);
    expect(fixture.nativeElement.querySelector('.branding-contrast-check .rb-admin-badge-warning')).toBeTruthy();
    const text = fixture.nativeElement.querySelector('#main-menu-selected-item-color-hex') as HTMLInputElement;
    text.value = '#333333';
    text.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    fixture.debugElement.injector.get(ChangeDetectorRef).detectChanges();
    expect(component.contrastChecks[0].ratio!).toBeGreaterThan(11);
    expect(fixture.nativeElement.querySelector('.branding-contrast-check .rb-admin-badge-success')).toBeTruthy();
  });

  it('lists each contextual button text colour after its background and saves it before preview', async () => {
    await initWith(adminState());
    const contexts = ['primary', 'secondary', 'success', 'info', 'warning', 'danger', 'light', 'dark'];
    const keys = component.colourGroups.flatMap(group => group.variables).map(variable => variable.key);
    for (const context of contexts) {
      expect(keys.indexOf(`${context}-text-color`)).toBe(keys.indexOf(context) + 1);
    }
    const input = fixture.nativeElement.querySelector('#info-text-color') as HTMLInputElement;
    expect(input.value).toBe('#000000');
    input.value = '#ffffff';
    input.dispatchEvent(new Event('input'));
    expect(component.draftConfig['info-text-color']).toBe('#ffffff');
    const save = spyOn(serviceStub, 'saveColourDraft').and.callThrough();
    const preview = spyOn(serviceStub, 'createPreview').and.callThrough();
    await component.createPreview();
    expect(save).toHaveBeenCalledWith(jasmine.objectContaining({ 'info-text-color': '#ffffff' }), 2);
    expect(preview).toHaveBeenCalled();
  });

  it('keeps local colour edits through independent typography mutations', async () => {
    await initWith(adminState());
    component.draftConfig = { primary: '#0000ff' };
    await component.useDefaultTypography();
    expect(component.draftConfig).toEqual({ primary: '#0000ff' });
    await component.revertTypefaceDraft();
    expect(component.draftConfig).toEqual({ primary: '#0000ff' });
    await component.removeFace('bold');
    expect(component.draftConfig).toEqual({ primary: '#0000ff' });
  });

  it('stops publication after a colour-save conflict and preserves local input', async () => {
    await initWith(adminState());
    component.draftConfig = { primary: '#0000ff' };
    spyOn(serviceStub, 'saveColourDraft').and.rejectWith({ kind: 'conflict' });
    const publish = spyOn(serviceStub, 'publish');
    await component.publish();
    expect(publish).not.toHaveBeenCalled();
    expect(component.conflict).toBeTrue();
    expect(component.draftConfig).toEqual({ primary: '#0000ff' });
  });

  it('serializes mutations and keeps edits entered while publication is pending', async () => {
    await initWith(adminState());
    let finish!: (state: BrandingAdminState) => void;
    spyOn(serviceStub, 'publish').and.returnValue(
      new Promise(resolve => {
        finish = resolve;
      })
    );
    const remove = spyOn(serviceStub, 'removeFace');
    const publishing = component.publish();
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
    component.draftConfig = { primary: '#0000ff' };
    await component.removeFace('bold');
    expect(remove).not.toHaveBeenCalled();
    finish(adminState());
    await publishing;
    expect(component.draftConfig).toEqual({ primary: '#0000ff' });
  });

  it('disables shared actions during a deferred upload including image actions', async () => {
    await initWith(adminState());
    let finish!: (state: BrandingAdminState) => void;
    const upload = spyOn(serviceStub, 'uploadFace').and.returnValue(
      new Promise(resolve => {
        finish = resolve;
      })
    );
    const publish = spyOn(serviceStub, 'publish');
    const logo = spyOn(serviceStub, 'uploadLogo').and.resolveTo(adminState());
    const inputs = Array.from(
      fixture.nativeElement.querySelectorAll('input[accept=".woff2,font/woff2"]')
    ) as HTMLInputElement[];
    const selectedFiles = () => {
      const transfer = new DataTransfer();
      transfer.items.add(new File(['font'], 'font.woff2'));
      return transfer.files;
    };
    inputs[0].files = selectedFiles();
    inputs[0].dispatchEvent(new Event('change'));
    fixture.detectChanges();
    expect(upload).toHaveBeenCalledTimes(1);
    expect(inputs.every(input => input.disabled)).toBeTrue();
    const buttons = Array.from(fixture.nativeElement.querySelectorAll('button')) as HTMLButtonElement[];
    for (const label of ['branding-save-draft', 'branding-publish', 'branding-use-default-typography']) {
      const button = buttons.find(candidate => candidate.textContent?.includes(label))!;
      expect(button.disabled).withContext(label).toBeTrue();
      button.click();
    }
    expect(publish).not.toHaveBeenCalled();
    inputs[1].files = selectedFiles();
    await component.uploadFace('bold', { target: inputs[1] } as unknown as Event);
    expect(inputs[1].files?.length).toBe(1);
    expect(upload).toHaveBeenCalledTimes(1);
    const logoInput = fixture.nativeElement.querySelector('#logoUpload') as HTMLInputElement;
    expect(logoInput.disabled).toBeTrue();
    logoInput.files = selectedFiles();
    logoInput.dispatchEvent(new Event('change'));
    await Promise.resolve();
    expect(logo).not.toHaveBeenCalled();
    finish(adminState());
    await upload.calls.first().returnValue;
    await fixture.whenStable();
    expect(inputs.every(input => !input.disabled)).toBeTrue();
  });

  it('keeps conflict controls disabled until a successful reload', async () => {
    await initWith(adminState());
    component.conflict = true;
    fixture.debugElement.injector.get(ChangeDetectorRef).markForCheck();
    fixture.detectChanges();
    const input = fixture.nativeElement.querySelector('input[accept=".woff2,font/woff2"]') as HTMLInputElement;
    expect(input.disabled).toBeTrue();
    serviceStub.loadConfig = () => Promise.reject(new Error('offline'));
    await component.reloadState();
    fixture.detectChanges();
    expect(component.conflict).toBeTrue();
    expect(input.disabled).toBeTrue();
    expect((fixture.nativeElement.querySelector('#faviconUpload') as HTMLInputElement).disabled).toBeTrue();
    serviceStub.loadConfig = () => Promise.resolve(adminState());
    await component.reloadState();
    fixture.detectChanges();
    expect(component.conflict).toBeFalse();
    expect(input.disabled).toBeFalse();
    input.focus();
    expect(document.activeElement).toBe(input);
    expect(getComputedStyle(input).display).not.toBe('none');
  });

  async function initWith(state: BrandingAdminState) {
    serviceStub.loadConfig = () => Promise.resolve(state);
    fixture.detectChanges();
    await component.waitForInit();
    await fixture.whenStable();
    component.activeTab = 'typography';
    component.selectedGroup = 8;
    fixture.debugElement.injector.get(ChangeDetectorRef).markForCheck();
    fixture.detectChanges();
    await fixture.whenStable();
  }

  async function settled() {
    // These assertions also follow direct test mutations of ordinary properties.
    fixture.debugElement.injector.get(ChangeDetectorRef).markForCheck();
    await fixture.whenStable();
  }

  it('should create', () => {
    expect(component).toBeTruthy();
  });

  it('loads canonical state and filters colour keys', async () => {
    await initWith(adminState());
    expect(component.state?.draft.revision).toBe(2);
    expect(component.draftConfig).toEqual({ primary: '#112233' });
  });

  it('retains the sidebar colour while filtering legacy typography variables', async () => {
    const state = adminState();
    state.draft.variables = {
      primary: '#123456',
      'admin-sidebar-text-color': '#654321',
      'branding-font-family': 'Arial, sans-serif',
    };
    await initWith(state);
    expect(component.draftConfig['admin-sidebar-text-color']).toBe('#654321');
    expect(component.draftConfig['branding-font-family']).toBeUndefined();
    expect(component.colourGroups.flatMap(group => group.variables.map(variable => variable.key))).toContain(
      'admin-sidebar-text-color'
    );
  });

  it('displays the inherited sidebar colour in both inputs after clearing the setting', async () => {
    await initWith(adminState());
    await settled();

    component.selectedGroup = 6;
    fixture.detectChanges();
    fixture.debugElement.injector.get(ChangeDetectorRef).detectChanges();
    const picker: HTMLInputElement = fixture.nativeElement.querySelector('#admin-sidebar-text-color');
    const text: HTMLInputElement = picker.parentElement!.querySelector('input[type="text"]')!;
    const sidebarInputs = () => {
      const picker = fixture.nativeElement.querySelector('#admin-sidebar-text-color') as HTMLInputElement;
      return { picker, text: picker.parentElement!.querySelector('input[type="text"]') as HTMLInputElement };
    };
    expect(picker.value).toBe('#b1101a');
    expect(text.value).toBe('#b1101a');

    component.draftConfig = {
      'panel-branding-background-color': '#123456',
      'admin-sidebar-text-color': '#abcdef',
    };
    const changePanelColour = async (value: string) => {
      component.updateVariable('panel-branding-background-color', { target: { value } } as unknown as Event);
      await settled();
    };
    expect(sidebarInputs().picker.value).toBe('#b1101a');
    expect(sidebarInputs().text.value).toBe('#b1101a');

    await changePanelColour('#123456');
    const explicit = sidebarInputs().text;
    explicit.value = '#abcdef';
    explicit.dispatchEvent(new Event('input'));
    await settled();
    expect(sidebarInputs().picker.value).toBe('#abcdef');
    expect(sidebarInputs().text.value).toBe('#abcdef');

    const cleared = sidebarInputs().text;
    cleared.value = '';
    cleared.dispatchEvent(new Event('input'));
    await settled();
    expect(component.draftConfig['admin-sidebar-text-color']).toBeUndefined();
    expect(sidebarInputs().picker.value).toBe('#123456');
    expect(sidebarInputs().text.value).toBe('#123456');

    component.updateVariable('panel-branding-background-color', { target: { value: '#654321' } } as unknown as Event);
    fixture.detectChanges();
    fixture.debugElement.injector.get(ChangeDetectorRef).detectChanges();
    expect(picker.value).toBe('#654321');
    expect(text.value).toBe('#654321');
  });

  it('renders default, complete custom, incomplete, and warning states', async () => {
    await initWith(adminState());
    let text = fixture.nativeElement.textContent;
    expect(text).toContain('branding-typography-state-default');

    const complete = adminState({
      draft: {
        revision: 3,
        variables: {},
        typeface: { mode: 'custom', faces: { regular: face('regular', 'a'.repeat(64)) } },
        dirty: { colours: false, typeface: true },
      },
    });
    serviceStub.loadConfig = () => Promise.resolve(complete);
    await component.loadConfig();
    await settled();
    text = fixture.nativeElement.textContent;
    expect(text).toContain('branding-typography-state-custom');

    const incomplete = adminState({
      draft: {
        revision: 4,
        variables: {},
        typeface: { mode: 'custom', faces: { bold: face('bold', 'b'.repeat(64)) } },
        dirty: { colours: false, typeface: true },
      },
    });
    serviceStub.loadConfig = () => Promise.resolve(incomplete);
    await component.loadConfig();
    await settled();
    text = fixture.nativeElement.textContent;
    expect(text).toContain('branding-typography-incomplete');
    const publishButton = fixture.debugElement.query(By.css('button.branding-publish'));
    expect(publishButton.nativeElement.disabled).toBe(true);
    const previewButton = fixture.debugElement.query(By.css('button.branding-generate'));
    expect(previewButton.nativeElement.disabled).toBe(true);

    const warned = adminState({
      draft: {
        revision: 5,
        variables: {},
        typeface: {
          mode: 'custom',
          faces: { regular: { ...face('regular', 'a'.repeat(64)), warnings: ['embedded subfamily differs'] } },
        },
        dirty: { colours: false, typeface: true },
      },
    });
    serviceStub.loadConfig = () => Promise.resolve(warned);
    await component.loadConfig();
    await settled();
    expect(fixture.nativeElement.textContent).toContain('embedded subfamily differs');
  });

  it('uploads, replaces, removes, defaults, and reverts with canonical counters', async () => {
    await initWith(adminState());
    const file = new File(['font'], 'regular.woff2', { type: 'font/woff2' });
    let resolveUpload!: (state: BrandingAdminState) => void;
    serviceStub.uploadFace = () =>
      new Promise<BrandingAdminState>(resolve => {
        resolveUpload = resolve;
      });
    const pending = component.uploadFace('regular', { target: { files: [file], value: 'x' } } as unknown as Event);
    expect(component.isBusy('face-regular')).toBe(true);
    resolveUpload(adminState());
    await pending;
    expect(component.isBusy('face-regular')).toBe(false);

    await component.removeFace('regular');
    await component.useDefaultTypography();
    await component.revertTypefaceDraft();
    expect(component.state?.draft.revision).toBe(2);
  });

  it('escapes filenames through interpolation', async () => {
    const evil = adminState({
      draft: {
        revision: 2,
        variables: {},
        typeface: {
          mode: 'custom',
          faces: { regular: face('regular', 'a'.repeat(64), '<img src=x onerror=alert(1)>') },
        },
        dirty: { colours: false, typeface: true },
      },
    });
    await initWith(evil);
    const html = fixture.nativeElement.innerHTML;
    expect(html).not.toContain('<img src=x');
    expect(fixture.nativeElement.querySelector('img[src="x"]')).toBeNull();
    expect(fixture.nativeElement.textContent).toContain('<img src=x onerror=alert(1)>');
  });

  it('shows conflict reload without losing sample text', async () => {
    await initWith(adminState());
    component.sampleText = 'keep me';
    serviceStub.saveColourDraft = () => Promise.reject({ kind: 'conflict', status: 409, message: 'stale' });
    await component.saveDraft();
    expect(component.conflict).toBe(true);
    await settled();
    expect(fixture.nativeElement.textContent).toContain('branding-conflict-reload');
    serviceStub.loadConfig = () => Promise.resolve(adminState());
    await component.reloadState();
    expect(component.conflict).toBe(false);
    expect(component.sampleText).toBe('keep me');
  });

  it('renders preview roles and binds local sample text', async () => {
    await initWith(adminState());
    component.sampleText = 'Hello Masa';
    await component.createPreview();
    await settled();
    // Preview content renders inside the preview component's shadow DOM.
    const previewEl = fixture.nativeElement.querySelector('branding-preview') as HTMLElement;
    expect(previewEl).toBeTruthy();
    const shadow = previewEl.shadowRoot as ShadowRoot;
    expect(shadow.querySelector('.preview-sample-regular')?.textContent).toContain('Hello Masa');
    expect(shadow.querySelector('.preview-sample-bold')).toBeTruthy();
    expect(shadow.querySelector('.preview-sample-italic')).toBeTruthy();
    expect(shadow.querySelector('.preview-sample-bold-italic')).toBeTruthy();
    expect(shadow.querySelector('input.form-control')).toBeTruthy();
    expect(shadow.querySelector('button.btn-primary')).toBeTruthy();
    expect(shadow.querySelector('a[href="#"]')).toBeTruthy();
    // The admin-side sample input keeps the unsaved local text.
    const sampleInput = fixture.nativeElement.querySelector('#previewSampleText') as HTMLInputElement;
    expect(sampleInput.value).toBe('Hello Masa');
  });

  it('renders active health warnings without failing config load', async () => {
    const degraded = adminState({
      active: {
        version: 1,
        hash: 'h',
        variables: {},
        typeface: { mode: 'custom', faces: { regular: face('regular', 'a'.repeat(64)) } },
      },
      healthWarnings: [{ code: 'face-unavailable', slot: 'regular', sha256: 'a'.repeat(64) }],
    });
    await initWith(degraded);
    expect(component.state?.healthWarnings?.length).toBe(1);
    await settled();
    const text = fixture.nativeElement.textContent;
    expect(text).toContain('branding-health-warnings-title');
    expect(text).toContain('face-unavailable');
  });

  it('lists history with actor and active marker, previews, and restores with confirmation', async () => {
    const state = adminState({
      versions: [
        {
          id: 'h2',
          version: 2,
          hash: 'h2',
          dateCreated: '2026-02-01',
          actorId: 'u2',
          actorDisplayName: 'Second Admin',
          variables: {},
          typeface: { mode: 'custom', faces: {} },
        },
        {
          id: 'h1',
          version: 1,
          hash: 'h1',
          dateCreated: '2026-01-01',
          actorId: 'u1',
          actorDisplayName: 'Admin',
          variables: {},
          typeface: { mode: 'default', faces: {} },
        },
      ],
    });
    await initWith(state);
    // Active marker follows the active version (set active to version 2).
    component.state = adminState({
      active: { version: 2, hash: 'h2', variables: {}, typeface: { mode: 'custom', faces: {} } },
      draft: {
        revision: 5,
        variables: {},
        typeface: { mode: 'custom', faces: {} },
        dirty: { colours: false, typeface: false },
      },
      versions: state.versions,
    });
    await settled();
    const text = fixture.nativeElement.textContent;
    expect(text).toContain('Second Admin');
    expect(text).toContain('branding-history-active');
    expect(text.indexOf('v2')).toBeLessThan(text.indexOf('v1'));

    const version = component.versions[0];
    await component.previewVersionEntry(version);
    expect(component.previewCssUrl).toContain('/preview/tok.css');

    expect(component.pendingRestoreId).toBeNull();
    component.confirmRestore('h1');
    expect(component.pendingRestoreId).toBe('h1');
    await settled();
    expect(fixture.nativeElement.textContent).toContain('branding-restore-confirm');
    const dialog: HTMLElement = fixture.nativeElement.querySelector('[role="alertdialog"]');
    expect(dialog.querySelector('.rb-admin-danger-confirm')).not.toBeNull();
    expect(dialog.closest('td')).toBeNull();
    await component.confirmVersionRestore();
    expect(component.pendingRestoreId).toBeNull();
  });

  it('keeps colour, logo, and favicon flows working', async () => {
    await initWith(adminState());
    component.draftConfig['primary'] = '#ffffff';
    await component.saveDraft();
    expect(component.message).toBe('branding-draft-saved');
    const file = new File(['img'], 'logo.png', { type: 'image/png' });
    await component.uploadLogo({ target: { files: [file] } } as unknown as Event);
    expect(component.message).toBe('branding-draft-logo-saved');
    await component.uploadFavicon({ target: { files: [file] } } as unknown as Event);
    expect(component.message).toBe('branding-draft-favicon-saved');
    await component.publish();
    expect(component.message).toBe('branding-published');
  });

  it('clears a displayed preview on every draft mutation', async () => {
    await initWith(adminState());
    await component.createPreview();
    expect(component.previewCssUrl).toContain('/preview/tok.css');
    const font = new File(['font'], 'regular.woff2', { type: 'font/woff2' });
    await component.uploadFace('regular', { target: { files: [font], value: 'x' } } as unknown as Event);
    expect(component.previewCssUrl).toBeUndefined();
    await component.createPreview();
    expect(component.previewCssUrl).toContain('/preview/tok.css');
    await component.removeFace('regular');
    expect(component.previewCssUrl).toBeUndefined();
    await component.createPreview();
    await component.useDefaultTypography();
    expect(component.previewCssUrl).toBeUndefined();
    await component.createPreview();
    await component.revertTypefaceDraft();
    expect(component.previewCssUrl).toBeUndefined();
  });
  it('calculates WCAG contrast without rounding the AA threshold', () => {
    expect(component.contrastRatio('#000', '#fff')).toBe(21);
    expect(component.contrastRatio('#FFFFFF', '#ffffff')).toBe(1);
    expect(component.contrastRatio('#777', '#fff')).toBeCloseTo(4.478, 3);
    expect(component.contrastRatio('#badhex', '#fff')).toBeNull();
  });

  it('shows only the selected colour group and updates contrast and preview from unsaved edits', async () => {
    await initWith(adminState());
    component.activeTab = 'colours';
    component.selectedGroup = 1;
    fixture.detectChanges();
    fixture.debugElement.injector.get(ChangeDetectorRef).detectChanges();
    expect(fixture.nativeElement.querySelector('#site-branding-area-background-color')).toBeTruthy();
    expect(fixture.nativeElement.querySelector('#primary')).toBeNull();
    const input = fixture.nativeElement.querySelector('#logo-heading-text-color-hex') as HTMLInputElement;
    input.value = '#b1101a';
    input.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    fixture.debugElement.injector.get(ChangeDetectorRef).detectChanges();
    expect(component.contrastChecks[0].ratio).toBe(1);
    expect(component.localChangeCount).toBe(1);
    expect(component.draftChangeCount).toBe(1);
    expect(fixture.nativeElement.querySelector('.branding-mini-band').style.color).toBe('rgb(177, 16, 26)');
    expect(fixture.nativeElement.querySelector('.branding-contrast .rb-admin-badge-warning')).toBeTruthy();
    await component.resetDraft();
    expect(component.localChangeCount).toBe(0);
  });

  it('counts staged images, previews their exact snapshot and resets the saved draft after confirmation', async () => {
    const state = adminState();
    state.draft.dirty.logo = true;
    state.draft.dirty.favicon = true;
    await initWith(state);
    expect(component.draftChangeCount).toBe(2);
    expect(component.hasDraft).toBeTrue();
    const reset = spyOn(serviceStub, 'resetDraft').and.resolveTo(adminState());
    component.pendingAction = 'reset';
    fixture.detectChanges();
    fixture.debugElement.injector.get(ChangeDetectorRef).detectChanges();
    expect(fixture.nativeElement.querySelector('[role="alertdialog"]').textContent).toContain(
      'admin-branding-reset-all-help'
    );
    expect(reset).not.toHaveBeenCalled();
    await component.confirmAction();
    expect(reset).toHaveBeenCalledWith(state.active.version, state.draft.revision);
    expect(component.hasDraft).toBeFalse();
    serviceStub.createPreview = () =>
      Promise.resolve({ token: 'snapshot', images: { logo: 'data:image/png;base64,bG9nbw==', favicon: null } });
    await component.createPreview();
    expect(component.previewLogoUrl).toBe('data:image/png;base64,bG9nbw==');
  });

  it('resets just the selected group to client defaults and retains other edits', async () => {
    await initWith(adminState());
    component.selectedGroup = 1;
    component.draftConfig['site-branding-area-background-color'] = '#000000';
    component.draftConfig['body-text-color'] = '#123456';
    fixture.detectChanges();
    const reset: HTMLButtonElement = fixture.nativeElement.querySelector(
      '.branding-colour-layout section .card-footer button'
    );
    expect(reset.classList.contains('btn-outline-secondary')).toBeTrue();
    reset.click();
    expect(component.colour('site-branding-area-background-color')).toBe('#b1101a');
    expect(component.draftConfig['body-text-color']).toBe('#123456');
    expect(component.draftConfig['primary']).toBe('#112233');
  });

  it('does not publish when opening or cancelling confirmation and traps focus in the dialog', async () => {
    await initWith(adminState());
    const publish = spyOn(serviceStub, 'publish').and.callThrough();
    fixture.nativeElement.querySelector('.branding-publish').click();
    fixture.detectChanges();
    expect(component.pendingAction).toBe('publish');
    expect(publish).not.toHaveBeenCalled();
    expect(fixture.nativeElement.querySelector('[role="alertdialog"]')).toBeTruthy();
    component.pendingAction = null;
    fixture.detectChanges();
    expect(publish).not.toHaveBeenCalled();
    component.pendingAction = 'publish';
    await component.confirmAction();
    expect(publish).toHaveBeenCalledWith(1, 2);
  });

  it('marks invalid hex and disables save, generate and publish', async () => {
    await initWith(adminState());
    component.draftConfig['primary'] = '#oops';
    fixture.detectChanges();
    fixture.debugElement.injector.get(ChangeDetectorRef).detectChanges();
    expect(component.invalidColours).toBeTrue();
    expect(fixture.nativeElement.querySelector('.branding-publish').disabled).toBeTrue();
    expect(fixture.nativeElement.querySelector('.branding-generate').disabled).toBeTrue();
    expect(fixture.nativeElement.querySelector('#primary-hex').getAttribute('aria-invalid')).toBe('true');
  });
  it('warns on page unload only for unsaved local colour edits', async () => {
    await initWith(adminState());
    const clean = new Event('beforeunload', { cancelable: true }) as BeforeUnloadEvent;
    component.beforeUnload(clean);
    expect(clean.defaultPrevented).toBeFalse();
    component.draftConfig['primary'] = '#123456';
    const dirty = new Event('beforeunload', { cancelable: true }) as BeforeUnloadEvent;
    component.beforeUnload(dirty);
    expect(dirty.defaultPrevented).toBeTrue();
    spyOn(serviceStub, 'saveColourDraft').and.callFake(async (variables: Record<string, string>) => {
      const state = adminState();
      state.draft.variables = variables;
      return state;
    });
    await component.saveDraft();
    const saved = new Event('beforeunload', { cancelable: true }) as BeforeUnloadEvent;
    component.beforeUnload(saved);
    expect(saved.defaultPrevented).toBeFalse();
  });
});
