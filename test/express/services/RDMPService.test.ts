import { expect } from 'chai';
import { firstValueFrom } from 'rxjs';
import * as path from 'node:path';
const coreRoot = path.dirname(require.resolve('@researchdatabox/redbox-core/package.json'));
const { getIdentityRepositories } = require(path.join(coreRoot, 'dist/persistence/runtime.js'));
const { current, service } = require('../../helpers/portalFixture.cjs');
const identities = () => getIdentityRepositories(current().owner);
describe('The RDMPService', function () {
    const userAdminDefault = {
        type: 'local',
        name: 'admin',
        username: 'admin',
        password: 'rbadmin',
        email: "admin@redboxresearchdata.com.au"
    };
    const userAdmin1 = {
        type: 'local',
        name: 'admin1',
        username: 'admin1',
        password: 'rbadmin1',
        email: "admin1@redboxresearchdata.com.au"
    };
    const userNotInDB1 = {
        type: 'local',
        name: 'standard1',
        username: 'standard1',
        password: 'rbstandard1',
        email: "standard1@redboxresearchdata.com.au"
    };
    const userNotInDB2 = {
        type: 'local',
        name: 'standard2',
        username: 'standard2',
        password: 'rbstandard2',
        email: "standard2@redboxresearchdata.com.au"
    };
    let createdId: string | undefined;
    let expectedIds: string[];
    async function checkUsers() {
        const users = await identities().list('user', {});
        expect(users.map((user: { id: unknown }) => String(user.id)).sort()).to.eql(expectedIds);
        const count = users.filter((user: { username: string; email: string }) =>
            [userAdminDefault, userAdmin1, userNotInDB1, userNotInDB2].some(candidate =>
                candidate.username === user.username || candidate.email === user.email)
        ).length;
        expect(count).equal(2);
    }

    before(async function () {
        const users = await identities().list('user', {});
        expect(users.filter((user: { username: string; email: string }) => user.username === userAdminDefault.username &&
            user.email === userAdminDefault.email)).to.have.length(1);
        const created = await identities().create('user', userAdmin1);
        if (!created.id) throw new Error('Missing created user id');
        createdId = String(created.id);
        expectedIds = [...users.map((user: { id: unknown }) => String(user.id)), createdId].sort();
        await checkUsers();
    });
    after(async function () {
        if (createdId) await identities().remove('user', { id: createdId });
    });
    describe('assign permissions as expected', function () {
        it('assignPermissions with no viewers or editors', async function () {
            const oid = "assignPermissions-no-viewers-no-editors";
            const record = {
                metaMetadata: {},
                workflow: {},
                authorization: {
                    edit: [],
                    view: [],
                    editRoles: ['Admin'],
                    viewRoles: ['Admin'],
                    editPending: [],
                    viewPending: []
                },
                metadata: {
                    contributor_ci: {
                        "text_full_name": "AAAA AAAA",
                        "full_name_honorific": " AAAA AAAA",
                        "email": [userAdminDefault.email],
                        "orcid": ""
                    }
                }
            };
            const options = {
                "emailProperty": "email",
                "editContributorProperties": [
                    "metadata.contributor_data_manager",
                    "metadata.dataowner_email"
                ],
                "viewContributorProperties": [
                    "metadata.contributor_data_manager",
                    "metadata.contributor_supervisor",
                    "metadata.contributors"
                ],
                "recordCreatorPermissions": "view&edit"
            };
            const assigned = await firstValueFrom<any>(service('RDMPService').assignPermissions(oid, record, options, undefined));
            expect(assigned.authorization.edit).to.be.empty;
            expect(assigned.authorization.view).to.be.empty;
            expect(assigned.authorization.editPending).to.be.empty;
            expect(assigned.authorization.viewPending).to.be.empty;
            await checkUsers();
        });
        it('assignPermissions with only viewers', async function () {
            const oid = "assignPermissions-has-viewers-no-editors";
            const record = {
                metaMetadata: {},
                workflow: {},
                authorization: {
                    edit: [],
                    view: [],
                    editRoles: ['Admin'],
                    viewRoles: ['Admin'],
                    editPending: [],
                    viewPending: []
                },
                metadata: {
                    contributor_ci: {
                        "text_full_name": "AAAA AAAA",
                        "full_name_honorific": " AAAA AAAA",
                        "email": [userAdminDefault.email],
                        "orcid": ""
                    }
                }
            };
            const options = {
                "emailProperty": "email",
                "editContributorProperties": [
                    "metadata.contributor_data_manager",
                    "metadata.dataowner_email"
                ],
                "viewContributorProperties": [
                    "metadata.contributor_ci",
                    "metadata.contributor_data_manager",
                    "metadata.contributor_supervisor",
                    "metadata.contributors"
                ],
                "recordCreatorPermissions": "view&edit"
            };
            const assigned = await firstValueFrom<any>(service('RDMPService').assignPermissions(oid, record, options, undefined));
            expect(assigned.authorization.edit).to.be.empty;
            expect(assigned.authorization.view).eql([userAdminDefault.name]);
            expect(assigned.authorization.editPending).to.be.empty;
            expect(assigned.authorization.viewPending).to.be.empty;
            await checkUsers();
        });
        it('assignPermissions with only editors', async function () {
            const oid = "assignPermissions-no-viewers-has-editors";
            const record = {
                metaMetadata: {},
                workflow: {},
                authorization: {
                    edit: [],
                    view: [],
                    editRoles: ['Admin'],
                    viewRoles: ['Admin'],
                    editPending: [],
                    viewPending: []
                },
                metadata: {
                    contributor_ci: {
                        "text_full_name": "AAAA AAAA",
                        "full_name_honorific": " AAAA AAAA",
                        "email": [userAdminDefault.email],
                        "orcid": ""
                    }
                }
            };
            const options = {
                "emailProperty": "email",
                "editContributorProperties": [
                    "metadata.contributor_ci",
                    "metadata.contributor_data_manager",
                    "metadata.dataowner_email"
                ],
                "viewContributorProperties": [
                    "metadata.contributor_data_manager",
                    "metadata.contributor_supervisor",
                    "metadata.contributors"
                ],
                "recordCreatorPermissions": "view&edit"
            };
            const assigned = await firstValueFrom<any>(service('RDMPService').assignPermissions(oid, record, options, undefined));
            expect(assigned.authorization.edit).eql([userAdminDefault.name]);
            expect(assigned.authorization.view).to.be.empty;
            expect(assigned.authorization.editPending).to.be.empty;
            expect(assigned.authorization.viewPending).to.be.empty;
            await checkUsers();
        });
    });
    describe('complex assign permissions as expected', function () {
        it('complexAssignPermissions with no viewers or editors', async function () {
            const oid = "complexAssignPermissions-no-viewers-no-editors";
            const record = {
                metaMetadata: {},
                workflow: {},
                authorization: {
                    edit: [],
                    view: [],
                    editRoles: ['Admin'],
                    viewRoles: ['Admin'],
                    editPending: [],
                    viewPending: []
                },
                metadata: {
                    contributor_dmp_permissions: [
                        {
                            "text_full_name": "AAAA AAAA",
                            "full_name_honorific": "AAAA AAAA",
                            "email": [userAdminDefault.email],
                            "role": "View&Edit"
                        },
                        {
                            "text_full_name": "BBBB BBBB",
                            "full_name_honorific": "",
                            "email": [userAdmin1.email],
                            "role": "View"
                        }
                    ],
                    contributor_ci: {
                        "text_full_name": "AAAA AAAA",
                        "full_name_honorific": " AAAA AAAA",
                        "email": [userAdminDefault.email],
                        "orcid": "",
                        "role": "",
                    }
                }
            };
            const options = {
                "emailProperty": "email",
                "userProperties": [
                    "metadata.contributor_ci"
                ],
                "editPermissionRule": "<%= role == 'View&Edit' %>",
                "viewPermissionRule": "<%= role == 'View&Edit' ||  role == 'View' %>",
                "recordCreatorPermissions": "view&edit"
            };
            const assigned = await firstValueFrom<any>(service('RDMPService').complexAssignPermissions(oid, record, options));
            expect(assigned.authorization.edit).to.be.empty;
            expect(assigned.authorization.view).to.be.empty;
            expect(assigned.authorization.editPending).to.be.empty;
            expect(assigned.authorization.viewPending).to.be.empty;
            await checkUsers();
        });
        it('complexAssignPermissions with only editors', async function () {
            const oid = "complexAssignPermissions-no-viewers-has-editors";
            const record = {
                metaMetadata: {},
                workflow: {},
                authorization: {
                    edit: [],
                    view: [],
                    editRoles: ['Admin'],
                    viewRoles: ['Admin'],
                    editPending: [],
                    viewPending: []
                },
                metadata: {
                    contributor_dmp_permissions: [
                        {
                            "text_full_name": "AAAA AAAA",
                            "full_name_honorific": "AAAA AAAA",
                            "email": [userAdminDefault.email],
                            "role": "View&Edit"
                        }
                    ]
                }
            };
            const options = {
                "emailProperty": "email",
                "userProperties": [
                    "metadata.contributor_dmp_permissions"
                ],
                "editPermissionRule": "<%= role == 'View&Edit' %>",
                "viewPermissionRule": "<%= role == 'View' %>",
                "recordCreatorPermissions": "view&edit"
            };
            const assigned = await firstValueFrom<any>(service('RDMPService').complexAssignPermissions(oid, record, options));
            expect(assigned.authorization.edit).to.eql([userAdminDefault.name]);
            expect(assigned.authorization.view).to.be.empty;
            expect(assigned.authorization.editPending).to.be.empty;
            expect(assigned.authorization.viewPending).to.be.empty;
            await checkUsers();
        });
        it('complexAssignPermissions with only viewers', async function () {
            const oid = "complexAssignPermissions-has-viewers-no-editors";
            const record = {
                metaMetadata: {},
                workflow: {},
                authorization: {
                    edit: [],
                    view: [],
                    editRoles: ['Admin'],
                    viewRoles: ['Admin'],
                    editPending: [],
                    viewPending: []
                },
                metadata: {
                    contributor_dmp_permissions: [
                        {
                            "text_full_name": "BBBB BBBB",
                            "full_name_honorific": "",
                            "email": [userAdmin1.email],
                            "role": "View"
                        }
                    ]
                }
            };
            const options = {
                "emailProperty": "email",
                "userProperties": [
                    "metadata.contributor_dmp_permissions"
                ],
                "editPermissionRule": "<%= role == 'View&Edit' %>",
                "viewPermissionRule": "<%= role == 'View&Edit' ||  role == 'View' %>",
                "recordCreatorPermissions": "view&edit"
            };
            const assigned = await firstValueFrom<any>(service('RDMPService').complexAssignPermissions(oid, record, options));
            expect(assigned.authorization.edit).to.be.empty;
            expect(assigned.authorization.view).eql([userAdmin1.name]);
            expect(assigned.authorization.editPending).to.be.empty;
            expect(assigned.authorization.viewPending).to.be.empty;
            await checkUsers();
        });
        it('complexAssignPermissions to expected users', async function () {
            const oid = "complexAssignPermissions-to-expected-users";
            const record = {
                metaMetadata: {},
                workflow: {},
                authorization: {
                    edit: [],
                    view: [],
                    editRoles: ['Admin'],
                    viewRoles: ['Admin'],
                    editPending: [],
                    viewPending: []
                },
                metadata: {
                    contributor_dmp_permissions: [
                        {
                            "text_full_name": "AAAA AAAA",
                            "full_name_honorific": "AAAA AAAA",
                            "email": [userAdminDefault.email],
                            "role": "View&Edit"
                        },
                        {
                            "text_full_name": "BBBB BBBB",
                            "full_name_honorific": "",
                            "email": [userAdmin1.email],
                            "role": "View"
                        },
                        {
                            "text_full_name": "CCCC CCCC",
                            "full_name_honorific": "",
                            "email": [userNotInDB1.email],
                            "role": "View&Edit"
                        },
                        {
                            "text_full_name": "DDDD DDDD",
                            "full_name_honorific": "",
                            "email": [userNotInDB2.email],
                            "role": "View"
                        }
                    ]
                }
            };
            const options = {
                "emailProperty": "email",
                "userProperties": [
                    "metadata.contributor_dmp_permissions"
                ],
                "editPermissionRule": "<%= role == 'View&Edit' %>",
                "viewPermissionRule": "<%= role == 'View&Edit' ||  role == 'View' %>",
                "recordCreatorPermissions": "view&edit"
            };
            const assigned = await firstValueFrom<any>(service('RDMPService').complexAssignPermissions(oid, record, options));
            expect(assigned.authorization.edit).eql([userAdminDefault.name]);
            expect(assigned.authorization.view).eql([userAdminDefault.name, userAdmin1.name]);
            expect(assigned.authorization.editPending).eql([userNotInDB1.email]);
            expect(assigned.authorization.viewPending).eql([userNotInDB1.email, userNotInDB2.email]);
            await checkUsers();
        });
    });
});
