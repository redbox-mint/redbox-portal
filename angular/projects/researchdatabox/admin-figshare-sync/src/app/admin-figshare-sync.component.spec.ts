import { TestBed } from '@angular/core/testing';
import { FigshareAdminApiService, TranslationService } from '@researchdatabox/portal-ng-common';
import { EMPTY, NEVER, of } from 'rxjs';
import { AdminFigshareSyncComponent } from './admin-figshare-sync.component';

describe('Figshare synchronisation page', () => {
  const base = '/repository/brand/research';
  const labels: Record<string, string> = {
    'admin-nav-figshare-sync': 'Figshare synchronisation',
    'figshare-admin-tab-queue': 'Sync queue',
    'figshare-admin-tab-migration': 'Migration',
  };

  async function mount(migration?: string) {
    TestBed.configureTestingModule({
      imports: [AdminFigshareSyncComponent],
      providers: [{ provide: FigshareAdminApiService, useValue: {
        portalContext$: of(base), queue: () => NEVER
      } }, { provide: TranslationService, useValue: {
        brandingAndPortalUrl: base, waitForInit: async () => {}, isInitializing: () => false,
        translationChanges$: EMPTY, t: (key: string) => labels[key] ?? key
      } }]
    });
    const fixture = TestBed.createComponent(AdminFigshareSyncComponent);
    const host: HTMLElement = fixture.nativeElement;
    if (migration !== undefined) host.dataset['migrationEnabled'] = migration;
    fixture.detectChanges();
    await fixture.componentInstance.waitForInit();
    fixture.detectChanges();
    return { host, fixture };
  }

  it('renders a translated heading, scoped links and only the queue by default', async () => {
    const { host } = await mount();
    expect(host.querySelector('h1')?.textContent).toBe(labels['admin-nav-figshare-sync']);
    expect(host.querySelector('nav a')?.getAttribute('href')).toBe(base + '/admin');
    expect(host.querySelector('header a')?.getAttribute('href')).toBe(base + '/admin/appconfig/edit/figsharePublishing');
    expect(host.querySelectorAll('[role=tab]').length).toBe(1);
    expect(host.querySelector('[role=tab]')?.textContent?.trim()).toBe('Sync queue');
    expect(host.querySelectorAll('[role=tabpanel]').length).toBe(1);
    expect(host.querySelector('[role=tabpanel]')?.textContent).toContain('figshare-admin-queue-loading');
  });

  it('omits the migration tab and panel for an explicit false flag', async () => {
    const { host } = await mount('false');
    expect(host.querySelector('#figshare-tab-migration, #figshare-panel-migration')).toBeNull();
  });

  it('moves focus, selection and the visible panel together with arrow keys and Home', async () => {
    const { host, fixture } = await mount('true');
    const tabs = host.querySelectorAll<HTMLButtonElement>('[role=tab]');
    expect(tabs.length).toBe(2);
    expect(tabs[1].textContent?.trim()).toBe('Migration');
    function checkTab(selected: number) {
      tabs.forEach((tab, index) => {
        const panel = host.querySelector<HTMLElement>('#' + tab.getAttribute('aria-controls'))!;
        expect(tab.type).toBe('button');
        expect(tab.getAttribute('aria-selected')).toBe(String(index === selected));
        expect(tab.tabIndex).toBe(index === selected ? 0 : -1);
        expect(panel.getAttribute('aria-labelledby')).toBe(tab.id);
        expect(panel.hidden).toBe(index !== selected);
        expect(panel.tabIndex).toBe(0);
      });
      expect(document.activeElement).toBe(tabs[selected]);
    }
    tabs[0].focus();
    checkTab(0);
    tabs[0].dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    fixture.detectChanges();
    checkTab(1);
    tabs[1].dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true }));
    fixture.detectChanges();
    checkTab(0);
  });
});
