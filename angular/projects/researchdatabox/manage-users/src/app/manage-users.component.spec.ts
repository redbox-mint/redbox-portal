import { HttpErrorResponse } from '@angular/common/http';
import { CommonModule } from '@angular/common';
import { A11yModule, CdkTrapFocus } from '@angular/cdk/a11y';
import { HttpRequest, provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import {
  AdminPagerComponent,
  AdminDiscardDialogComponent,
  AdminModalDirective,
  AdminCountPipe,
} from '@researchdatabox/portal-ng-common';
import { By } from '@angular/platform-browser';
import { TestBed, ComponentFixture, fakeAsync, tick } from '@angular/core/testing';
import { ManageUsersComponent } from './manage-users.component';
import {
  ApplicationRef,
  Directive,
  inject,
  ChangeDetectorRef,
  InjectionToken,
  Injector,
  NgZone,
  runInInjectionContext,
} from '@angular/core';
import { APP_BASE_HREF } from '@angular/common';
import { FormsModule, FormBuilder, ReactiveFormsModule } from '@angular/forms';
import {
  UtilityService,
  LoggerService,
  TranslationService,
  ConfigService,
  UserService,
  I18NextPipe,
  AdminDatePipe,
} from '@researchdatabox/portal-ng-common';
import { getStubConfigService, getStubTranslationService, getStubUserService } from '@researchdatabox/portal-ng-common';
import { ModalDirective, ModalModule } from 'ngx-bootstrap/modal';

// Subscribe at creation, before the scheduled initial show or any close action.
@Directive({ selector: '[bsModal]', standalone: true })
class ModalLifetime {
  readonly modal = inject(ModalDirective);
  readonly shown = new Promise<void>(resolve => this.modal.onShown.subscribe(() => resolve()));
  readonly hidden = new Promise<void>(resolve => this.modal.onHidden.subscribe(() => resolve()));

  async close(): Promise<void> {
    await this.shown;
    if (this.modal.isShown) this.modal.hide();
    await this.hidden;
  }
}

function dialog(
  fixture: ComponentFixture<ManageUsersComponent>,
  key: 'userDetailsModal' | 'userNewModal' | 'userActionModal' | 'userAuditModal'
): ModalLifetime {
  if (!fixture.componentInstance[key]) fixture.debugElement.injector.get(ChangeDetectorRef).detectChanges();
  const modal = fixture.componentInstance[key];
  return fixture.debugElement
    .queryAll(By.directive(ModalLifetime))
    .map(element => element.injector.get(ModalLifetime))
    .find(lifetime => lifetime.modal === modal)!;
}

let configService: any;
let userService: any;
let translationService: any;
let fixtures: ComponentFixture<ManageUsersComponent>[] = [];
const username = 'testUser';
const password = 'very-scary-password';
const HTTP_USER_SERVICE = new InjectionToken<UserService>('HTTP_USER_SERVICE');
const isUserPageRequest = (request: HttpRequest<unknown>): boolean => request.url.endsWith('/admin/users/get');

const baseRolesData = [
  {
    name: 'Admin',
    id: '123',
  },
];

const baseUsersData = [
  {
    name: 'Local Admin',
    username: 'admin',
    type: 'local',
    userid: 'ABC123',
    id: 'ABC123',
    email: '',
    accountLinkState: 'active',
    linkedAccountCount: 1,
    effectivePrimaryUsername: 'admin',
    passwords: { password: '', confirmPassword: '' },
    roles: [
      {
        name: 'Admin',
        id: '123',
      },
    ],
  },
  {
    name: 'Alias User',
    username: 'alias',
    type: 'local',
    userid: 'ALIAS123',
    id: 'ALIAS123',
    email: 'alias@example.com',
    accountLinkState: 'linked-alias',
    linkedPrimaryUserId: 'ABC123',
    effectivePrimaryUsername: 'admin',
    passwords: { password: '', confirmPassword: '' },
    roles: [],
  },
];

const baseAuditRecords = [
  {
    id: 'audit-1',
    timestamp: '2026-03-27T10:00:00.000Z',
    action: 'login',
    actor: { username: 'admin', name: 'Local Admin', email: 'admin@example.com' },
    details: 'User logged in',
    parsedAdditionalContext: { ip: '127.0.0.1' },
    rawAdditionalContext: '{"ip":"127.0.0.1"}',
    parseError: false,
  },
  {
    id: 'audit-2',
    timestamp: '2026-03-27T11:00:00.000Z',
    action: 'link-accounts',
    actor: { username: 'admin-user' },
    details: 'This account was chosen as the primary account during account linking',
    parsedAdditionalContext: { primaryUserId: 'ABC123', secondaryUserId: 'ALIAS123' },
    rawAdditionalContext: '{"primaryUserId":"ABC123","secondaryUserId":"ALIAS123"}',
    parseError: false,
  },
  {
    id: 'audit-3',
    timestamp: '2026-03-27T12:00:00.000Z',
    action: 'link-accounts',
    actor: { username: 'admin-user' },
    details: 'Account linking event',
    parsedAdditionalContext: null,
    rawAdditionalContext: '[REDACTED_UNPARSEABLE_AUDIT_CONTEXT]',
    parseError: true,
  },
];

let rolesData: any[];
let usersData: any[];
let auditRecords: any[];

function cloneTestData<T>(value: T): T {
  return JSON.parse(JSON.stringify(value));
}
describe('ManageUsersComponent', () => {
  beforeEach(async () => {
    rolesData = cloneTestData(baseRolesData);
    usersData = cloneTestData(baseUsersData);
    auditRecords = cloneTestData(baseAuditRecords);
    configService = getStubConfigService();
    translationService = getStubTranslationService({
      'admin-retry': 'Retry',
      'manage-users-audit-event-login': 'User logged in',
      'manage-users-audit-event-logout': 'User logged out',
      'manage-users-audit-event-disable': 'Admin disabled this account',
      'manage-users-audit-event-enable': 'Admin enabled this account',
      'manage-users-audit-event-link-primary': 'This account was chosen as the primary account during account linking',
      'manage-users-audit-event-link-secondary': 'This account was linked as a secondary alias to another account',
      'manage-users-audit-event-link-generic': 'Account linking event',
      'manage-users-account-status-active': 'Active',
      'manage-users-account-status-primary': 'Primary',
      'manage-users-account-status-linked-alias': 'Linked',
      'manage-users-account-status-primary-user': 'Primary: {{primaryUsername}}',
      'manage-users-account-status-disabled-via-primary': 'Disabled via {{primaryUsername}}',
      'manage-users-account-status-disabled': 'Disabled',
      'manage-users-link-no-results': 'No matching accounts found.',
      'manage-users-link-failed': 'Failed to link accounts.',
      'manage-users-link-search-failed': 'Failed to search accounts.',
      'manage-users-link-select-candidate': 'Select an account to link.',
      'manage-users-link-success': 'Accounts linked successfully.',
      'manage-users-link-success-roles-merged': '{{count}} roles merged',
      'manage-users-link-success-records-rewritten': '{{count}} records rewritten',
      'manage-users-disable-success': 'User disabled successfully.',
      'manage-users-enable-success': 'User enabled successfully.',
    });
    userService = getStubUserService(username, password, {}, usersData, rolesData);
    userService.getUserAudit = jasmine.createSpy('getUserAudit').and.callFake((userId: string) =>
      Promise.resolve({
        user: usersData.find(user => user.id === userId) || usersData[0],
        records: auditRecords,
        summary: { returnedCount: auditRecords.length, truncated: false },
      })
    );
    const testModule = TestBed.configureTestingModule({
      declarations: [ManageUsersComponent],
      imports: [
        ModalLifetime,
        AdminPagerComponent,
        AdminDiscardDialogComponent,
        AdminModalDirective,
        CommonModule,
        A11yModule,
        AdminCountPipe,
        FormsModule,
        ReactiveFormsModule,
        I18NextPipe,
        AdminDatePipe,
        ModalModule,
      ],
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        FormBuilder,
        {
          provide: APP_BASE_HREF,
          useValue: 'base',
        },
        LoggerService,
        UtilityService,
        {
          provide: TranslationService,
          useValue: translationService,
        },
        {
          provide: ConfigService,
          useValue: configService,
        },
        {
          provide: UserService,
          useFactory: () => userService,
        },
        {
          provide: HTTP_USER_SERVICE,
          useClass: UserService,
        },
      ],
    });

    TestBed.inject(FormBuilder);
    await testModule.compileComponents();
  });

  afterEach(async () => {
    for (const fixture of fixtures) {
      if (fixture.componentRef.hostView.destroyed) continue;
      // The confirmation is rendered after its parent editor.
      for (const element of fixture.debugElement.queryAll(By.directive(ModalLifetime)).reverse()) {
        await element.injector.get(ModalLifetime).close();
      }
      await fixture.whenStable();
      fixture.destroy();
    }
    fixtures = [];
  });

  function createFixture(): ComponentFixture<ManageUsersComponent> {
    const fixture = TestBed.createComponent(ManageUsersComponent);
    fixtures.push(fixture);
    return fixture;
  }

  async function createComponent(): Promise<{
    fixture: ComponentFixture<ManageUsersComponent>;
    app: ManageUsersComponent;
  }> {
    const fixture = createFixture();
    const app = fixture.componentInstance;
    fixture.detectChanges();
    await app.waitForInit();
    await fixture.whenStable();
    fixture.detectChanges();
    return { fixture, app };
  }

  function createBareComponent(): ManageUsersComponent {
    const injector = Injector.create({
      providers: [
        {
          provide: ChangeDetectorRef,
          useValue: {
            detectChanges: () => undefined,
            markForCheck: () => undefined,
          },
        },
        {
          provide: ApplicationRef,
          useValue: {
            destroyed: false,
            tick: () => undefined,
          },
        },
        {
          provide: NgZone,
          useValue: TestBed.inject(NgZone),
        },
      ],
      parent: TestBed.inject(Injector),
    });

    return runInInjectionContext(
      injector,
      () =>
        new ManageUsersComponent(
          TestBed.inject(LoggerService),
          TestBed.inject(TranslationService),
          TestBed.inject(UserService),
          TestBed.inject(FormBuilder)
        )
    );
  }

  function startHttpLoad() {
    userService = TestBed.inject(HTTP_USER_SERVICE);
    const http = TestBed.inject(HttpTestingController);
    const fixture = TestBed.createComponent(ManageUsersComponent);
    fixture.detectChanges();
    tick();
    return { fixture, app: fixture.componentInstance, http };
  }

  function userPage(page = 1, numFound = usersData.length) {
    return { records: usersData, summary: { page, start: (page - 1) * 25, numFound }, roleCounts: {} };
  }

  function finishHttpLoad(fixture: ComponentFixture<ManageUsersComponent>, http: HttpTestingController) {
    http.expectOne(request => request.url.endsWith('/admin/roles/get')).flush(rolesData);
    http.expectOne(request => request.url.endsWith('/admin/users/options')).flush({ signInMethods: ['local'] });
    http.expectOne(isUserPageRequest).flush(userPage());
    tick();
    fixture.detectChanges();
    tick();
  }

  function enterSearchText(fixture: ComponentFixture<ManageUsersComponent>, text: string) {
    const input: HTMLInputElement = fixture.nativeElement.querySelector('#manage-users-search');
    input.value = text;
    input.dispatchEvent(new Event('input'));
  }

  it('starts the first users page while roles and sign-in methods are still pending', fakeAsync(() => {
    const { app, http } = startHttpLoad();
    const roles = http.expectOne(request => request.url.endsWith('/admin/roles/get'));
    const options = http.expectOne(request => request.url.endsWith('/admin/users/options'));
    const page = http.expectOne(isUserPageRequest);
    expect(page.request.params.get('page')).toBe('1');
    expect(page.request.params.has('role')).toBeFalse();
    expect(page.request.params.has('signIn')).toBeFalse();

    page.flush(userPage());
    tick();
    expect(app.totalUsers).toBe(usersData.length);
    expect(app.loadPending).toBeTrue();
    roles.flush(rolesData);
    options.flush({ signInMethods: ['local'] });
    tick();
    expect(app.loadPending).toBeFalse();
    expect(app.allRoles).toEqual(rolesData);
    expect(app.signInMethods).toEqual(['local']);
    http.verify();
  }));

  it('debounces rapid typing to one trimmed request and skips an unchanged query', fakeAsync(() => {
    const { fixture, app, http } = startHttpLoad();
    finishHttpLoad(fixture, http);
    app.changePage(2);
    http.expectOne(isUserPageRequest).flush(userPage(2, 50));
    tick();

    enterSearchText(fixture, 'h');
    tick(100);
    enterSearchText(fixture, 'har');
    tick(100);
    enterSearchText(fixture, ' harrison ');
    tick(299);
    http.expectNone(isUserPageRequest);
    tick(1);

    const page = http.expectOne(isUserPageRequest);
    expect(page.request.params.get('query')).toBe('harrison');
    expect(page.request.params.get('page')).toBe('1');
    page.flush(userPage(1, 1));
    tick();
    enterSearchText(fixture, 'harrison');
    tick(300);
    http.expectNone(isUserPageRequest);
    http.verify();
  }));

  it('applies a pending search at page one when Next is clicked', fakeAsync(() => {
    const { fixture, app, http } = startHttpLoad();
    finishHttpLoad(fixture, http);
    app.changePage(2);
    http.expectOne(isUserPageRequest).flush(userPage(2, 75));
    tick();
    fixture.detectChanges();

    enterSearchText(fixture, 'harrison');
    tick(100);
    const next: HTMLButtonElement = fixture.nativeElement.querySelector('rb-admin-pager li:last-child button');
    next.click();

    const search = http.expectOne(isUserPageRequest);
    expect(search.request.params.get('query')).toBe('harrison');
    expect(search.request.params.get('page')).toBe('1');
    search.flush(userPage(1, 1));
    tick(300);
    expect(app.page).toBe(1);
    http.verify();
  }));

  it('applies a pending filter at page one when the search text returns to the displayed text', fakeAsync(() => {
    const { fixture, app, http } = startHttpLoad();
    finishHttpLoad(fixture, http);
    enterSearchText(fixture, 'smith');
    tick(300);
    http.expectOne(isUserPageRequest).flush(userPage(1, 75));
    tick();
    app.changePage(2);
    http.expectOne(isUserPageRequest).flush(userPage(2, 75));
    tick();
    fixture.detectChanges();

    app.roleFilter = 'Admin';
    app.onFilterChange();
    const roleRequest = http.expectOne(isUserPageRequest);
    enterSearchText(fixture, 'smiths');
    expect(roleRequest.cancelled).toBeTrue();
    enterSearchText(fixture, 'smith');
    tick(100);
    app.changePage(3);

    const applied = http.expectOne(isUserPageRequest);
    expect(applied.request.params.get('query')).toBe('smith');
    expect(applied.request.params.get('role')).toBe('Admin');
    expect(applied.request.params.get('page')).toBe('1');
    applied.flush(userPage(1, 1));
    tick(300);
    http.verify();
  }));

  it('cancels in-flight users requests at the next keystroke and on destroy', fakeAsync(() => {
    const { fixture, app, http } = startHttpLoad();
    finishHttpLoad(fixture, http);
    enterSearchText(fixture, 'har');
    tick(300);
    const first = http.expectOne(isUserPageRequest);
    const displayedRows = app.filteredUsers;
    enterSearchText(fixture, 'harrison');
    expect(first.cancelled).toBeTrue();
    expect(app.usersLoading).toBeFalse();
    expect(() => first.flush({ ...userPage(), records: [] })).toThrowError(/cancelled/);
    expect(() => first.flush(null, { status: 500, statusText: 'Server error' })).toThrowError(/cancelled/);
    expect(app.filteredUsers).toBe(displayedRows);
    expect(app.updateDetailsMsg).toBe('');
    tick(299);
    http.expectNone(isUserPageRequest);
    tick(1);
    const second = http.expectOne(isUserPageRequest);
    expect(app.usersLoading).toBeTrue();

    fixture.destroy();
    expect(second.cancelled).toBeTrue();
    expect(app.usersLoading).toBeFalse();
    http.verify();
  }));

  it('refreshes the displayed page after a failed page change', fakeAsync(() => {
    const { fixture, app, http } = startHttpLoad();
    finishHttpLoad(fixture, http);
    app.changePage(2);
    http.expectOne(isUserPageRequest).flush(userPage(2, 75));
    tick();
    app.changePage(3);
    http.expectOne(isUserPageRequest).flush(null, { status: 500, statusText: 'Server error' });
    tick();
    expect(app.page).toBe(2);

    void app.refreshUsers().catch(() => undefined);
    const refresh = http.expectOne(isUserPageRequest);
    expect(refresh.request.params.get('page')).toBe('2');
    refresh.flush(userPage(2, 75));
    tick();
    expect(app.page).toBe(2);
    http.verify();
  }));

  it('clears a previous user-list load error after a later search succeeds', fakeAsync(() => {
    const { fixture, app, http } = startHttpLoad();
    finishHttpLoad(fixture, http);
    enterSearchText(fixture, 'har');
    tick(300);
    http.expectOne(isUserPageRequest).flush(null, { status: 500, statusText: 'Server error' });
    expect(app.updateDetailsMsg).toBe(translationService.t('admin-users-load-error'));

    enterSearchText(fixture, 'harrison');
    tick(300);
    http.expectOne(isUserPageRequest).flush(userPage());
    expect(app.updateDetailsMsg).toBe('');
    http.verify();
  }));

  it('settles awaited user refreshes when superseded or destroyed', fakeAsync(() => {
    const { fixture, app, http } = startHttpLoad();
    finishHttpLoad(fixture, http);
    const superseded = jasmine.createSpy('superseded refresh');
    void app.refreshUsers().then(superseded);
    const first = http.expectOne(isUserPageRequest);
    enterSearchText(fixture, 'harrison');
    tick();
    expect(first.cancelled).toBeTrue();
    expect(superseded).toHaveBeenCalledOnceWith(undefined);

    const destroyed = jasmine.createSpy('destroyed refresh');
    void app.refreshUsers().then(destroyed);
    const second = http.expectOne(isUserPageRequest);
    fixture.destroy();
    tick();
    expect(second.cancelled).toBeTrue();
    expect(destroyed).toHaveBeenCalledOnceWith(undefined);
    http.verify();
  }));

  it('requests filter, sort and page changes immediately', fakeAsync(() => {
    const { fixture, app, http } = startHttpLoad();
    finishHttpLoad(fixture, http);

    enterSearchText(fixture, 'admin');
    app.roleFilter = 'Admin';
    app.onFilterChange();
    const filtered = http.expectOne(isUserPageRequest);
    expect(filtered.request.params.get('query')).toBe('admin');
    expect(filtered.request.params.get('role')).toBe('Admin');

    app.sortUsers();
    const sorted = http.expectOne(isUserPageRequest);
    expect(filtered.cancelled).toBeTrue();
    expect(sorted.request.params.get('order')).toBe('desc');
    sorted.flush(userPage(1, 150));

    app.changePage(2);
    const paged = http.expectOne(isUserPageRequest);
    expect(paged.request.params.get('page')).toBe('2');
    expect(paged.request.params.get('role')).toBe('Admin');
    expect(paged.request.params.get('order')).toBe('desc');
    paged.flush(userPage(2, 150));
    tick(300);
    expect(app.totalPages).toBe(6);
    expect(app.pageStart).toBe(26);
    http.verify();
  }));

  it('clears the search immediately and drops pending text', fakeAsync(() => {
    const { fixture, http } = startHttpLoad();
    finishHttpLoad(fixture, http);

    enterSearchText(fixture, 'har');
    tick(300);
    const first = http.expectOne(isUserPageRequest);
    enterSearchText(fixture, 'harrison');
    enterSearchText(fixture, '');

    const cleared = http.expectOne(isUserPageRequest);
    expect(first.cancelled).toBeTrue();
    expect(cleared.request.params.has('query')).toBeFalse();
    cleared.flush(userPage());
    tick(300);
    http.verify();
  }));

  it('reloads the same query immediately after a successful disable', fakeAsync(() => {
    const { fixture, app, http } = startHttpLoad();
    finishHttpLoad(fixture, http);
    app.onSearchChange('admin');
    tick(300);
    const original = http.expectOne(isUserPageRequest);
    original.flush(userPage());

    void app.disableUser(app.allUsers[0]);
    http
      .expectOne(request => request.url.endsWith('/admin/users/ABC123/disable'))
      .flush({ status: true, message: 'ok' });
    tick();
    const refreshed = http.expectOne(isUserPageRequest);
    expect(refreshed.request.urlWithParams).toBe(original.request.urlWithParams);
    refreshed.flush({ ...userPage(1, 0), records: [] });
    tick();
    expect(app.totalUsers).toBe(0);
    http.verify();
  }));

  it('keeps the displayed users after a request error and can retry the same query', fakeAsync(() => {
    const { fixture, app, http } = startHttpLoad();
    finishHttpLoad(fixture, http);
    app.toggleShowDisabled();
    http.expectOne(isUserPageRequest).flush({}, { status: 500, statusText: 'Server error' });
    tick();

    expect(app.usersLoading).toBeFalse();
    expect(app.filteredUsers.length).toBe(usersData.length);
    expect(app.updateDetailsMsgType).toBe('danger');
    expect(app.updateDetailsMsg).toBe('admin-users-load-error');
    app.onFilterChange();
    http.expectOne(isUserPageRequest).flush(userPage());
    tick();
    http.verify();
  }));

  for (const readMethod of ['getBrandRoles', 'getUserOptions', 'getUsers']) {
    it(`shows an initial ${readMethod} error and recovers with retry`, async () => {
      const original = userService[readMethod].bind(userService);
      const read = spyOn(userService, readMethod).and.rejectWith({ status: 403 });
      configService.refreshConfig = jasmine.createSpy('refreshConfig').and.resolveTo({});
      const fixture = TestBed.createComponent(ManageUsersComponent);
      const component = fixture.componentInstance;
      const waiting = expectAsync(component.waitForInit()).toBeRejected();
      fixture.detectChanges();
      await waiting;
      fixture.detectChanges();
      expect(component.loadPending).toBeFalse();
      expect(fixture.nativeElement.textContent).toContain('Sign in again');
      expect(fixture.nativeElement.textContent).toContain('Retry');
      read.and.callFake(original);
      await component.retryLoad();
      await component.waitForInit();
      expect(component.loadError).toBe('');
      expect(component.allRoles.length).toBe(baseRolesData.length);
      expect(configService.refreshConfig).toHaveBeenCalled();
      fixture.destroy();
    });
  }

  it('should create the app and perform testing of basic functions', async () => {
    const app = createBareComponent();
    expect(app).toBeTruthy();
    app.allRoles = rolesData as any;
    app.allUsers = usersData as any;
    app.filteredUsers = usersData as any;
    expect(app.allRoles.length).toBeGreaterThan(0);
    expect(app.allUsers.length).toBeGreaterThan(0);
    app.newUser();
    expect(app.isNewUserModalShown).toEqual(true);
    app.hideNewUserModal();
    app.onNewUserHidden();
    expect(app.isNewUserModalShown).toEqual(false);
    app.editUser('admin');
    expect(app.isDetailsModalShown).toEqual(true);
    app.hideDetailsModal();
    app.onDetailsModalHidden();
    expect(app.isDetailsModalShown).toEqual(false);
    await app.updateUserSubmit(usersData[0] as any, true);
    expect(app.currentUser).not.toBeNull();
    if (app.currentUser == null) {
      fail('Expected currentUser to be set after editing a user');
      return;
    }
    expect(app.currentUser.roles.length).toBeGreaterThan(0);
    await app.newUserSubmit(usersData[0] as any, true);
    expect(app.currentUser.roles.length).toBeGreaterThan(0);
  });

  it('should filter users by name', fakeAsync(() => {
    const app = createBareComponent();
    app.allUsers = usersData as any;
    app.filteredUsers = usersData as any;
    app.searchFilter.name = 'Local Admin';
    app.onFilterChange();
    tick();
    expect(app.filteredUsers.length).toBeGreaterThan(0);
    expect(app.filteredUsers[0].name).toBe('Local Admin');
  }));

  it('shows a generated API key, then removes it after revocation', async () => {
    const { fixture, app } = await createComponent();
    app.editUser('admin');
    fixture.detectChanges();
    await dialog(fixture, 'userDetailsModal').shown;
    const generate = spyOn(userService, 'genKey').and.resolveTo({ status: true, message: 'generated-token' });
    const revoke = spyOn(userService, 'revokeKey').and.resolveTo({ status: true, message: 'revoked' });

    await app.genKey('ABC123');
    await fixture.whenStable();
    fixture.detectChanges();
    expect(generate).toHaveBeenCalledOnceWith('ABC123');
    expect(app.showToken).toBeTrue();
    expect(app.currentUser?.token).toBe('generated-token');
    expect(app.updateDetailsMsg).toBe('admin-users-key-generated');
    expect(document.body.querySelector('.mu-token-display')?.textContent).toContain('generated-token');

    app.requestUserAction('revoke', app.currentUser!);
    fixture.detectChanges();
    await dialog(fixture, 'userActionModal').shown;
    const closed = dialog(fixture, 'userActionModal').hidden;
    await app.confirmUserAction();
    await closed;
    await fixture.whenStable();
    fixture.detectChanges();
    expect(revoke).toHaveBeenCalledOnceWith('ABC123');
    expect(app.currentUser?.token).toBe('');
    expect(app.updateDetailsMsg).toBe('admin-users-key-revoked');
    expect(document.body.querySelector('.mu-token-display')).toBeNull();
  });

  it('keeps the current token and reports an API key failure', async () => {
    const { fixture, app } = await createComponent();
    app.editUser('admin');
    fixture.detectChanges();
    await dialog(fixture, 'userDetailsModal').shown;
    app.currentUser!.token = 'existing-token';
    spyOn(userService, 'genKey').and.resolveTo({ status: false, message: 'Generation denied' });
    spyOn(userService, 'revokeKey').and.resolveTo({ status: false, message: 'Revocation denied' });

    await app.genKey('ABC123');
    await fixture.whenStable();
    expect(app.currentUser?.token).toBe('existing-token');
    expect(app.updateDetailsMsg).toBe('Generation denied');
    expect(app.updateDetailsMsgType).toBe('danger');

    app.requestUserAction('revoke', app.currentUser!);
    fixture.detectChanges();
    await dialog(fixture, 'userActionModal').shown;
    await app.confirmUserAction();
    await fixture.whenStable();
    expect(app.currentUser?.token).toBe('existing-token');
    expect(app.actionError).toBe('Revocation denied');
    expect(app.actionPending).toBeFalse();
  });

  it('should open the audit modal, fetch records, and render them', async () => {
    const app = createBareComponent();

    await app.viewAudit(usersData[0] as any);

    expect(userService.getUserAudit).toHaveBeenCalledWith('ABC123');
    expect(app.isAuditModalShown).toBeTrue();
    expect(app.auditModalUser?.id).toBe('ABC123');
    expect(app.auditRecords.length).toBe(auditRecords.length);
    expect(app.getAuditDetailsLabel(auditRecords[0] as any)).toBe('User logged in');
  });

  it('should render loading, empty, truncated, and error audit states', async () => {
    const { fixture, app } = await createComponent();
    let resolveAudit!: (response: any) => void;
    userService.getUserAudit.and.returnValue(
      new Promise(resolve => {
        resolveAudit = resolve;
      })
    );
    const button = Array.from(fixture.nativeElement.querySelectorAll('button') as NodeListOf<HTMLButtonElement>).find(
      item => item.textContent?.includes('manage-users-audit-action')
    )!;
    button.click();
    fixture.detectChanges();
    await dialog(fixture, 'userAuditModal').shown;
    await fixture.whenStable();
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('manage-users-audit-loading');

    resolveAudit({ records: [], summary: { returnedCount: 0, truncated: false } });
    await fixture.whenStable();
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('manage-users-audit-empty');

    userService.getUserAudit.and.resolveTo({ records: [], summary: { returnedCount: 100, truncated: true } });
    await app.viewAudit(usersData[0] as any);
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('manage-users-audit-truncated');

    const logError = spyOn(TestBed.inject(LoggerService), 'error');
    const auditFailure = new Error('failed');
    userService.getUserAudit.and.rejectWith(auditFailure);
    await app.viewAudit(usersData[0] as any);
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('failed');
    expect(logError.calls.allArgs()).toEqual([['Failed to load user audit:', auditFailure]]);
    expect(logError.calls.argsFor(0)[1]).toBe(auditFailure);
  });

  it('should expand raw audit details and show the technical data heading', async () => {
    const { fixture, app } = await createComponent();
    app.auditModalUser = usersData[0] as any;
    app.isAuditModalShown = true;
    app.auditRecords = [auditRecords[0] as any];
    fixture.detectChanges();
    await dialog(fixture, 'userAuditModal').shown;
    await fixture.whenStable();
    fixture.detectChanges();

    expect(fixture.nativeElement.textContent).toContain('manage-users-audit-raw-toggle');

    Array.from(fixture.nativeElement.querySelectorAll('button') as NodeListOf<HTMLButtonElement>)
      .find(item => item.textContent?.includes('manage-users-audit-raw-toggle'))!
      .click();
    fixture.detectChanges();

    expect(fixture.nativeElement.textContent).toContain('manage-users-audit-raw-label');
    expect(fixture.nativeElement.textContent).toContain('manage-users-audit-raw-hide');
    expect(fixture.nativeElement.textContent).toContain('127.0.0.1');
  });

  it('should render link event details differently for primary and secondary users and fall back for malformed context', async () => {
    const app = createBareComponent();
    const secondaryLinkRecord = {
      ...auditRecords[1],
      details: 'This account was linked as a secondary alias to another account',
    };

    app.auditModalUser = usersData[0] as any;
    expect(app.getAuditDetailsLabel(auditRecords[1] as any)).toBe(
      'This account was chosen as the primary account during account linking'
    );

    app.auditModalUser = usersData[1] as any;
    expect(app.getAuditDetailsLabel(secondaryLinkRecord as any)).toBe(
      'This account was linked as a secondary alias to another account'
    );

    expect(app.getAuditDetailsLabel(auditRecords[2] as any)).toBe('Account linking event');
  });

  it('should derive account status badge and supporting text', async () => {
    const app = createBareComponent();
    expect(app.getAccountStatusBadge(usersData[0] as any)).toContain('Primary');
    expect(app.getAccountStatusContext(usersData[0] as any)).toContain('1');
    expect(app.getAccountStatusBadgeClass(usersData[0] as any)).toBe('info');

    const linkedAliasUser = {
      accountLinkState: 'linked-alias',
      effectivePrimaryUsername: 'admin',
    };
    expect(app.getAccountStatusBadge(linkedAliasUser as any)).toContain('Linked');
    expect(app.getAccountStatusContext(linkedAliasUser as any)).toContain('admin');
    expect(app.getAccountStatusBadgeClass(linkedAliasUser as any)).toBe('default');
  });

  it('should hide API key controls and suppress role errors for linked aliases until submit', async () => {
    const { fixture, app } = await createComponent();
    app.allRoles = rolesData as any;
    app.currentUser = {
      id: 'linked-1',
      username: 'alias-user',
      name: 'Alias User',
      email: 'alias@example.com',
      type: 'local',
      accountLinkState: 'linked-alias',
      effectivePrimaryUsername: 'admin',
      roles: [],
    } as any;
    app.setupForms(false);
    app.isDetailsModalShown = true;
    fixture.detectChanges();
    await dialog(fixture, 'userDetailsModal').shown;
    await fixture.whenStable();
    fixture.detectChanges();

    const textBeforeSubmit = fixture.nativeElement.textContent;
    expect(app.isLinkedAlias(app.currentUser as any)).toBeTrue();
    expect(app.canManageLinks(app.currentUser as any)).toBeFalse();
    expect(app.getAccountStatusBadge(app.currentUser as any)).toBe('Linked');
    expect(app.getAccountStatusContext(app.currentUser as any)).toContain('admin');
    expect(app.getUpdateUserFormControls().length).toBe(rolesData.length);
    expect(app.updateUserForm?.controls['roles'].valid).toBeFalse();
    expect(textBeforeSubmit).toContain('manage-users-password-linked-notice');
    expect(textBeforeSubmit).toContain('manage-users-api-linked-notice');
    expect(textBeforeSubmit).toContain('manage-users-roles-linked-notice');
    expect(textBeforeSubmit).not.toContain('manage-users-confirm-password');
    expect(textBeforeSubmit).not.toContain('manage-users-update-password');
    expect(textBeforeSubmit).not.toContain('Generate API Key');
    expect(textBeforeSubmit).not.toContain('manage-users-validation-role');
    expect(app.isUpdateUserFormConfirmPasswordTouched()).toBeFalse();
    expect(app.getUpdateUserPasswordErrors()).toEqual([]);

    app.submitted = true;
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('manage-users-roles-linked-notice');
    expect(fixture.nativeElement.textContent).not.toContain('manage-users-validation-role');
  });

  it('should map roles correctly', async () => {
    const app = createBareComponent();
    const roles = [
      { key: '123', value: 'Admin', checked: true },
      { key: '456', value: 'User', checked: false },
    ];
    const mapped = app.mapRoles(roles);
    expect(mapped).not.toBeNull();
    if (mapped == null) {
      fail('Expected selected roles to be mapped');
      return;
    }
    expect(mapped.length).toBe(1);
    expect(mapped[0].name).toBe('Admin');
  });

  it('should show and hide modals', async () => {
    const app = createBareComponent();
    app.isDetailsModalShown = false;
    app.showDetailsModal();
    expect(app.isDetailsModalShown).toBeTrue();
    app.onDetailsModalHidden();
    expect(app.isDetailsModalShown).toBeFalse();
    app.isNewUserModalShown = false;
    app.showNewUserModal();
    expect(app.isNewUserModalShown).toBeTrue();
    app.onNewUserHidden();
    expect(app.isNewUserModalShown).toBeFalse();
  });

  it('should set update and new user messages', async () => {
    const app = createBareComponent();
    app.setUpdateMessage('msg', 'danger');
    expect(app.updateDetailsMsg).toBe('msg');
    expect(app.updateDetailsMsgType).toBe('danger');
    app.setNewUserMessage('msg2', 'primary');
    expect(app.newUserMsg).toBe('msg2');
    expect(app.newUserMsgType).toBe('primary');
  });

  it('only describes user controls with error elements currently in the DOM', async () => {
    const { fixture, app } = await createComponent();
    function checkReferences() {
      for (const input of Array.from(
        fixture.nativeElement.querySelectorAll('input[aria-describedby]')
      ) as HTMLInputElement[]) {
        for (const id of input.getAttribute('aria-describedby')!.split(/\s+/)) {
          expect(fixture.nativeElement.querySelector('#' + id))
            .withContext(id)
            .toBeTruthy();
        }
      }
    }
    app.newUser();
    fixture.detectChanges();
    fixture.debugElement.injector.get(ChangeDetectorRef).detectChanges();
    await dialog(fixture, 'userNewModal').shown;
    await fixture.whenStable();
    fixture.detectChanges();
    fixture.debugElement.injector.get(ChangeDetectorRef).detectChanges();
    app.submitted = false;
    app.newUserForm!.markAsUntouched();
    fixture.detectChanges();
    fixture.debugElement.injector.get(ChangeDetectorRef).detectChanges();
    expect(fixture.nativeElement.querySelector('#newform-username').getAttribute('aria-describedby')).toBeNull();
    checkReferences();
    app.newUserForm!.get('passwords.password')!.markAsTouched();
    fixture.detectChanges();
    fixture.debugElement.injector.get(ChangeDetectorRef).detectChanges();
    expect(fixture.nativeElement.querySelector('#newform-password').getAttribute('aria-describedby')).toBe(
      'newform-password-error'
    );
    checkReferences();
    app.newUserForm!.get('passwords.confirmPassword')!.markAsTouched();
    fixture.detectChanges();
    fixture.debugElement.injector.get(ChangeDetectorRef).detectChanges();
    checkReferences();
    const closed = dialog(fixture, 'userNewModal').hidden;
    app.hideNewUserModal();
    fixture.detectChanges();
    fixture.debugElement.injector.get(ChangeDetectorRef).detectChanges();
    await closed;
    await fixture.whenStable();
    app.editUser('admin');
    fixture.detectChanges();
    fixture.debugElement.injector.get(ChangeDetectorRef).detectChanges();
    await dialog(fixture, 'userDetailsModal').shown;
    await fixture.whenStable();
    fixture.detectChanges();
    fixture.debugElement.injector.get(ChangeDetectorRef).detectChanges();
    app.submitted = false;
    app.updateUserForm!.markAsUntouched();
    fixture.detectChanges();
    fixture.debugElement.injector.get(ChangeDetectorRef).detectChanges();
    expect(fixture.nativeElement.querySelector('#detailsform-name').getAttribute('aria-describedby')).toBeNull();
    checkReferences();
    app.updateUserForm!.get('name')!.markAsTouched();
    fixture.detectChanges();
    fixture.debugElement.injector.get(ChangeDetectorRef).detectChanges();
    checkReferences();
    app.submitted = true;
    fixture.detectChanges();
    fixture.debugElement.injector.get(ChangeDetectorRef).detectChanges();
    checkReferences();
  });

  it('links invalid fields to their errors and focuses the first invalid field in both user forms', async () => {
    const { fixture, app } = await createComponent();
    app.newUser();
    fixture.detectChanges();
    await dialog(fixture, 'userNewModal').shown;
    await fixture.whenStable();
    fixture.detectChanges();
    await app.newUserSubmit({} as any, false);
    fixture.detectChanges();
    const username: HTMLInputElement = fixture.nativeElement.querySelector('#newform-username');
    expect(document.activeElement).toBe(username);
    expect(username.getAttribute('aria-invalid')).toBe('true');
    expect(fixture.nativeElement.querySelector('#' + username.getAttribute('aria-describedby'))?.textContent).toContain(
      'manage-users-validation-username'
    );
    app.newUserForm!.patchValue({
      username: 'new-user',
      name: 'Name',
      passwords: { password: 'short', confirmPassword: 'different' },
    });
    await app.newUserSubmit({} as any, false);
    fixture.detectChanges();
    const password: HTMLInputElement = fixture.nativeElement.querySelector('#newform-password');
    expect(document.activeElement).toBe(password);
    expect(password.getAttribute('aria-invalid')).toBe('true');
    for (const id of password.getAttribute('aria-describedby')!.split(' '))
      expect(fixture.nativeElement.querySelector('#' + id)).not.toBeNull();
    const hidden = new Promise<void>(resolve => app.userNewModal!.onHidden.subscribe(() => resolve()));
    app.hideNewUserModal(true);
    fixture.detectChanges();
    await hidden;
    await fixture.whenStable();
    app.editUser('admin');
    fixture.detectChanges();
    await dialog(fixture, 'userDetailsModal').shown;
    await fixture.whenStable();
    fixture.detectChanges();
    app.updateUserForm!.get('name')!.setValue('');
    await app.updateUserSubmit({} as any, false);
    fixture.detectChanges();
    const name: HTMLInputElement = fixture.nativeElement.querySelector('#detailsform-name');
    expect(document.activeElement).toBe(name);
    expect(name.getAttribute('aria-invalid')).toBe('true');
    expect(fixture.nativeElement.querySelector('#detailsform-name-error')?.textContent).toContain(
      'manage-users-validation-name'
    );
  });

  it('should handle invalid user submit', async () => {
    const app = createBareComponent();
    spyOn(app, 'setUpdateMessage');
    await app.updateUserSubmit({} as any, false);
    expect(app.setUpdateMessage).toHaveBeenCalled();
    spyOn(app, 'setNewUserMessage');
    await app.newUserSubmit({} as any, false);
    expect(app.setNewUserMessage).toHaveBeenCalled();
  });

  it('should reset link and audit modal state when hidden', async () => {
    const app = createBareComponent();
    app.isLinkModalShown = true;
    app.linkPrimaryUser = usersData[0] as any;
    app.linkedAccounts = [{ id: 'ALIAS123', username: 'alias' }] as any;
    app.linkCandidates = [{ id: 'candidate-1', username: 'candidate' }] as any;
    app.linkSearchQuery = 'candidate';
    app.selectedLinkCandidate = { id: 'candidate-1', username: 'candidate' } as any;
    app.setLinkMessage('problem', 'danger');
    app.onLinkModalHidden();

    expect(app.isLinkModalShown).toBeFalse();
    expect(app.linkPrimaryUser).toBeNull();
    expect(app.linkedAccounts).toEqual([]);
    expect(app.linkCandidates).toEqual([]);
    expect(app.linkSearchQuery).toBe('');
    expect(app.selectedLinkCandidate).toBeNull();
    expect(app.linkMsg).toBe('');
    expect(app.linkMsgType).toBe('primary');

    app.isAuditModalShown = true;
    app.auditModalUser = usersData[0] as any;
    app.auditRecords = [auditRecords[0] as any];
    app.auditExpandedRows = { 'audit-1': true };
    app.isAuditLoading = true;
    app.auditError = 'failed';
    app.auditSummary = { returnedCount: 2, truncated: true };
    app.onAuditModalHidden();

    expect(app.isAuditModalShown).toBeFalse();
    expect(app.auditModalUser).toBeNull();
    expect(app.auditRecords).toEqual([]);
    expect(app.auditExpandedRows).toEqual({});
    expect(app.isAuditLoading).toBeFalse();
    expect(app.auditError).toBe('');
    expect(app.auditSummary).toEqual({ returnedCount: 0, truncated: false });
  });

  it('should search and submit link candidates', async () => {
    const app = createBareComponent();
    app.allUsers = usersData as any;
    spyOn(userService, 'getUsers').and.resolveTo(usersData);
    spyOn(userService, 'getUserLinks').and.resolveTo({
      primary: usersData[0],
      linkedAccounts: [
        { id: 'ALIAS123', username: 'alias', name: 'Alias User', email: 'alias@example.com', type: 'local' },
      ],
    });
    spyOn(userService, 'searchLinkCandidates').and.resolveTo([
      {
        id: 'candidate-1',
        username: 'candidate',
        name: 'Candidate User',
        email: 'candidate@example.com',
        type: 'local',
      },
    ]);
    spyOn(userService, 'linkAccounts').and.resolveTo({
      primary: usersData[0],
      linkedAccounts: [
        {
          id: 'candidate-1',
          username: 'candidate',
          name: 'Candidate User',
          email: 'candidate@example.com',
          type: 'local',
        },
      ],
      impact: { rolesMerged: 2, recordsRewritten: 3 },
    });

    await app.manageLinks('admin');
    expect(app.isLinkModalShown).toBeTrue();
    expect(app.linkPrimaryUser?.username).toBe('admin');
    expect(app.linkedAccounts.length).toBe(1);

    app.linkSearchQuery = 'candidate';
    await app.searchCandidates();
    expect(userService.searchLinkCandidates).toHaveBeenCalledWith('ABC123', 'candidate');
    expect(app.linkCandidates.length).toBe(1);

    app.selectLinkCandidate(app.linkCandidates[0] as any);
    await app.submitLink();
    expect(userService.linkAccounts).toHaveBeenCalledWith('ABC123', 'candidate-1');
    expect(app.linkedAccounts.length).toBe(1);
    expect(app.linkCandidates).toEqual([]);
    expect(app.selectedLinkCandidate).toBeNull();
    expect(app.linkSearchQuery).toBe('');
    expect(app.linkMsgType).toBe('success');
    expect(app.linkMsg).toContain('Accounts linked successfully.');
    expect(app.linkMsg).toContain('2 roles merged');
    expect(app.linkMsg).toContain('3 records rewritten');
  });

  it('should handle empty and failed account linking flows', async () => {
    const app = createBareComponent();
    app.allUsers = usersData as any;
    app.linkPrimaryUser = usersData[0] as any;

    spyOn(userService, 'searchLinkCandidates').and.resolveTo([]);
    app.linkSearchQuery = '   ';
    await app.searchCandidates();
    expect(userService.searchLinkCandidates).not.toHaveBeenCalled();
    expect(app.linkCandidates).toEqual([]);
    expect(app.selectedLinkCandidate).toBeNull();

    app.linkSearchQuery = 'nobody';
    await app.searchCandidates();
    expect(app.linkMsgType).toBe('warning');
    expect(app.linkMsg).toBe('No matching accounts found.');

    const logError = spyOn(TestBed.inject(LoggerService), 'error');
    const searchFailure = new Error('search failed');
    (userService.searchLinkCandidates as jasmine.Spy).and.rejectWith(searchFailure);
    await app.searchCandidates();
    expect(app.linkMsgType).toBe('danger');
    expect(app.linkMsg).toBe('Failed to search accounts.');

    const refreshFailure = new Error('load failed');
    spyOn(userService, 'getUserLinks').and.rejectWith(refreshFailure);
    await app.refreshLinkModalData();
    expect(app.linkMsg).toBe('load failed');
    expect(app.linkedAccounts).toEqual([]);

    await app.submitLink();
    expect(app.linkMsg).toBe('Select an account to link.');

    spyOn(userService, 'linkAccounts').and.rejectWith(new Error('link failed'));
    app.selectedLinkCandidate = { id: 'ALIAS123', username: 'alias' } as any;
    await app.submitLink();
    expect(app.linkMsg).toBe('link failed');
    expect(logError.calls.allArgs()).toEqual([
      ['Failed to search link candidates:', searchFailure],
      ['Failed to load linked accounts:', refreshFailure],
    ]);
    expect(logError.calls.argsFor(0)[1]).toBe(searchFailure);
    expect(logError.calls.argsFor(1)[1]).toBe(refreshFailure);
  });

  it('should derive audit titles, actors, toggle labels, and raw content', async () => {
    const app = createBareComponent();

    await app.viewAudit(usersData[0] as any);
    expect(app.getAuditTitle()).toBe('Audit history for Local Admin');
    expect(app.getAuditActor(auditRecords[0] as any)).toBe('admin | Local Admin | admin@example.com');
    expect(app.getAuditActionLabel(auditRecords[0] as any)).toBe('login');
    expect(app.formatAuditTimestamp(auditRecords[0].timestamp)).not.toBe('');
    expect(app.getAuditToggleLabel('audit-1')).toBe('manage-users-audit-raw-toggle');

    app.toggleAuditRow('audit-1');
    expect(app.isAuditRowExpanded('audit-1')).toBeTrue();
    expect(app.getAuditToggleLabel('audit-1')).toBe('manage-users-audit-raw-hide');
    expect(app.getAuditRawContent(auditRecords[0] as any)).toContain('"ip": "127.0.0.1"');
    expect(app.getAuditRawContent(auditRecords[2] as any)).toBe('[REDACTED_UNPARSEABLE_AUDIT_CONTEXT]');
    expect(app.getAuditRawContent({ parsedAdditionalContext: 'plain text' } as any)).toBe('plain text');
    expect(app.getAuditRawContent({ parsedAdditionalContext: null, rawAdditionalContext: 'raw' } as any)).toBe('raw');
    expect(app.formatAuditTimestamp(null)).toBe('');
  });

  it('should handle audit fetch failures and audit action label fallbacks', async () => {
    const app = createBareComponent();
    app.allUsers = usersData as any;
    app.filteredUsers = usersData as any;
    const logError = spyOn(TestBed.inject(LoggerService), 'error');
    const auditFailure = new Error('audit failed');
    (userService.getUserAudit as jasmine.Spy).and.rejectWith(auditFailure);

    await app.viewAudit(usersData[0] as any);

    expect(app.auditError).toBe('audit failed');
    expect(app.auditRecords).toEqual([]);
    expect(app.auditSummary).toEqual({ returnedCount: 0, truncated: false });
    expect(app.isAuditLoading).toBeFalse();
    expect(logError.calls.allArgs()).toEqual([['Failed to load user audit:', auditFailure]]);
    expect(logError.calls.argsFor(0)[1]).toBe(auditFailure);
    expect(
      app.getAuditDetailsLabel({ action: 'logout', details: 'fallback', actor: { username: 'admin' } } as any)
    ).toBe('User logged out');
    expect(
      app.getAuditDetailsLabel({ action: 'disable-user', details: 'fallback', actor: { username: 'admin' } } as any)
    ).toBe('Admin disabled this account');
    expect(
      app.getAuditDetailsLabel({ action: 'enable-user', details: 'fallback', actor: { username: 'admin' } } as any)
    ).toBe('Admin enabled this account');
    expect(
      app.getAuditDetailsLabel({ action: 'other', details: 'fallback', actor: { username: 'admin' } } as any)
    ).toBe('fallback');
  });

  it('should toggle disabled users and handle enable and disable actions', async () => {
    const app = createBareComponent();
    app.allUsers = usersData as any;
    app.filteredUsers = usersData as any;
    spyOn(userService, 'getUsers').and.resolveTo(usersData);
    spyOn(userService, 'disableUser').and.resolveTo({ status: true, message: 'ok' });
    spyOn(userService, 'enableUser').and.resolveTo({ status: false, message: 'nope' });

    app.toggleShowDisabled();
    expect(app.showDisabledUsers).toBeTrue();
    expect(userService.getUsers).toHaveBeenCalledWith({ includeDisabled: true });

    await app.disableUser(usersData[0] as any);
    expect(app.updateDetailsMsgType).toBe('success');
    expect(app.updateDetailsMsg).toBe('User disabled successfully.');

    await app.enableUser(usersData[0] as any);
    expect(app.updateDetailsMsgType).toBe('danger');
    expect(app.updateDetailsMsg).toBe('nope');

    (userService.disableUser as jasmine.Spy).and.rejectWith(new Error('disable crash'));
    await app.disableUser(usersData[0] as any);
    expect(app.updateDetailsMsg).toBe('disable crash');

    (userService.enableUser as jasmine.Spy).and.rejectWith(new Error('enable crash'));
    await app.enableUser(usersData[0] as any);
    expect(app.updateDetailsMsg).toBe('enable crash');
  });

  it('should report password helper state for update and new user forms', async () => {
    const app = createBareComponent();
    app.allRoles = rolesData as any;
    app.currentUser = usersData[0] as any;
    app.setupForms(false);
    app.setupForms(true);

    const updatePasswords = (app.updateUserForm as any).controls['passwords'];
    updatePasswords.setErrors({ passwordStrengthDetails: { errors: ['Too short'] } });
    updatePasswords.controls['confirmPassword'].markAsTouched();
    const newPasswords = (app.newUserForm as any).controls['passwords'];
    newPasswords.setErrors({ passwordStrengthDetails: { errors: ['Need symbol'] } });
    expect(app.isUpdateUserFormConfirmPasswordTouched()).toBeTrue();
    expect(app.getUpdateUserPasswordErrors()).toEqual(['Too short']);
    expect(app.getNewUserPasswordErrors()).toEqual(['Need symbol']);
    expect(app.getNewUserPasswordFormControls()['password']).toBeDefined();
    expect(app.getUpdateUserFormControls().length).toBe(rolesData.length);
    expect(app.getNewUserFormControls().length).toBe(rolesData.length);
  });

  it('should report disabled-account helper state without shared fixture mutations', async () => {
    const app = createBareComponent();
    const disabledViaPrimaryUser = {
      ...cloneTestData(baseUsersData[0]),
      effectiveLoginDisabled: true,
      loginDisabled: false,
      disabledByPrimaryUsername: 'admin',
    } as any;

    expect(app.isEffectivelyDisabled(disabledViaPrimaryUser)).toBeTrue();
    expect(app.isDirectlyDisabled({ loginDisabled: true } as any)).toBeTrue();
    expect(app.isDisabledViaPrimary(disabledViaPrimaryUser)).toBeTrue();
    expect(app.canManageLinks(usersData[0] as any)).toBeTrue();
    expect(app.canManageLinks(usersData[1] as any)).toBeFalse();
    expect(app.getAccountStatusBadge(disabledViaPrimaryUser)).toBe('Disabled via admin');
    expect(app.getAccountStatusBadge({ effectiveLoginDisabled: true, loginDisabled: true } as any)).toBe('Disabled');
    expect(app.getAccountStatusBadge({} as any)).toBe('Active');
    expect(app.getAccountStatusBadgeClass({ effectiveLoginDisabled: true } as any)).toBe('danger');
    expect(app.getAccountStatusContext({} as any)).toBeNull();
  });

  it('should reset filters back to the full user list', fakeAsync(() => {
    const app = createBareComponent();
    app.allUsers = cloneTestData(usersData) as any;
    app.filteredUsers = [usersData[0]] as any;
    app.searchFilter.name = 'Admin';
    app.searchFilter.users = [
      { value: null, label: 'Any', checked: false },
      { value: 'Local Admin', label: 'Local Admin', checked: true },
    ];

    app.resetFilter();
    tick();

    expect(app.filteredUsers.length).toBe(usersData.length);
    expect(app.searchFilter.name).toBe('');
    expect(app.roleFilter).toBe('');
  }));
  it('clears disabled-users and sign-in filters in one refresh', fakeAsync(() => {
    const app = createBareComponent();
    app.showDisabledUsers = true;
    app.signInFilter = 'local';
    app.roleFilter = 'Admin';
    app.searchFilter.name = 'someone';
    const read = spyOn(userService, 'getUserPage$').and.callThrough();
    app.resetFilter();
    tick();
    expect(app.showDisabledUsers).toBeFalse();
    expect(app.signInFilter).toBe('');
    expect(app.roleFilter).toBe('');
    expect(app.searchFilter.name).toBe('');
    expect(read).toHaveBeenCalledOnceWith(
      jasmine.objectContaining({
        page: 1,
        includeDisabled: false,
        signIn: '',
        role: '',
        query: '',
      })
    );
  }));

  it('combines role and email filters and retains them after refreshing users', fakeAsync(() => {
    const app = createBareComponent();
    app.allUsers = usersData as any;
    app.roleFilter = 'Admin';
    app.searchFilter.name = 'alias@example.com';
    app.onFilterChange();
    tick();
    expect(app.filteredUsers.length).toBe(0);
    app.roleFilter = '';
    void app.refreshUsers();
    tick();
    expect(app.filteredUsers.map(user => user.username)).toEqual(['alias']);
    app.searchFilter.name = 'ADMIN';
    app.onFilterChange();
    tick();
    expect(app.filteredUsers.map(user => user.username)).toEqual(['admin']);
  }));

  it('requires confirmation before disabling and keeps failures available for retry', async () => {
    const app = createBareComponent();
    const disable = spyOn(userService, 'disableUser').and.resolveTo({ status: false, message: 'Try again' });
    app.requestUserAction('disable', usersData[0] as any);
    expect(disable).not.toHaveBeenCalled();
    await app.confirmUserAction();
    expect(app.actionError).toBe('Try again');
    expect(app.pendingUserAction).not.toBeNull();
    expect(app.actionPending).toBeFalse();
    disable.and.resolveTo({ status: true, message: '' });
    await app.confirmUserAction();
    expect(disable).toHaveBeenCalledWith('ABC123');
  });

  it('revokes the selected user key without changing another open user', async () => {
    const app = createBareComponent();
    const revoke = spyOn(userService, 'revokeKey').and.resolveTo({ status: true, message: '' });
    const user = { ...usersData[0], token: 'issued-key' };
    app.currentUser = { ...usersData[1], token: 'other-key' } as any;
    app.requestUserAction('revoke', user as any);
    expect(revoke).not.toHaveBeenCalled();
    await app.confirmUserAction();
    expect(user.token).toBe('');
    expect(app.currentUser?.token).toBe('other-key');
  });

  it('keeps a delayed generated key associated with its requested user', async () => {
    const app = createBareComponent();
    app.currentUser = { ...usersData[0] } as any;
    let finish: (result: any) => void = () => {};
    spyOn(userService, 'genKey').and.returnValue(new Promise(resolve => (finish = resolve)));
    const pending = app.genKey(usersData[0].id);
    app.currentUser = { ...usersData[1], token: 'other-key' } as any;
    finish({ status: true, message: 'generated-secret' });
    await pending;
    expect(app.currentUser?.token).toBe('other-key');
    expect(app.showToken).toBeFalse();
    expect(app.keyPending).toBeFalse();
  });

  it('reports a key generation failure and permits another request', async () => {
    const app = createBareComponent();
    app.currentUser = usersData[0] as any;
    const generate = spyOn(userService, 'genKey').and.rejectWith(new Error('Generation failed'));
    await app.genKey(usersData[0].id);
    expect(app.updateDetailsMsg).toBe('Generation failed');
    expect(app.keyPending).toBeFalse();
    generate.and.resolveTo({ status: true, message: 'generated-secret' });
    await app.genKey(usersData[0].id);
    expect(app.currentUser?.token).toBe('generated-secret');
    expect(app.showToken).toBeTrue();
  });

  it('suspends the edit trap while confirming and closes only the confirmation on Escape', async () => {
    const { fixture, app } = await createComponent();
    app.editUser('admin');
    fixture.detectChanges();
    await dialog(fixture, 'userDetailsModal').shown;
    await fixture.whenStable();
    app.requestUserAction('disable', app.currentUser!);
    fixture.detectChanges();
    await dialog(fixture, 'userActionModal').shown;
    await fixture.whenStable();
    fixture.detectChanges();
    const details = fixture.nativeElement.querySelector('[aria-labelledby="edit-user-title"]');
    expect(details.inert).toBeTrue();
    const traps = fixture.debugElement.queryAll(By.directive(CdkTrapFocus)).map(el => el.injector.get(CdkTrapFocus));
    expect(traps.filter(trap => trap.enabled).length).toBe(1);
    const closed = dialog(fixture, 'userActionModal').hidden;
    fixture.nativeElement
      .querySelector('[aria-labelledby="user-action-title"]')
      .dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await closed;
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(app.pendingUserAction).toBeNull();
    expect(app.isDetailsModalShown).toBeTrue();
    expect(details.inert).toBeFalse();
    expect(traps[0].enabled).toBeTrue();
  });

  it('keeps dirty editor drafts until discard is explicit, including new users', async () => {
    const { fixture, app } = await createComponent();
    app.editUser('admin');
    fixture.detectChanges();
    fixture.debugElement.injector.get(ChangeDetectorRef).detectChanges();
    await new Promise<void>(resolve => app.userDetailsModal!.onShown.subscribe(() => resolve()));
    await fixture.whenStable();
    app.updateUserForm!.get('name')!.setValue('Unsaved name');
    app.hideDetailsModal();
    fixture.detectChanges();
    fixture.debugElement.injector.get(ChangeDetectorRef).detectChanges();
    expect(app.confirmDiscard).toBe('details');
    expect(app.isDetailsModalShown).toBeTrue();
    app.keepEditing();
    expect(app.updateUserForm!.get('name')!.value).toBe('Unsaved name');
    app.hideDetailsModal();
    const detailsHidden = new Promise<void>(resolve => app.userDetailsModal!.onHidden.subscribe(() => resolve()));
    app.discardEditor();
    fixture.detectChanges();
    await detailsHidden;
    await fixture.whenStable();
    fixture.detectChanges();
    fixture.debugElement.injector.get(ChangeDetectorRef).detectChanges();
    expect(app.isDetailsModalShown).toBeFalse();
    app.newUser();
    fixture.detectChanges();
    fixture.debugElement.injector.get(ChangeDetectorRef).detectChanges();
    await new Promise<void>(resolve => app.userNewModal!.onShown.subscribe(() => resolve()));
    await fixture.whenStable();
    app.newUserForm!.get('name')!.setValue('New unsaved name');
    app.hideNewUserModal();
    fixture.detectChanges();
    fixture.debugElement.injector.get(ChangeDetectorRef).detectChanges();
    expect(app.confirmDiscard).toBe('new');
    app.keepEditing();
    app.newUserForm!.get('name')!.setValue('');
    expect(app.newDirty).toBeFalse();
    const newHidden = new Promise<void>(resolve => app.userNewModal!.onHidden.subscribe(() => resolve()));
    app.hideNewUserModal();
    fixture.detectChanges();
    await newHidden;
    await fixture.whenStable();
    expect(app.isNewUserModalShown).toBeFalse();
  });

  it('uses the brand and portal path for the Admin breadcrumb', async () => {
    userService.brandingAndPortalUrl = '/default/rdmp';
    const fixture = TestBed.createComponent(ManageUsersComponent);
    fixtures.push(fixture);
    fixture.detectChanges();
    await fixture.componentInstance.waitForInit();
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('.rb-admin-crumbs a').getAttribute('href')).toBe('/default/rdmp/admin');
  });

  it('waits for the detail modal to close before opening linked accounts or audit', () => {
    const app = createBareComponent();
    app.currentUser = usersData[0] as any;
    const links = spyOn(app, 'manageLinks').and.resolveTo();
    const audit = spyOn(app, 'viewAudit').and.resolveTo();
    app.navigateFromDetails('links');
    expect(links).not.toHaveBeenCalled();
    app.onDetailsModalHidden();
    expect(links).toHaveBeenCalledWith(usersData[0].username);
    expect(app.detailsDestination).toBeNull();
    app.navigateFromDetails('audit');
    expect(audit).not.toHaveBeenCalled();
    app.onDetailsModalHidden();
    expect(audit).toHaveBeenCalledWith(app.currentUser!);
  });

  it('loads enabled methods and sends the sign-in filter to the server', async () => {
    const { fixture, app } = await createComponent();
    const read = spyOn(userService, 'getUsers').and.resolveTo(baseUsersData);
    app.signInFilter = 'local';
    app.changeSignInFilter();
    expect(read).toHaveBeenCalledWith({ includeDisabled: false, signIn: 'local' });
    expect(app.signInMethods).toEqual(['local', 'aaf', 'oidc']);
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('#manage-users-sign-in')).toBeTruthy();
    app.resetFilter();
    expect(read).toHaveBeenCalledWith({ includeDisabled: false });
  });

  it('renders last login in the table and account dialog, with Never when empty', async () => {
    const { fixture, app } = await createComponent();
    app.allUsers[0].lastLogin = '2026-11-06T01:02:03Z';
    fixture.detectChanges();
    fixture.debugElement.injector.get(ChangeDetectorRef).detectChanges();
    expect(fixture.nativeElement.querySelector('tbody').textContent).toContain('06/11/2026');
    expect(fixture.nativeElement.querySelector('tbody').textContent).toContain('admin-users-never');
    app.editUser('admin');
    fixture.detectChanges();
    fixture.debugElement.injector.get(ChangeDetectorRef).detectChanges();
    await dialog(fixture, 'userDetailsModal').shown;
    await fixture.whenStable();
    fixture.detectChanges();
    fixture.debugElement.injector.get(ChangeDetectorRef).detectChanges();
    expect(document.activeElement?.id).toBe('detailsform-name');
    expect(fixture.nativeElement.querySelector('.modal-body').textContent).toContain('06/11/2026');
  });

  for (const status of [0, 400, 403, 500]) {
    for (const shape of ['message', 'errors', 'fallback']) {
      it(`preserves changes after a rejected save (${status}, ${shape})`, async () => {
        const detail = 'Rejected operation';
        const expected = shape === 'fallback' ? translationService.t('admin-users-action-error') : detail;
        const failure = new HttpErrorResponse({
          status,
          error:
            shape === 'message'
              ? { message: detail }
              : shape === 'errors'
                ? { errors: [{ detail }] }
                : status === 0
                  ? new ProgressEvent('error')
                  : null,
        });
        const app = createBareComponent();
        const user = cloneTestData(usersData[0]);
        app.currentUser = user;
        const before = cloneTestData(user);
        app.isDetailsModalShown = true;
        app.isNewUserModalShown = true;
        const refresh = spyOn(app, 'refreshUsers');
        for (const action of [
          'updateUserDetails',
          'addLocalUser',
          'genKey',
          'revokeKey',
          'disableUser',
          'enableUser',
        ]) {
          userService[action] = jasmine.createSpy(action).and.rejectWith(failure);
        }
        const untouched = () => {
          expect(app.showToken).toBeFalse();
          expect(app.currentUser).toBe(user);
          expect(user).toEqual(before);
          expect(refresh).not.toHaveBeenCalled();
        };
        app.setUpdateMessage('', '');
        await app.updateUserSubmit(user as any, true);
        expect(userService.updateUserDetails).toHaveBeenCalledOnceWith(user.userid, jasmine.any(Object));
        expect(app.updateDetailsMsgType).toBe('danger');
        untouched();
        expect(app.updateDetailsMsg).toBe(expected);
        expect(app.isDetailsModalShown).toBeTrue();
        app.setNewUserMessage('', '');
        await app.newUserSubmit(user as any, true);
        expect(userService.addLocalUser).toHaveBeenCalledOnceWith(user.username, jasmine.any(Object));
        expect(app.newUserMsgType).toBe('danger');
        untouched();
        expect(app.newUserMsg).toBe(expected);
        expect(app.isNewUserModalShown).toBeTrue();
        for (const action of ['disableUser', 'enableUser'] as const) {
          app.setUpdateMessage('', '');
          await app[action](user as any);
          expect(userService[action]).toHaveBeenCalledOnceWith(user.id);
          expect(app.updateDetailsMsgType).toBe('danger');
          untouched();
          expect(app.updateDetailsMsg).toBe(expected);
        }
        app.setUpdateMessage('', '');
        await app.genKey(user.id);
        expect(userService.genKey).toHaveBeenCalledOnceWith(user.id);
        expect(app.updateDetailsMsgType).toBe('danger');
        untouched();
        expect(app.updateDetailsMsg).toBe(expected);
        expect(app.keyPending).toBeFalse();
        for (const kind of ['revoke', 'disable'] as const) {
          const operation = kind === 'revoke' ? userService.revokeKey : userService.disableUser;
          operation.calls.reset();
          app.requestUserAction(kind, user);
          expect(app.actionError).toBe('');
          expect(operation).not.toHaveBeenCalled();
          await app.confirmUserAction();
          expect(operation).toHaveBeenCalledOnceWith(user.id);
          expect(app.pendingUserAction?.kind).toBe(kind);
          untouched();
          expect(app.actionError).toBe(expected);
          expect(app.actionPending).toBeFalse();
          expect(app.pendingUserAction?.user).toBe(user);
        }
        expect(app.currentUser).toBe(user);
        expect(user).toEqual(before);
        expect(refresh).not.toHaveBeenCalled();
      });
    }
  }

  it('keeps the list error after successful edits and creation when refreshing fails', async () => {
    const app = createBareComponent();
    const user = cloneTestData(usersData[0]);
    const update = spyOn(userService, 'updateUserDetails').and.resolveTo({ status: true });
    const create = spyOn(userService, 'addLocalUser').and.resolveTo({ status: true });
    const refresh = spyOn(app, 'refreshUsers').and.callFake(async () => {
      app.setUpdateMessage(translationService.t('admin-users-load-error'), 'danger');
      throw new Error('Refresh failed');
    });
    const closeDetails = spyOn(app, 'hideDetailsModal');
    const closeNew = spyOn(app, 'hideNewUserModal');
    await app.updateUserSubmit(user, true);
    expect(update).toHaveBeenCalledOnceWith(user.userid, jasmine.any(Object));
    expect(closeDetails).toHaveBeenCalledOnceWith(true);
    expect(app.updateDetailsMsg).toBe(translationService.t('admin-users-load-error'));
    expect(app.updateDetailsMsgType).toBe('danger');
    app.setUpdateMessage('', '');
    app.setNewUserMessage('Previous error', 'danger');
    await app.newUserSubmit(user, true);
    expect(create).toHaveBeenCalledOnceWith(user.username, jasmine.any(Object));
    expect(closeNew).toHaveBeenCalledOnceWith(true);
    expect(app.newUserMsg).toBe('');
    expect(app.updateDetailsMsg).toBe(translationService.t('admin-users-load-error'));
    expect(app.updateDetailsMsgType).toBe('danger');
    expect(refresh).toHaveBeenCalledTimes(2);
  });

  it('keeps the new editor intact when a previous key request settles', async () => {
    const app = createBareComponent();
    const generate = spyOn(userService, 'genKey');
    const refresh = spyOn(app, 'refreshUsers').and.resolveTo();
    for (const rejected of [true, false]) {
      let finish!: () => void;
      generate.and.returnValue(
        new Promise((resolve, reject) => {
          finish = () =>
            rejected ? reject(new Error('Late failure')) : resolve({ status: true, message: 'Late result' });
        })
      );
      app.currentUser = usersData[0];
      const pending = app.genKey(usersData[0].id);
      expect(app.keyPending).toBeTrue();
      const next = cloneTestData(usersData[1]);
      const before = cloneTestData(next);
      app.currentUser = next;
      app.setUpdateMessage('Current editor', 'info');
      finish();
      await pending;
      expect(app.keyPending).toBeFalse();
      expect(app.currentUser).toBe(next);
      expect(next).toEqual(before);
      expect(app.showToken).toBeFalse();
      expect(app.updateDetailsMsg).toBe('Current editor');
      expect(app.updateDetailsMsgType).toBe('info');
    }
    expect(generate).toHaveBeenCalledTimes(2);
    expect(refresh).toHaveBeenCalledTimes(1);
  });
});
