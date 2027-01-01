import { TestBed } from '@angular/core/testing';
import { TranslationService } from '@researchdatabox/portal-ng-common';
import { FigshareAdminApiService } from '@researchdatabox/portal-ng-common/figshare-admin';
import { EMPTY, NEVER, of } from 'rxjs';
import { AdminFigshareSyncComponent } from './admin-figshare-sync.component';

describe('Figshare synchronisation page', () => {
  const base = '/repository/brand/research';
  const labels: Record<string, string> = {
    'admin-nav-figshare-sync': 'Figshare synchronisation',
  };

  async function mount() {
    TestBed.configureTestingModule({
      imports: [AdminFigshareSyncComponent],
      providers: [
        {
          provide: FigshareAdminApiService,
          useValue: {
            portalContext$: of(base),
            queue: () => NEVER,
          },
        },
        {
          provide: TranslationService,
          useValue: {
            brandingAndPortalUrl: base,
            waitForInit: async () => {},
            isInitializing: () => false,
            translationChanges$: EMPTY,
            t: (key: string) => labels[key] ?? key,
          },
        },
      ],
    });
    const fixture = TestBed.createComponent(AdminFigshareSyncComponent);
    const host: HTMLElement = fixture.nativeElement;
    fixture.detectChanges();
    await fixture.componentInstance.waitForInit();
    fixture.detectChanges();
    return host;
  }

  it('renders a translated heading, scoped links and the queue directly', async () => {
    const host = await mount();
    expect(host.querySelector('h1')?.textContent).toBe(labels['admin-nav-figshare-sync']);
    expect(host.querySelector('nav a')?.getAttribute('href')).toBe(base + '/admin');
    expect(host.querySelector('header a')?.getAttribute('href')).toBe(
      base + '/admin/appconfig/edit/figsharePublishing'
    );
    expect(host.querySelector('[role=tablist], [role=tabpanel]')).toBeNull();
    expect(host.querySelector('rb-figshare-queue')?.textContent).toContain('figshare-admin-queue-loading');
    expect(host.querySelector('header button')?.textContent).toContain('figshare-admin-queue-refresh');
  });
});
