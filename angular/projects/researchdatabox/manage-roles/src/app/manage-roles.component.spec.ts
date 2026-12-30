import { HttpErrorResponse } from '@angular/common/http';
import { ChangeDetectorRef } from '@angular/core';
import { createInstance } from 'i18next';
import { CommonModule } from '@angular/common';
import { A11yModule } from '@angular/cdk/a11y';
import {
  AdminPagerComponent,
  AdminDiscardDialogComponent,
  AdminModalDirective,
  AdminCountPipe,
} from '@researchdatabox/portal-ng-common';
import { By } from '@angular/platform-browser';
import { TestBed } from '@angular/core/testing';
import { ManageRolesComponent } from './manage-roles.component';
import { APP_BASE_HREF } from '@angular/common';
import { ModalDirective, ModalModule } from 'ngx-bootstrap/modal';
import { FormsModule } from '@angular/forms';
import {
  ConfigService,
  I18NextPipe,
  LoggerService,
  TranslationService,
  UserService,
  UtilityService,
} from '@researchdatabox/portal-ng-common';
import { getStubConfigService, getStubTranslationService, getStubUserService } from '@researchdatabox/portal-ng-common';

let configService: any;
let userService: any;
let translationService: any;
const username = 'testUser';
const password = 'very-scary-password';

let rolesData = [
  {
    name: 'Admin',
    id: '123',
  },
];

let usersData = [
  {
    name: 'Local Admin',
    username: 'admin',
    type: 'local',
    userid: 'ABC123',
    email: '',
    id: '',
    password: '',
    token: '',
    passwords: { password: '', confirmPassword: '' },
    roles: [
      {
        name: 'Admin',
        id: '123',
        users: [],
        hasRole: true,
      },
    ],
    newRoles: [
      {
        name: 'Researcher',
        id: '456',
        users: [],
        hasRole: true,
      },
    ],
    roleStr: 'Admin, Researcher',
  },
];

describe('AppComponent', () => {
  beforeEach(async () => {
    configService = getStubConfigService();
    translationService = getStubTranslationService({ 'admin-retry': 'Retry' });
    userService = getStubUserService(username, password, {}, usersData, rolesData);
    const testModule = TestBed.configureTestingModule({
      declarations: [ManageRolesComponent],
      imports: [
        AdminPagerComponent,
        AdminDiscardDialogComponent,
        AdminModalDirective,
        CommonModule,
        A11yModule,
        AdminCountPipe,
        FormsModule,
        ModalModule,
        I18NextPipe,
      ],
      providers: [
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
          useValue: userService,
        },
      ],
    });

    TestBed.inject(UserService);
    await testModule.compileComponents();
  });

  it('switches unchanged descriptions and asks before discarding a dirty description', async () => {
    const fixture = TestBed.createComponent(ManageRolesComponent);
    const app = fixture.componentInstance;
    fixture.detectChanges();
    await app.waitForInit();
    const first = app.selectedRole!;
    const second = { ...first, id: 'other', name: 'Other', description: 'Saved' };
    app.startDescriptionEdit();
    app.selectRole(second);
    expect(app.selectedRole).toBe(second);
    app.startDescriptionEdit();
    app.descriptionDraft = 'Changed';
    app.selectRole(first);
    expect(app.selectedRole).toBe(second);
    expect(app.pendingRole).toBe(first);
    app.pendingRole = null;
    expect(app.descriptionDraft).toBe('Changed');
    app.selectRole(first);
    app.discardDescription();
    expect(app.selectedRole).toBe(first);
    expect(app.editingDescription).toBeFalse();
    fixture.destroy();
  });

  it('shows an initial read error and recovers with retry', async () => {
    const original = userService.getBrandRoles.bind(userService);
    const read = spyOn(userService, 'getBrandRoles').and.rejectWith({ status: 403 });
    configService.refreshConfig = jasmine.createSpy('refreshConfig').and.resolveTo({});
    const fixture = TestBed.createComponent(ManageRolesComponent);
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
    expect(configService.refreshConfig).toHaveBeenCalled();
    fixture.destroy();
  });

  async function createComponent() {
    const fixture = TestBed.createComponent(ManageRolesComponent);
    fixture.detectChanges();
    await fixture.componentInstance.waitForInit();
    // Isolate membership mutations between tests.
    fixture.componentInstance.users = JSON.parse(JSON.stringify(usersData));
    fixture.debugElement.injector.get(ChangeDetectorRef).detectChanges();
    return { fixture, app: fixture.componentInstance };
  }

  it('requires deliberate candidate selection and clears it whenever search changes', async () => {
    const { fixture, app } = await createComponent();
    app.selectedRole = { id: 'r', name: 'Researcher' } as any;
    app.users[0].id = 'admin';
    app.memberSearch = 'Local';
    app.searchMembers();
    expect(app.selectedCandidateId).toBe('');
    app.selectedCandidateId = 'admin';
    app.memberSearch = 'Local Admin';
    app.searchMembers();
    expect(app.selectedCandidateId).toBe('');
    app.memberSearch = 'missing';
    app.searchMembers();
    expect(app.selectedCandidateId).toBe('');
    fixture.destroy();
  });

  it('references member results only while the search results exist', async () => {
    const { fixture, app } = await createComponent();
    fixture.detectChanges();
    const search = fixture.nativeElement.querySelector('#role-member-search') as HTMLInputElement;
    expect(search.hasAttribute('aria-controls')).toBeFalse();
    for (const query of ['Local', '   ', 'no matching member', '']) {
      app.memberSearch = query;
      app.searchMembers();
      fixture.detectChanges();
      const results = fixture.nativeElement.querySelector('#role-member-results');
      expect(search.getAttribute('aria-controls')).toBe(results ? results.id : null);
    }
    fixture.destroy();
  });

  it('omits the zero-disabled clause in the header and accessible badge text', async () => {
    const translator = createInstance();
    await translator.init({
      lng: 'en',
      resources: {
        en: {
          translation: {
            'admin-roles-member-count_active_one': '{{count}} member',
            'admin-roles-member-count_active_other': '{{count}} members',
            'admin-roles-member-count_disabled_one': '{{count}} member, {{disabled}} disabled',
            'admin-roles-member-count_disabled_other': '{{count}} members, {{disabled}} disabled',
          },
        },
      },
    });
    const original = translationService.t.bind(translationService);
    spyOn(translationService, 't').and.callFake((key: string, options: any) =>
      key === 'admin-roles-member-count' ? translator.t(key, options) : original(key, options)
    );
    const { fixture, app } = await createComponent();
    const badge = fixture.nativeElement.querySelector('.people-role-rail .badge');
    expect(badge.title).toBe('1 member');
    expect(badge.querySelector('.visually-hidden').textContent).toBe('1 member');
    expect(fixture.nativeElement.querySelector('.people-role-heading [role="status"]').textContent).toBe('1 member');
    app.users.push({ ...app.users[0], id: 'disabled', effectiveLoginDisabled: true });
    app.roleCounts['Admin'].disabled = 1;
    fixture.debugElement.injector.get(ChangeDetectorRef).markForCheck();
    fixture.detectChanges();
    fixture.debugElement.injector.get(ChangeDetectorRef).detectChanges();
    expect(badge.title).toBe('1 member, 1 disabled');
    fixture.destroy();
  });

  it('counts active members separately while retaining disabled users in the member list', async () => {
    translationService.translationMap['admin-roles-member-count'] = '{{count}} member, {{disabled}} disabled';
    const { fixture, app } = await createComponent();
    app.users.push({ ...app.users[0], id: 'disabled', username: 'disabled', effectiveLoginDisabled: true });
    fixture.detectChanges();
    fixture.debugElement.injector.get(ChangeDetectorRef).detectChanges();
    app.roleCounts['Admin'].disabled = 1;
    fixture.debugElement.injector.get(ChangeDetectorRef).markForCheck();
    fixture.detectChanges();
    fixture.debugElement.injector.get(ChangeDetectorRef).detectChanges();
    expect(app.activeMemberCount()).toBe(1);
    expect(app.disabledMemberCount()).toBe(1);
    expect(app.members().length).toBe(2);
    const badge = fixture.nativeElement.querySelector('.people-role-rail .badge');
    expect(badge.querySelector('[aria-hidden="true"]').textContent).toBe('1');
    expect(badge.title).toBe('1 member, 1 disabled');
    expect(fixture.nativeElement.querySelector('.people-role-heading [role="status"]').textContent).toContain(
      '1 member, 1 disabled'
    );
    fixture.destroy();
  });

  it('loads members including admin from the user endpoint and displays counts', async () => {
    const read = spyOn(userService, 'getUsers').and.resolveTo(usersData);
    const { fixture, app } = await createComponent();
    fixture.detectChanges();
    expect(read).toHaveBeenCalledWith({ includeDisabled: true });
    expect(app.members().map(user => user.username)).toEqual(['admin']);
    expect(fixture.nativeElement.querySelector('tbody').textContent).toContain('Local Admin');
    fixture.destroy();
  });

  it('preserves other roles when adding and removing a member', async () => {
    const { fixture, app } = await createComponent();
    const researcher = { id: 'r', name: 'Researcher', users: [], hasRole: true };
    const user = {
      ...app.users[0],
      id: 'candidate',
      username: 'candidate',
      email: 'candidate@example.test',
      roles: [researcher],
    };
    app.users.push(user);
    app.memberSearch = 'EXAMPLE.TEST';
    app.candidates = [user];
    const current = [app.users[0], user];
    spyOn(userService, 'getUsers').and.callFake(() => Promise.resolve(current));
    app.selectedCandidateId = user.id;
    const save = spyOn(userService, 'updateUserRoles').and.resolveTo({ status: true, message: '' });
    await app.addMember();
    expect(save).toHaveBeenCalledWith('candidate', ['Researcher', 'Admin']);
    app.roleCounts['Admin'].removableActive = 2;
    expect(app.members().length).toBe(2);
    app.requestRemoval(user);
    const remove = spyOn(userService, 'removeRoleMember').and.resolveTo({ status: true, roles: [researcher] });
    await app.removeMember();
    expect(remove).toHaveBeenCalledWith(app.selectedRole!.id, 'candidate');
    expect(user.roles.map(role => role.name)).toEqual(['Researcher']);
    fixture.destroy();
  });

  it('protects the last active admin and users with only one role', async () => {
    const { fixture, app } = await createComponent();
    const save = spyOn(userService, 'updateUserRoles');
    const admin = app.users[0];
    expect(app.removeBlockedReason(admin)).toBe('admin-roles-last-admin');
    app.requestRemoval(admin);
    expect(app.pendingRemoval).toBeNull();
    expect(save).not.toHaveBeenCalled();
    app.users.push({ ...admin, id: 'disabled-admin', effectiveLoginDisabled: true });
    expect(app.removeBlockedReason(admin)).toBe('admin-roles-last-admin');
    app.selectedRole = { id: 'r', name: 'Researcher', users: [], hasRole: true };
    admin.roles = [app.selectedRole];
    expect(app.removeBlockedReason(admin)).toBe('admin-roles-default-blocked');
    fixture.destroy();
  });

  it('excludes existing members, disabled users and aliases from add search', async () => {
    const { fixture, app } = await createComponent();
    const base = { ...app.users[0], roles: [], email: 'person@example.test' };
    app.users.push(
      { ...base, id: 'eligible' },
      { ...base, id: 'disabled', effectiveLoginDisabled: true },
      { ...base, id: 'alias', accountLinkState: 'linked-alias' }
    );
    app.memberSearch = 'person@';
    spyOn(userService, 'getUsers').and.resolveTo(app.users);
    await app.searchMembers();
    expect(app.candidates.map(user => user.id)).toEqual(['eligible']);
    fixture.destroy();
  });

  it('leaves membership unchanged when saving fails and permits retry', async () => {
    const { fixture, app } = await createComponent();
    const user: (typeof app.users)[number] = { ...app.users[0], id: 'candidate', roles: [] };
    app.users.push(user);
    app.memberSearch = 'Local';
    app.candidates = [user];
    app.selectedCandidateId = user.id;
    const logError = spyOn(TestBed.inject(LoggerService), 'error');
    const failure = new Error('Save failed');
    const save = spyOn(userService, 'updateUserRoles').and.rejectWith(failure);
    await app.addMember();
    expect(user.roles).toEqual([]);
    expect(app.saveError).toBe('Save failed');
    expect(app.saving).toBeFalse();
    save.and.resolveTo({ status: true, message: '' });
    await app.addMember();
    expect(user.roles.map(role => role.name)).toEqual(['Admin']);
    expect(logError.calls.allArgs()).toEqual([['Failed to update role membership', failure]]);
    expect(logError.calls.argsFor(0)[1]).toBe(failure);
    fixture.destroy();
  });
  it('uses the brand and portal path for navigation', async () => {
    userService.brandingAndPortalUrl = '/default/rdmp';
    const { fixture } = await createComponent();
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('.rb-admin-crumbs a').getAttribute('href')).toBe('/default/rdmp/admin');
    expect(fixture.nativeElement.querySelector('.rb-admin-page-actions a').getAttribute('href')).toBe(
      '/default/rdmp/admin/users'
    );
    fixture.destroy();
  });

  it('marks the configured default and replaces the only non-default role in one request', async () => {
    const { fixture, app } = await createComponent();
    const researcher = {
      id: 'r',
      name: 'Researcher',
      users: [],
      hasRole: true,
      descriptionKey: 'admin-roles-description-researcher',
    };
    const guest = { id: 'g', name: 'Guest', users: [], hasRole: true, isDefault: true };
    app.roles = [researcher, guest];
    app.selectedRole = researcher;
    const user: (typeof app.users)[number] = { ...app.users[0], id: 'only-role', roles: [researcher] };
    app.users = [user];
    app.requestRemoval(user);
    expect(app.pendingRemoval).toBe(user);
    fixture.detectChanges();
    await new Promise<void>(resolve => app.removeMemberModal!.onShown.subscribe(() => resolve()));
    await fixture.whenStable();
    fixture.detectChanges();
    expect(document.activeElement?.textContent?.trim()).toBe('manage-users-cancel');
    expect(fixture.nativeElement.querySelector('.modal-body').textContent).toContain('admin-roles-replace-confirm');
    const remove = spyOn(userService, 'removeRoleMember').and.resolveTo({ status: true, roles: [guest] });
    const hidden = new Promise<void>(resolve => app.removeMemberModal!.onHidden.subscribe(() => resolve()));
    await app.removeMember();
    await hidden;
    fixture.detectChanges();
    expect(remove).toHaveBeenCalledOnceWith('r', 'only-role');
    expect(user.roles).toEqual([guest]);
    app.selectedRole = guest;
    app.requestRemoval(user);
    fixture.detectChanges();
    fixture.debugElement.injector.get(ChangeDetectorRef).detectChanges();
    const blocked = fixture.debugElement.query(By.directive(ModalDirective)).injector.get(ModalDirective);
    await new Promise<void>(resolve => blocked.onShown.subscribe(() => resolve()));
    expect(app.blockedRemoval).toBe('admin-roles-default-blocked');
    expect(fixture.nativeElement.textContent).toContain('admin-roles-default-badge');
    expect(fixture.nativeElement.textContent).toContain('admin-roles-default-note');
    const blockedHidden = new Promise<void>(resolve => blocked.onHidden.subscribe(() => resolve()));
    blocked.hide();
    await blockedHidden;
    fixture.destroy();
  });

  it('edits, cancels and saves descriptions without changing the role name', async () => {
    const { fixture, app } = await createComponent();
    app.selectedRole!.description = 'Original';
    app.startDescriptionEdit();
    app.descriptionDraft = 'Draft';
    app.editingDescription = false;
    expect(app.selectedRole!.description).toBe('Original');
    app.startDescriptionEdit();
    app.descriptionDraft = 'Edited description';
    const save = spyOn(userService, 'updateRoleDescription').and.resolveTo({ status: true });
    await app.saveDescription();
    fixture.detectChanges();
    expect(save).toHaveBeenCalledOnceWith(app.selectedRole!.id, 'Edited description');
    expect(app.selectedRole!.description).toBe('Edited description');
    expect(app.editingDescription).toBeFalse();
    expect(fixture.nativeElement.textContent).toContain('Edited description');
    fixture.destroy();
  });

  it('retains the draft when the description save fails', async () => {
    const { fixture, app } = await createComponent();
    app.startDescriptionEdit();
    app.descriptionDraft = 'Retry this';
    spyOn(userService, 'updateRoleDescription').and.rejectWith(new Error('Unavailable'));
    await app.saveDescription();
    expect(app.descriptionDraft).toBe('Retry this');
    expect(app.editingDescription).toBeTrue();
    expect(app.saveError).toBeTruthy();
    expect(app.saving).toBeFalse();
    fixture.destroy();
  });

  it('disables last-admin removal and links to the single footer explanation', async () => {
    const { fixture, app } = await createComponent();
    fixture.detectChanges();
    const button = fixture.nativeElement.querySelector('tbody button.btn-outline-danger');
    expect(app.removeBlockedReason(app.users[0])).toBe('admin-roles-last-admin');
    expect(button.disabled).toBeTrue();
    const reason = fixture.nativeElement.querySelector('[id="' + button.getAttribute('aria-describedby') + '"]');
    expect(reason.textContent.trim()).toBeTruthy();
    expect(reason.closest('.card-footer')).not.toBeNull();
    expect(button.getAttribute('aria-describedby')).toBe('role-admin-protection');
    expect(fixture.nativeElement.querySelector('[id="role-blocked-' + app.users[0].id + '"]')).toBeNull();
    fixture.destroy();
  });
  it('does not assign a role when Enter is pressed in search, even with a selected candidate', async () => {
    const { fixture, app } = await createComponent();
    app.selectedRole = { id: 'r', name: 'Researcher' } as any;
    app.users[0].id = 'admin';
    app.memberSearch = 'Local';
    spyOn(userService, 'getUsers').and.resolveTo(app.users);
    await app.searchMembers();
    app.selectedCandidateId = 'admin';
    fixture.detectChanges();
    const save = spyOn(userService, 'updateUserRoles').and.resolveTo({ status: true });
    const input = fixture.nativeElement.querySelector('#role-member-search');
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    expect(save).not.toHaveBeenCalled();
    await app.addMember();
    expect(save).toHaveBeenCalled();
    fixture.destroy();
  });
  it('pages members and rejects stale candidate searches after switching roles', async () => {
    const { fixture, app } = await createComponent();
    const result = {
      records: [],
      summary: { numFound: 140, page: 2, start: 25 },
      roleCounts: { Researcher: { active: 130, disabled: 10, removableActive: 130 } },
    };
    const read = spyOn(userService, 'getUserPage').and.resolveTo(result);
    app.selectedRole = { id: 'r', name: 'Researcher' } as any;
    await app.loadMembers(2);
    expect(read).toHaveBeenCalledWith(jasmine.objectContaining({ page: 2, role: 'Researcher', includeDisabled: true }));
    expect(app.totalPages).toBe(6);
    expect(app.activeMemberCount()).toBe(130);
    let resolve!: (value: any) => void;
    read.and.returnValue(new Promise(done => (resolve = done)));
    app.memberSearch = 'someone';
    const pending = app.searchMembers();
    const oldResolve = resolve;
    read.and.resolveTo(result);
    await app.selectRole({ id: 'g', name: 'Guest' } as any);
    oldResolve({ ...result, records: [{ id: 'stale' }] });
    await pending;
    expect(app.candidates).toEqual([]);
    fixture.destroy();
  });

  for (const status of [0, 400, 403, 500]) {
    for (const shape of ['message', 'errors', 'fallback']) {
      it(`preserves changes after a rejected save (${status}, ${shape})`, async () => {
        const detail = 'Rejected operation';
        const expected = shape === 'fallback' ? translationService.t('admin-roles-save-error') : detail;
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
        const { fixture, app } = await createComponent();
        try {
          const user: (typeof app.users)[number] = { ...app.users[0], roles: [] };
          app.candidates = [user];
          app.selectedCandidateId = user.id;
          const logError = spyOn(TestBed.inject(LoggerService), 'error');
          spyOn(userService, 'updateUserRoles').and.rejectWith(failure);
          await app.addMember();
          expect(userService.updateUserRoles).toHaveBeenCalledOnceWith(user.id, [app.selectedRole!.name]);
          expect(app.saveError).toBe(expected);
          expect(app.saving).toBeFalse();
          expect(app.candidates[0]).toBe(user);
          expect(app.selectedCandidateId).toBe(user.id);
          expect(user.roles).toEqual([]);

          const role = app.selectedRole!;
          const original = role.description;
          app.startDescriptionEdit();
          app.descriptionDraft = 'Edited description';
          const save = spyOn(userService, 'updateRoleDescription').and.rejectWith(failure);
          await app.saveDescription();
          expect(save).toHaveBeenCalledOnceWith(role.id, app.descriptionDraft);
          expect(app.saveError).toBe(expected);
          expect(app.editingDescription).toBeTrue();
          expect(role.description).toBe(original);
          expect(app.descriptionDraft).toBe('Edited description');
          expect(app.saving).toBeFalse();
          save.and.resolveTo({ status: true });
          await app.saveDescription();
          expect(role.description).toBe('Edited description');
          expect(app.editingDescription).toBeFalse();

          const member = { ...user, roles: [role, { ...role, id: 'additional' }] };
          app.roleCounts[role.name] = { ...app.roleCounts[role.name], removableActive: 2 };
          app.requestRemoval(member);
          fixture.detectChanges();
          await new Promise<void>(resolve => app.removeMemberModal!.onShown.subscribe(() => resolve()));
          const hide = spyOn(app.removeMemberModal!, 'hide').and.callThrough();
          const remove = spyOn(userService, 'removeRoleMember').and.rejectWith(failure);
          const roles = [...member.roles];
          await app.removeMember();
          expect(remove).toHaveBeenCalledOnceWith(role.id, member.id);
          expect(app.pendingRemoval).toBe(member);
          expect(member.roles).toEqual(roles);
          expect(app.saveError).toBe(expected);
          expect(app.saving).toBeFalse();
          remove.and.resolveTo({ status: false, roles: [] });
          await app.removeMember();
          expect(app.saveError).toBe(translationService.t('admin-roles-save-error'));
          expect(app.pendingRemoval).toBe(member);
          expect(member.roles).toEqual(roles);
          expect(app.saving).toBeFalse();
          expect(hide).not.toHaveBeenCalled();
          remove.and.resolveTo({ status: true, roles: [roles[1]] });
          const hidden = new Promise<void>(resolve => app.removeMemberModal!.onHidden.subscribe(() => resolve()));
          await app.removeMember();
          await hidden;
          expect(remove).toHaveBeenCalledTimes(3);
          expect(hide).toHaveBeenCalledTimes(1);
          expect(member.roles).toEqual([roles[1]]);
          expect(app.saving).toBeFalse();
          expect(logError.calls.allArgs()).toEqual([['Failed to update role membership', failure]]);
          expect(logError.calls.argsFor(0)[1]).toBe(failure);
        } finally {
          fixture.destroy();
        }
      });
    }
  }
});
