import { expect } from 'chai';
const { current: portal, service } = require('../../helpers/portalFixture.cjs');


describe('DashboardTypesService', function () {
    let originalRecordTypesService;
    let originalWorkflowStepsService;
    let originalDashboardConfigService;

    before(function () {
        originalRecordTypesService = portal().services.RecordTypesService;
        originalWorkflowStepsService = portal().services.WorkflowStepsService;
        originalDashboardConfigService = portal().services.DashboardConfigService;
    });

    after(function () {
        portal().services.RecordTypesService = originalRecordTypesService;
        portal().services.WorkflowStepsService = originalWorkflowStepsService;
        portal().services.DashboardConfigService = originalDashboardConfigService;
    });

    describe('bootstrap with the selected reference repository', function () {
        const brand = { id: new (require('mongodb').ObjectId)().toHexString(), name: 'reference-fixture' };
        let originalAppMode;
        let originalDashboardTypeConfig;
        let repository;

        before(function () {
            originalAppMode = service('DashboardTypesService').input.config.appmode;
            originalDashboardTypeConfig = service('DashboardTypesService').input.config.dashboardtype;
            repository = require('@researchdatabox/redbox-core/dist/persistence/runtime.js').getReferenceRepositories(portal().owner).dashboardTypes;
        });
        beforeEach(async function () {
            await repository.removeForBrand(brand.id);
            service('DashboardTypesService').input.config.appmode = { bootstrapAlways: false };
            service('DashboardTypesService').input.config.dashboardtype = { type1: { formatRules: {}, searchable: true } };
        });
        afterEach(async function () {
            try { await repository.removeForBrand(brand.id); }
            finally {
                service('DashboardTypesService').input.config.appmode = originalAppMode;
                service('DashboardTypesService').input.config.dashboardtype = originalDashboardTypeConfig;
            }
        });
        it('bootstraps absent definitions and retains create-only brand keys', async function () {
            const result = await service('DashboardTypesService').bootstrap(brand);
            expect(result).to.have.lengthOf(1);
            expect(result[0].name).to.equal('type1');
            const stored = await repository.findByName(brand.id, 'type1');
            expect(stored.key).to.equal(`${brand.id}_type1`);
            expect(stored.system).to.equal(true);
        });
        it('retains stored definitions instead of replacing them from config', async function () {
            const stored = await repository.createDefinition({ name: 'existing', branding: brand.id, formatRules: {}, searchable: false });
            const result = await service('DashboardTypesService').bootstrap(brand);
            expect(result.map(type => type.name)).to.deep.equal(['existing']);
            expect(result[0].searchable).to.equal(false);
            expect((await repository.findByName(brand.id, 'existing')).id).to.equal(stored.id);
        });
    });

    describe('template extraction from independent settings', function () {
        let originalDashboardConfigService;
        before(function () { originalDashboardConfigService = portal().services.DashboardConfigService; });
        after(function () { portal().services.DashboardConfigService = originalDashboardConfigService; });

        const settings = {
            searchable: true,
            showStageTitle: true,
            tableConfig: {
                rowConfig: [{ title: 'Custom', variable: 'custom.field', template: '<b>{{custom.field}}</b>' }],
                rowRulesConfig: [],
                groupRowConfig: [],
                groupRowRulesConfig: [],
                formatRules: { queryFilters: { rdmp: [{ filterType: 'text', filterFields: [{ name: 'T', path: 'metadata.title', template: '{{filterTemplate}}' }] }] } }
            }
        };

        it('returns null table config when a stage has no saved settings', async function () {
            portal().services.DashboardConfigService = { getRuntimeTargetSettings: () => Promise.resolve(null) };
            const result = await service('DashboardTypesService').getDashboardTableConfig({ name: 'default' }, 'rdmp', 'draft');
            expect(result).to.be.null;
        });

        it('extracts only the saved columns and search filter templates, keyed by target and fingerprint', async function () {
            portal().services.DashboardConfigService = { getRuntimeTargetSettings: () => Promise.resolve({ settings, fingerprint: '0123456789abcdef0123' }) };
            const templates = await service('DashboardTypesService').extractDashboardTemplates({ name: 'default' }, 'rdmp', 'draft');
            expect(templates.map(t => t.value)).to.deep.equal(['<b>{{custom.field}}</b>', '{{filterTemplate}}']);
            expect(templates[0].key).to.deep.equal(['default', 'workflow', 'rdmp', 'draft', '0123456789abcdef', 'rowConfig', '0', 'custom.field']);
            expect(templates[1].key).to.include('filters');
        });
    });
});
