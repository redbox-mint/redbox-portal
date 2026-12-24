let expect: Chai.ExpectStatic;
import * as path from 'path';
import * as fs from 'fs';
import * as vm from 'vm';
const fsPromises = fs.promises;
import * as os from 'os';
import * as sinon from 'sinon';

import * as redboxLoader from '../../src/loader';

async function createHookModule(sandboxDir: string, packageName: string, packageJson: Record<string, unknown>, indexJs: string): Promise<void> {
    const moduleDir = path.join(sandboxDir, 'node_modules', packageName);
    await fsPromises.mkdir(moduleDir, { recursive: true });
    await fsPromises.writeFile(path.join(moduleDir, 'package.json'), JSON.stringify(packageJson, null, 2));
    await fsPromises.writeFile(path.join(moduleDir, 'index.js'), indexJs);
    for (const request of [`${packageName}/package.json`, packageName]) {
        try {
            delete require.cache[require.resolve(request, { paths: [sandboxDir] })];
        } catch {
            // Ignore unresolved cache entries for freshly created test modules.
        }
    }
}

describe('redbox-loader', function () {
    this.timeout(10000);

    // Create a unique temp directory for each test run
    const sandboxDir = path.join(os.tmpdir(), 'redbox-loader-test-' + Date.now());
    let originalEnv: NodeJS.ProcessEnv;

    before(async function () {
        ({ expect } = await import('chai'));
        // Ensure we can load the module and it doesn't crash
        expect(redboxLoader).to.be.an('object');
    });

    beforeEach(async function () {
        originalEnv = { ...process.env };
        await fsPromises.mkdir(sandboxDir, { recursive: true });
        // Create basic api structure
        await fsPromises.mkdir(path.join(sandboxDir, 'api', 'models'), { recursive: true });
        await fsPromises.mkdir(path.join(sandboxDir, 'api', 'policies'), { recursive: true });
        await fsPromises.mkdir(path.join(sandboxDir, 'api', 'middleware'), { recursive: true });
        await fsPromises.mkdir(path.join(sandboxDir, 'api', 'responses'), { recursive: true });
        await fsPromises.mkdir(path.join(sandboxDir, 'api', 'services'), { recursive: true });
        await fsPromises.mkdir(path.join(sandboxDir, 'api', 'controllers'), { recursive: true });
        await fsPromises.mkdir(path.join(sandboxDir, 'api', 'form-config'), { recursive: true });
        // Create config directory for config shims and bootstrap
        await fsPromises.mkdir(path.join(sandboxDir, 'config'), { recursive: true });

        // Mock package.json
        await fsPromises.writeFile(path.join(sandboxDir, 'package.json'), JSON.stringify({
            name: 'test-app',
            dependencies: {},
            devDependencies: {}
        }));
    });

    afterEach(async function () {
        process.env = originalEnv;
        try {
            await fsPromises.rm(sandboxDir, { recursive: true, force: true });
        } catch (e: any) {
            console.warn('Could not cleanup sandbox:', e.message);
        }
    });

    describe('writeFileIfChanged', function () {
        it('should write file if it does not exist', async function () {
            const file = path.join(sandboxDir, 'test.txt');
            const written = await redboxLoader.writeFileIfChanged(file, 'hello');
            expect(written).to.be.true;
            const content = await fsPromises.readFile(file, 'utf8');
            expect(content).to.equal('hello');
        });

        it('should write file if content is different', async function () {
            const file = path.join(sandboxDir, 'test.txt');
            await fsPromises.writeFile(file, 'hello');

            const written = await redboxLoader.writeFileIfChanged(file, 'world');
            expect(written).to.be.true;
            const content = await fsPromises.readFile(file, 'utf8');
            expect(content).to.equal('world');
        });

        it('should NOT write file if content is identical', async function () {
            const file = path.join(sandboxDir, 'test.txt');
            await fsPromises.writeFile(file, 'hello');

            // Ensure file mtime is older
            const oldTime = new Date('2020-01-01');
            await fsPromises.utimes(file, oldTime, oldTime);

            const written = await redboxLoader.writeFileIfChanged(file, 'hello');
            expect(written).to.be.false;

            const stat = await fsPromises.stat(file);
            expect(stat.mtime.getTime()).to.equal(oldTime.getTime());
        });
    });

    describe('mergeRedboxConfig', function () {
        describe('auth.rules', function () {
            const coreRules = [
                { path: '/:branding/:portal/workspaces(/*)', role: 'Admin', can_update: true },
                { path: '/:branding/:portal/workspaces(/*)', role: 'Librarians', can_update: true },
                { path: '/:branding/:portal/workspaces(/*)', role: 'Researcher', can_update: true }
            ];
            const supportRules = [
                { path: '/:branding/:portal/admin/supportAgreement(/*)', role: 'Admin', can_read: true },
                { path: '/:branding/:portal/ws/supportAgreement(/*)', role: 'Researcher', can_read: true },
                { path: '/:branding/:portal/supportAgreement(/*)', role: 'Guest', can_read: true }
            ];
            const catalogRules = [
                { path: '/:branding/:portal/ws/catalog(/*)', role: 'Researcher', can_update: true }
            ];

            it('appends one hook without losing core rules or inheriting flags by index', function () {
                const merged = redboxLoader.mergeRedboxConfig('auth', { rules: coreRules }, { rules: supportRules });
                expect(merged.rules).to.deep.equal([...coreRules, ...supportRules]);
            });

            it('preserves all core and two hooks rules in layer order', function () {
                const merged = redboxLoader.mergeRedboxConfig('auth',
                    { rules: coreRules }, { rules: catalogRules }, { rules: supportRules });
                expect(merged.rules).to.deep.equal([...coreRules, ...catalogRules, ...supportRules]);
            });

            it('keeps an explicit replacement list exactly, including the existing combined-list workaround', function () {
                const combinedRules = [...coreRules, ...catalogRules, ...supportRules];
                const merged = redboxLoader.mergeRedboxConfig('auth',
                    { rules: coreRules }, { rules: catalogRules }, { rules: supportRules },
                    { _dontMerge: ['rules'], rules: combinedRules });
                expect(merged).to.deep.equal({ rules: combinedRules });
                expect(redboxLoader.mergeRedboxConfig('auth', { rules: coreRules }, {
                    _dontMerge: ['rules'], rules: [supportRules[0], supportRules[0]]
                })).to.deep.equal({ rules: [supportRules[0], supportRules[0]] });
                expect(redboxLoader.mergeRedboxConfig('auth', { rules: coreRules }, {
                    _dontMerge: ['rules'], rules: []
                })).to.deep.equal({ rules: [] });
            });

            it('appends later hooks after an explicit replacement', function () {
                const merged = redboxLoader.mergeRedboxConfig('auth', { rules: coreRules }, {
                    _dontMerge: ['rules'], rules: catalogRules
                }, { rules: supportRules });
                expect(merged.rules).to.deep.equal([...catalogRules, ...supportRules]);
            });

            it('removes exact duplicates within and across ordinary layers regardless of property order', function () {
                const duplicate = { can_read: true, role: 'Admin', path: supportRules[0].path };
                const merged = redboxLoader.mergeRedboxConfig('auth',
                    { rules: [...coreRules, coreRules[0]] },
                    { rules: [...coreRules, ...supportRules, duplicate] },
                    { rules: supportRules });
                expect(merged.rules).to.deep.equal([...coreRules, ...supportRules]);
            });

            it('retains distinct flags, branding and roles without overriding or merging grants', function () {
                const rule = { path: '/shared', role: 'Researcher', can_read: true };
                const distinct = [
                    { ...rule, can_read: false, can_update: true },
                    { ...rule, branding: 'institution' },
                    { ...rule, role: 'Librarians' },
                    { ...rule, can_update: false }
                ];
                const merged = redboxLoader.mergeRedboxConfig('auth', { rules: [rule] }, { rules: distinct });
                expect(merged.rules).to.deep.equal([rule, ...distinct]);
            });

            it('leaves rules alone when a layer omits them and merges other auth keys normally', function () {
                const merged = redboxLoader.mergeRedboxConfig('auth', {
                    rules: coreRules, roles: [{ name: 'Admin' }, { name: 'Guest' }],
                    default: { local: { enabled: true, usernameField: 'username' } }
                }, {
                    _dontMerge: ['rules'], roles: [{ name: 'InstitutionAdmin' }],
                    default: { local: { usernameField: 'email' } }
                }, {});
                expect(merged).to.deep.equal({
                    rules: coreRules, roles: [{ name: 'InstitutionAdmin' }, { name: 'Guest' }],
                    default: { local: { enabled: true, usernameField: 'email' } }
                });
                expect(redboxLoader.mergeRedboxConfig('auth', { loginPath: 'user/login' }, {}))
                    .to.deep.equal({ loginPath: 'user/login' });
            });

            it('does not mutate or alias input rules or replacement directives', function () {
                const core = { rules: coreRules };
                const hook = { rules: supportRules };
                const replacement = { _dontMerge: ['rules'], rules: catalogRules };
                const before = JSON.stringify([core, hook, replacement]);
                const appended = redboxLoader.mergeRedboxConfig('auth', core, hook);
                const replaced = redboxLoader.mergeRedboxConfig('auth', core, replacement);
                expect(appended.rules).to.deep.equal([...coreRules, ...supportRules]);
                expect(replaced.rules).to.deep.equal(catalogRules);
                (appended.rules as typeof coreRules)[0].can_update = false;
                (appended.rules as typeof supportRules)[coreRules.length].can_read = false;
                (replaced.rules as typeof catalogRules)[0].path = '/changed';
                expect(JSON.stringify([core, hook, replacement])).to.equal(before);
                expect(redboxLoader.mergeRedboxConfig('auth', core, hook).rules)
                    .to.deep.equal([...coreRules, ...supportRules]);
            });
        });

        it('ignores optional nullish configuration layers for each merge mode', () => {
            for (const name of ['vocab', 'agendaQueue', 'brandingConfigurationDefaults']) {
                const layers = [{ queries: { core: true } }, undefined, null, { queries: { hook: true } }];
                const merged = redboxLoader.mergeRedboxConfig(name, ...layers as any[]);
                expect(merged.queries).to.deep.equal({ core: true, hook: true });
            }
        });

        it('preserves runtime plugin instances while cloning plain config containers', async function () {
            class InstitutionPlugin {
                #enabled = true;
                apply(compiler: import('webpack').Compiler): void {
                    if (this.#enabled) {
                        compiler.hooks.done.tap('InstitutionPlugin', () => {});
                    }
                }
            }
            const plugin = new InstitutionPlugin();
            const core = { config: [{ mode: 'none', plugins: [plugin] }] };
            const merged = redboxLoader.mergeRedboxConfig('webpack', core, {});
            const config = (merged.config as import('webpack').Configuration[])[0];
            expect(config.plugins![0]).to.equal(plugin);
            expect(merged.config).not.to.equal(core.config);
            expect(config).not.to.equal(core.config[0]);
            expect(config.plugins).not.to.equal(core.config[0].plugins);
            const compiler = (require('webpack') as typeof import('webpack'))(config)!;
            await new Promise<void>((resolve, reject) => compiler.close(error => error ? reject(error) : resolve()));
        });

        it('replaces only declared siblings, including nested objects and array values', function () {
            const merged = redboxLoader.mergeRedboxConfig('vocab', {
                queries: { core: true },
                nested: { queries: { core: true }, keep: true },
                values: ['core', 'tail'],
                ordinary: ['core', 'tail']
            }, {
                _dontMerge: ['queries', 'values'],
                queries: {},
                values: ['hook'],
                ordinary: ['hook'],
                nested: { _dontMerge: ['queries'], queries: { hook: true } }
            });
            expect(merged).to.deep.equal({
                queries: {}, values: ['hook'], ordinary: ['hook', 'tail'],
                nested: { queries: { hook: true }, keep: true }
            });
        });

        it('scopes directives to one layer and does not mutate or alias config inputs', function () {
            const core = { templates: { core: { enabled: true } }, keep: true };
            const hook = { _dontMerge: ['templates'], templates: { hook: { enabled: true } } };
            const before = JSON.stringify([core, hook]);
            const result = redboxLoader.mergeRedboxConfig('emailnotification', core, hook, {
                templates: { later: { enabled: true } }
            });
            expect(result).to.deep.equal({
                templates: { hook: { enabled: true }, later: { enabled: true } }, keep: true
            });
            (result.templates as typeof hook.templates).hook.enabled = false;
            expect(JSON.stringify([core, hook])).to.equal(before);
            expect(redboxLoader.mergeRedboxConfig('emailnotification', core, hook)).to.deep.equal({
                templates: { hook: { enabled: true } }, keep: true
            });
        });

        it('applies directives at each location when a hook reuses a nested config object', function () {
            const shared = { _dontMerge: ['options'], options: {} };
            const result = redboxLoader.mergeRedboxConfig('example', {
                first: { options: { old: true } }, second: { options: { old: true } }
            }, { first: shared, second: shared });
            expect(result).to.deep.equal({ first: { options: {} }, second: { options: {} } });
            expect(shared._dontMerge).to.deep.equal(['options']);
        });

        it('clears arrays with an empty replacement', function () {
            expect(redboxLoader.mergeRedboxConfig('example', { values: ['core'] }, {
                _dontMerge: ['values'], values: []
            })).to.deep.equal({ values: [] });
        });

        it('handles scalar replacements, absent siblings, literal names and malformed directives', function () {
            expect(redboxLoader.mergeRedboxConfig('example', {
                absent: true, nullable: { core: true }, scalar: { core: true },
                'a.b': { core: true }, a: { b: true }, nested: { keep: true }
            }, {
                _dontMerge: ['absent', 'nullable', 'scalar', 'a.b', 123],
                nullable: null, scalar: false, 'a.b': {},
                nested: { _dontMerge: 'keep', extra: true }
            })).to.deep.equal({
                absent: true, nullable: null, scalar: false, 'a.b': {},
                a: { b: true }, nested: { keep: true, extra: true }
            });
        });

        it('preserves Agenda job normalization and supports replacing jobs and nested job options', function () {
            const core = { jobs: [{ name: 'core', options: { old: true } }, { name: 'shared', options: { old: true } }] };
            expect(redboxLoader.mergeRedboxConfig('agendaQueue', core, {
                jobs: { shared: { _dontMerge: ['options'], options: { hook: true } } }
            })).to.deep.equal({ jobs: { core: { options: { old: true } }, shared: { options: { hook: true } } } });
            expect(redboxLoader.mergeRedboxConfig('agendaQueue', core, {
                _dontMerge: ['jobs'], jobs: [{ name: 'hook', fnName: 'hook.run' }]
            })).to.deep.equal({ jobs: { hook: { fnName: 'hook.run' } } });
        });

        it('applies directives within named job maps and array entries without touching prototypes', function () {
            expect(redboxLoader.mergeRedboxConfig('agendaQueue', { jobs: { shared: { old: true } } }, {
                jobs: { _dontMerge: ['shared'], shared: { hook: true } }
            })).to.deep.equal({ jobs: { shared: { hook: true } } });
            expect(redboxLoader.mergeRedboxConfig('example', {
                entries: [{ options: { old: true }, keep: true }]
            }, { entries: [{ _dontMerge: ['options'], options: {} }] })).to.deep.equal({
                entries: [{ options: {}, keep: true }]
            });
            const malicious = JSON.parse('{"__proto__":{"_dontMerge":["toString"],"toString":null}}');
            redboxLoader.mergeRedboxConfig('example', {}, malicious);
            expect(Object.prototype.toString).to.be.a('function');
        });

        it('combines branding replacement directives with its existing array replacement rule without aliasing', function () {
            const hook = { _dontMerge: ['settings'], settings: {}, menu: [{ id: 'hook' }] };
            const result = redboxLoader.mergeRedboxConfig('brandingConfigurationDefaults', {
                settings: { core: true }, menu: [{ id: 'core', extra: true }, { id: 'tail' }]
            }, hook);
            expect(result).to.deep.equal({ settings: {}, menu: [{ id: 'hook' }] });
            (result.menu as typeof hook.menu)[0].id = 'changed';
            expect(hook.menu[0].id).to.equal('hook');
        });

        it('replaces brandingConfigurationDefaults arrays from hook config', function () {
            const merged = redboxLoader.mergeRedboxConfig(
                'brandingConfigurationDefaults',
                {
                    menu: {
                        items: [
                            { id: 'home-auth', labelKey: 'menu-home', href: '/researcher/home' },
                            {
                                id: 'admin',
                                labelKey: 'menu-admin',
                                href: '/admin',
                                requiredRoles: ['Admin'],
                            },
                        ],
                    },
                    homePanels: { panels: [] },
                },
                {
                    menu: {
                        items: [
                            { id: 'home-auth', labelKey: 'menu-home', href: '/researcher/home' },
                            {
                                id: 'plan',
                                labelKey: 'menu-plan-nav',
                                href: '#',
                                children: [
                                    { id: 'plan-create', labelKey: 'create-rdmp', href: '/record/rdmp/edit' },
                                ],
                            },
                        ],
                    },
                    homePanels: {
                        panels: [
                            {
                                id: 'plan',
                                titleKey: 'menu-plan',
                                iconClass: 'icon-checklist icon-3x',
                                columnClass: 'col-md-3 homepanel',
                                items: [],
                            },
                        ],
                    },
                }
            );

            const brandingDefaults = merged as {
                menu: { items: Array<{ id: string; requiredRoles?: string[] }> };
                homePanels: { panels: Array<{ id: string }> };
            };

            expect(brandingDefaults.menu.items.map(item => item.id)).to.deep.equal(['home-auth', 'plan']);
            expect(brandingDefaults.menu.items[1]).to.not.have.property('requiredRoles');
            expect(brandingDefaults.homePanels.panels.map(panel => panel.id)).to.deep.equal(['plan']);
        });
    });

    describe('shouldRegenerateShims', function () {
        it('should return true if NODE_ENV is not production', async function () {
            process.env.NODE_ENV = 'development';
            const result = await redboxLoader.shouldRegenerateShims(sandboxDir, false);
            expect(result.shouldRegenerate).to.be.true;
            expect(result.reason).to.include('NODE_ENV');
        });

        it('should return true if .regenerate-shims exists', async function () {
            process.env.NODE_ENV = 'production';
            await fsPromises.writeFile(path.join(sandboxDir, '.regenerate-shims'), '');

            const result = await redboxLoader.shouldRegenerateShims(sandboxDir, false);
            expect(result.shouldRegenerate).to.be.true;
            expect(result.reason).to.include('marker file exists');
            expect(result.deleteMarker).to.be.true;
        });

        it('should return true if forceRegenerate is true', async function () {
            process.env.NODE_ENV = 'production';
            const result = await redboxLoader.shouldRegenerateShims(sandboxDir, true);
            expect(result.shouldRegenerate).to.be.true;
            expect(result.reason).to.include('REGENERATE_SHIMS');
        });

        it('should return true if any directory is empty', async function () {
            process.env.NODE_ENV = 'production';
            // api/models is empty by default in setup
            const result = await redboxLoader.shouldRegenerateShims(sandboxDir, false);
            expect(result.shouldRegenerate).to.be.true;
            expect(result.reason).to.include('is empty');
        });

        it('should return false via existing files and production env', async function () {
            process.env.NODE_ENV = 'production';
            // Populate dirs
            await fsPromises.writeFile(path.join(sandboxDir, 'api/models/test.js'), 'x');
            await fsPromises.writeFile(path.join(sandboxDir, 'api/policies/test.js'), 'x');
            await fsPromises.writeFile(path.join(sandboxDir, 'api/middleware/test.js'), 'x');
            await fsPromises.writeFile(path.join(sandboxDir, 'api/responses/test.js'), 'x');
            await fsPromises.writeFile(path.join(sandboxDir, 'api/services/test.js'), 'x');
            await fsPromises.writeFile(path.join(sandboxDir, 'api/controllers/test.js'), 'x');
            await fsPromises.writeFile(path.join(sandboxDir, 'api/form-config/index.js'), 'x');

            const result = await redboxLoader.shouldRegenerateShims(sandboxDir, false);
            expect(result.shouldRegenerate).to.be.false;
        });
    });

    describe('generateAllShims', function () {
        it('should skip generation if not needed', async function () {
            process.env.NODE_ENV = 'production';
            // Populate dirs
            await fsPromises.writeFile(path.join(sandboxDir, 'api/models/test.js'), 'x');
            await fsPromises.writeFile(path.join(sandboxDir, 'api/policies/test.js'), 'x');
            await fsPromises.writeFile(path.join(sandboxDir, 'api/middleware/test.js'), 'x');
            await fsPromises.writeFile(path.join(sandboxDir, 'api/responses/test.js'), 'x');
            await fsPromises.writeFile(path.join(sandboxDir, 'api/services/test.js'), 'x');
            await fsPromises.writeFile(path.join(sandboxDir, 'api/controllers/test.js'), 'x');
            await fsPromises.writeFile(path.join(sandboxDir, 'api/form-config/index.js'), 'x');

            const result = await redboxLoader.generateAllShims(sandboxDir);
            expect(result.skipped).to.be.true;
            expect(result.recordContractContributorState.registrations).not.to.have.length(0);
        });

        it('should generate shims when forced', async function () {
            process.env.NODE_ENV = 'production';
            // Even if populated, force it
            await fsPromises.writeFile(path.join(sandboxDir, 'api/models/test.js'), 'x');

            const result = await redboxLoader.generateAllShims(sandboxDir, { forceRegenerate: true });
            expect(result.skipped).to.be.false;
            if (result.skipped) {
                throw new Error('Expected shim generation to run');
            }
            expect(result.stats).to.exist;
            expect(result.recordContractContributorState.registrationIssues).to.deep.equal([]);
        });

        it('should delete marker file after regeneration', async function () {
            process.env.NODE_ENV = 'production';
            await fsPromises.writeFile(path.join(sandboxDir, '.regenerate-shims'), '');
            // Populate dirs to avoid "is empty" reason taking precedence?
            await fsPromises.writeFile(path.join(sandboxDir, 'api/models/test.js'), 'x');
            await fsPromises.writeFile(path.join(sandboxDir, 'api/policies/test.js'), 'x');
            await fsPromises.writeFile(path.join(sandboxDir, 'api/middleware/test.js'), 'x');
            await fsPromises.writeFile(path.join(sandboxDir, 'api/responses/test.js'), 'x');
            await fsPromises.writeFile(path.join(sandboxDir, 'api/services/test.js'), 'x');
            await fsPromises.writeFile(path.join(sandboxDir, 'api/controllers/test.js'), 'x');
            await fsPromises.writeFile(path.join(sandboxDir, 'api/form-config/index.js'), 'x');

            const result = await redboxLoader.generateAllShims(sandboxDir);
            expect(result.skipped).to.be.false;

            try {
                await fsPromises.access(path.join(sandboxDir, '.regenerate-shims'));
                expect.fail('Marker file should be deleted');
            } catch (e: any) {
                expect(e.code).to.equal('ENOENT');
            }
        });

        it('should include bootstrapStats in result', async function () {
            const result = await redboxLoader.generateAllShims(sandboxDir, { forceRegenerate: true });
            expect(result.skipped).to.be.false;
            if (result.skipped) {
                throw new Error('Expected shim generation to run');
            }
            expect(result.stats.bootstrapStats).to.exist;
            expect(result.stats.bootstrapStats.total).to.equal(1);
            expect(result.stats.bootstrapStats.hookCount).to.be.a('number');
        });

        it('should include migrationStats in result', async function () {
            const result = await redboxLoader.generateAllShims(sandboxDir, { forceRegenerate: true });
            expect(result.skipped).to.be.false;
            if (result.skipped) {
                throw new Error('Expected shim generation to run');
            }
            expect(result.stats.migrationStats).to.exist;
            expect(result.stats.migrationStats.total).to.equal(1);
        });
    });

    describe('generateFormConfigShims', function () {
        let formConfigDir: string;

        beforeEach(async function () {
            formConfigDir = path.join(sandboxDir, 'api', 'form-config');
            await fsPromises.mkdir(formConfigDir, { recursive: true });
        });

        it('should include core forms when LOAD_DEFAULT_FORMS=true', async function () {
            process.env.LOAD_DEFAULT_FORMS = 'true';
            await redboxLoader.generateFormConfigShims(formConfigDir, {});

            const content = await fsPromises.readFile(path.join(formConfigDir, 'index.js'), 'utf8');
            expect(content).to.include("generated-view-only");
        });

        it('should use hook-only registry when LOAD_DEFAULT_FORMS=false', async function () {
            process.env.LOAD_DEFAULT_FORMS = 'false';
            const hookFormConfigs = {
                'hook-form': { module: 'hook-module' }
            };
            await redboxLoader.generateFormConfigShims(formConfigDir, hookFormConfigs);

            const content = await fsPromises.readFile(path.join(formConfigDir, 'index.js'), 'utf8');
            expect(content).to.include("'hook-form'");
            expect(content).to.not.include("default-1.0-draft");
            expect(content).to.not.include('{{{');
            expect(() => new vm.Script(content)).to.not.throw();
        });

        it('should treat missing LOAD_DEFAULT_FORMS as hook-only', async function () {
            delete process.env.LOAD_DEFAULT_FORMS;
            const hookFormConfigs = {
                'hook-form': { module: 'hook-module' }
            };
            await redboxLoader.generateFormConfigShims(formConfigDir, hookFormConfigs);

            const content = await fsPromises.readFile(path.join(formConfigDir, 'index.js'), 'utf8');
            expect(content).to.include("'hook-form'");
            expect(content).to.not.include("default-1.0-draft");
        });

        it('should treat invalid LOAD_DEFAULT_FORMS as hook-only', async function () {
            process.env.LOAD_DEFAULT_FORMS = 'maybe';
            const hookFormConfigs = {
                'hook-form': { module: 'hook-module' }
            };
            await redboxLoader.generateFormConfigShims(formConfigDir, hookFormConfigs);

            const content = await fsPromises.readFile(path.join(formConfigDir, 'index.js'), 'utf8');
            expect(content).to.include("'hook-form'");
            expect(content).to.not.include("default-1.0-draft");
        });
    });

    describe('generateModelShims', function () {
        let modelsDir: string;

        beforeEach(async function () {
            modelsDir = path.join(sandboxDir, 'api', 'models');
            await fsPromises.mkdir(modelsDir, { recursive: true });
        });

        it('should generate hook model shims using runtime require access', async function () {
            const hookModels = {
                HookModel: {
                    module: 'test-hook',
                    model: {
                        attributes: {
                            title: { type: 'string' }
                        }
                    }
                }
            };

            const result = await redboxLoader.generateModelShims(modelsDir, hookModels);
            expect(result.fromHooks).to.equal(1);

            const content = await fsPromises.readFile(path.join(modelsDir, 'HookModel.js'), 'utf8');
            expect(content).to.include("Provided by: test-hook");
            expect(content).to.include("require('test-hook').registerRedboxModels()['HookModel']");
            expect(content).to.include("globalId: 'HookModel'");
            expect(content).to.not.include('JSON.stringify');
        });
    });

    describe('generateConfigShims', function () {
        let configDir: string;

        beforeEach(async function () {
            configDir = path.join(sandboxDir, 'config');
            await fsPromises.mkdir(configDir, { recursive: true });
        });

        it('executes discovered hook config shims with replacement directives in hook priority order', async function () {
            const low = 'redbox-hook-low';
            const high = 'redbox-hook-high';
            await fsPromises.writeFile(path.join(sandboxDir, 'package.json'), JSON.stringify({
                dependencies: { [low]: '1.0.0', [high]: '1.0.0' }, hookLoadPriority: [high, low]
            }));
            await createHookModule(sandboxDir, low, { name: low, main: 'index.js', sails: { hasConfig: true } },
                `module.exports.registerRedboxConfig = () => ({
                    emailnotification: { templates: { low: true } }, vocab: { queries: { low: true } }
                });`);
            await createHookModule(sandboxDir, high, { name: high, main: 'index.js', sails: { hasConfig: true } },
                `const config = {
                    emailnotification: { _dontMerge: ['templates'], templates: { high: true } },
                    vocab: { _dontMerge: ['queries'], queries: {} }
                }; module.exports.registerRedboxConfig = () => config;`);
            const { hookConfigs } = await redboxLoader.findAndRegisterHookConfigs(sandboxDir);
            expect(hookConfigs.map(hook => hook.name)).to.deep.equal([low, high]);
            await redboxLoader.generateConfigShims(configDir, hookConfigs);
            for (const [name, field, expected] of [
                ['emailnotification', 'templates', { high: true }], ['vocab', 'queries', {}]
            ] as const) {
                const content = await fsPromises.readFile(path.join(configDir, `${name}.js`), 'utf8');
                const core = { [name]: { [field]: { core: true }, keep: true } };
                const shim = { exports: {} as Record<string, unknown> };
                const runtimeRequire = (id: string) => id === '@researchdatabox/redbox-core'
                    ? { Config: core, mergeRedboxConfig: redboxLoader.mergeRedboxConfig }
                    : require(require.resolve(id, { paths: [sandboxDir] }));
                new vm.Script(content).runInNewContext({ module: shim, require: runtimeRequire });
                expect(shim.exports[name]).to.deep.equal({ [field]: expected, keep: true });
                expect(core[name][field]).to.deep.equal({ core: true });
                const registered = runtimeRequire(high).registerRedboxConfig();
                expect(registered[name]._dontMerge).to.deep.equal([field]);
            }
        });

        it('exports the same auth rules in the pre-lift snapshot as the generated shim merges', async function () {
            const first = 'redbox-hook-a-rules';
            const second = 'redbox-hook-b-settings';
            await fsPromises.writeFile(path.join(sandboxDir, 'package.json'), JSON.stringify({
                dependencies: { [first]: '1.0.0', [second]: '1.0.0' }, hookLoadPriority: [second, first]
            }));
            // An explicit replacement keeps its duplicates; a later hook without rules must not collapse them.
            await createHookModule(sandboxDir, first, { name: first, main: 'index.js', sails: { hasConfig: true } },
                `module.exports.registerRedboxConfig = () => ({ auth: { _dontMerge: ['rules'], rules: [
                    { path: '/a', role: 'Admin', can_read: true }, { path: '/a', role: 'Admin', can_read: true }
                ] } });`);
            await createHookModule(sandboxDir, second, { name: second, main: 'index.js', sails: { hasConfig: true } },
                `module.exports.registerRedboxConfig = () => ({ auth: { defaultPortal: 'other' } });`);
            const { hookConfigs } = await redboxLoader.findAndRegisterHookConfigs(sandboxDir);
            expect(hookConfigs.map(hook => hook.name)).to.deep.equal([first, second]);
            const { Config } = require('../../src');
            const layers = hookConfigs.map(hook =>
                require(require.resolve(hook.module, { paths: [sandboxDir] })).registerRedboxConfig().auth);
            const runtime = redboxLoader.mergeRedboxConfig('auth', Config.auth, ...layers);
            expect(runtime.rules).to.have.length(2);

            process.env.EXPORT_BOOTSTRAP_CONFIG_JSON = 'true';
            const resolved = hookConfigs.map(hook => ({
                ...hook, module: require.resolve(hook.module, { paths: [sandboxDir] })
            }));
            await redboxLoader.generatePreLiftSnapshot(sandboxDir, resolved);
            const snapshot = JSON.parse(await fsPromises.readFile(
                path.join(sandboxDir, 'support', 'debug-config', 'pre-lift-config.json'), 'utf8'));
            expect(snapshot.auth.rules).to.deep.equal(runtime.rules);
            expect(snapshot.auth.defaultPortal).to.equal('other');
        });

        it('should sanitize package names with dots when generating config shims', async function () {
            const hookConfigs = [
                { name: '@org/test.hook', module: '@org/test.hook' }
            ];

            await redboxLoader.generateConfigShims(configDir, hookConfigs);

            const generatedFiles = await fsPromises.readdir(configDir);
            const shimContents = await Promise.all(
                generatedFiles
                    .filter(name => name.endsWith('.js') && name !== 'datastores.js')
                    .map(name => fsPromises.readFile(path.join(configDir, name), 'utf8'))
            );

            expect(shimContents.some(content =>
                content.includes("const _org_test_hook_config = require('@org/test.hook').registerRedboxConfig();")
            )).to.be.true;
            expect(shimContents.some(content => content.includes('test.hook_config'))).to.be.false;
        });

        it('should merge agenda queue jobs as a map keyed by name', function () {
            const merged = redboxLoader.mergeRedboxConfig('agendaQueue', {
                jobs: {
                    'IntegrationAuditService-StoreIntegrationAudit': {
                        fnName: 'integrationauditservice.storeIntegrationAudit',
                        options: { lockLifetime: 30000 }
                    },
                    'MoveCompletedJobsToHistory': {
                        fnName: 'agendaqueueservice.moveCompletedJobsToHistory',
                        schedule: {
                            method: 'every',
                            intervalOrSchedule: '5 minutes'
                        }
                    }
                }
            }, {
                jobs: {
                    'MoveCompletedJobsToHistory': {
                        fnName: 'agendaqueueservice.moveCompletedJobsToHistory',
                        schedule: {
                            method: 'every',
                            intervalOrSchedule: '5 minutes'
                        }
                    },
                    'Figshare-TransitionRecordWorkflowFromFigshareArticleProperties': {
                        fnName: 'figshareservice.transitionRecordWorkflowFromFigshareArticlePropertiesJob',
                        schedule: {
                            method: 'every',
                            intervalOrSchedule: '50 minutes'
                        }
                    },
                    'IntegrationAuditService-StoreIntegrationAudit': {
                        fnName: 'integrationauditservice.storeIntegrationAudit',
                        options: { concurrency: 1 }
                    }
                }
            }) as { jobs: Record<string, Record<string, unknown>> };

            const auditJob = merged.jobs['IntegrationAuditService-StoreIntegrationAudit'];
            const moveHistoryJob = merged.jobs['MoveCompletedJobsToHistory'];
            expect(Object.keys(merged.jobs)).to.include.members([
                'IntegrationAuditService-StoreIntegrationAudit',
                'MoveCompletedJobsToHistory',
                'Figshare-TransitionRecordWorkflowFromFigshareArticleProperties'
            ]);
            expect(auditJob).to.not.have.property('schedule');
            expect(auditJob?.fnName).to.equal('integrationauditservice.storeIntegrationAudit');
            expect(auditJob?.options).to.deep.equal({
                lockLifetime: 30000,
                concurrency: 1
            });
            expect(moveHistoryJob?.schedule).to.deep.equal({
                method: 'every',
                intervalOrSchedule: '5 minutes'
            });
        });
    });

    describe('generateBootstrapShim', function () {
        let configDir: string;

        beforeEach(async function () {
            configDir = path.join(sandboxDir, 'config');
            await fsPromises.mkdir(configDir, { recursive: true });
        });

        it('should generate bootstrap.js with no hook bootstraps', async function () {
            const result = await redboxLoader.generateBootstrapShim(configDir, []);
            expect(result.generated).to.equal(1);
            expect(result.total).to.equal(1);
            expect(result.hookCount).to.equal(0);

            const content = await fsPromises.readFile(path.join(configDir, 'bootstrap.js'), 'utf8');
            expect(content).to.include('Auto-generated by @researchdatabox/redbox-core loader');
            expect(content).to.include('coreBootstrap');
            expect(content).to.include('preLiftSetup');
            expect(content).to.include('createGeneratedBootstrap');
            expect(content).to.include("require('./migrations').migrations");
            expect(content).to.include('module.exports.bootstrap');
            expect(content).to.not.include('{{{');
            expect(() => new vm.Script(content)).to.not.throw();
        });

        it('should generate bootstrap.js with hook bootstraps', async function () {
            const hookBootstraps = [
                { name: 'test-hook', module: 'test-hook' },
                { name: '@org/another-hook', module: '@org/another-hook' },
                { name: '@org/dotted.hook', module: '@org/dotted.hook' }
            ];

            const result = await redboxLoader.generateBootstrapShim(configDir, hookBootstraps);
            expect(result.hookCount).to.equal(3);

            const content = await fsPromises.readFile(path.join(configDir, 'bootstrap.js'), 'utf8');
            expect(content).to.include('test_hook_bootstrap');
            expect(content).to.include('_org_another_hook_bootstrap');
            expect(content).to.include('_org_dotted_hook_bootstrap');
            expect(content).to.include("require('test-hook')");
            expect(content).to.include("require('@org/another-hook')");
            expect(content).to.include("require('@org/dotted.hook')");
            expect(content).to.include("{ name: \"test-hook\", bootstrap: test_hook_bootstrap }");
            expect(content).to.not.include('{{{');
            expect(() => new vm.Script(content)).to.not.throw();
        });

        it('should not rewrite if content unchanged', async function () {
            // Generate once
            await redboxLoader.generateBootstrapShim(configDir, []);

            // Mark file with old mtime
            const file = path.join(configDir, 'bootstrap.js');
            const oldTime = new Date('2020-01-01');
            await fsPromises.utimes(file, oldTime, oldTime);

            // Generate again with same input
            const result = await redboxLoader.generateBootstrapShim(configDir, []);
            expect(result.generated).to.equal(0);

            const stat = await fsPromises.stat(file);
            expect(stat.mtime.getTime()).to.equal(oldTime.getTime());
        });

        function loadBootstrapShim(content: string, shimModules: Record<string, () => unknown>): () => unknown {
            let capturedMigrations: unknown;
            const fakeCore = {
                coreBootstrap: async () => undefined,
                preLiftSetup: () => undefined,
                createGeneratedBootstrap: (
                    _preLift: unknown,
                    _core: unknown,
                    _hooks: unknown,
                    migrations: unknown
                ) => {
                    capturedMigrations = migrations;
                    return () => undefined;
                },
            };
            const fakeRequire = (id: string) => {
                if (id === '@researchdatabox/redbox-core') {
                    return fakeCore;
                }
                if (Object.hasOwn(shimModules, id)) {
                    return shimModules[id]();
                }
                throw new Error(`Unexpected require: ${id}`);
            };
            const moduleStub = { exports: {} as Record<string, unknown> };
            vm.runInNewContext(content, {
                require: fakeRequire,
                module: moduleStub,
                exports: moduleStub.exports,
                console: { warn: () => undefined },
            });
            const bootstrap = moduleStub.exports.bootstrap as (cb: (error?: Error) => void) => void;
            expect(bootstrap).to.be.a('function');
            return () => {
                bootstrap(error => {
                    if (error) throw error;
                });
                return capturedMigrations;
            };
        }

        it('registers migrations before hook bootstraps after Sails invokes bootstrap', async function () {
            const hook = { name: 'test-hook', module: 'test-hook' };
            await redboxLoader.generateBootstrapShim(configDir, [hook]);
            await redboxLoader.generateMigrationConfigShim(configDir, sandboxDir, [hook]);
            const content = await fsPromises.readFile(path.join(configDir, 'bootstrap.js'), 'utf8');
            const migrationContent = await fsPromises.readFile(path.join(configDir, 'migrations.js'), 'utf8');
            const registrations: string[] = [];
            const hookModule = {
                registerRedboxMigrations() {
                    registrations.push('migrations');
                    return [];
                },
                registerRedboxBootstrap() {
                    registrations.push('bootstrap');
                    return async () => undefined;
                },
            };
            const bootstrap = loadBootstrapShim(content, {
                [hook.module]: () => hookModule,
                './migrations': () => {
                    const migrationShim = { exports: {} };
                    vm.runInNewContext(migrationContent, {
                        require: (id: string) => {
                            expect(id).to.equal(hook.module);
                            return hookModule;
                        },
                        module: migrationShim,
                    });
                    return migrationShim.exports;
                },
            });

            expect(registrations).to.deep.equal([]);
            bootstrap();
            expect(registrations).to.deep.equal(['migrations', 'bootstrap']);
        });

        it('should tolerate a missing config/migrations.js and default to no migrations', async function () {
            await redboxLoader.generateBootstrapShim(configDir, []);
            const content = await fsPromises.readFile(path.join(configDir, 'bootstrap.js'), 'utf8');

            const missingShim = () => {
                const error = new Error("Cannot find module './migrations'") as NodeJS.ErrnoException;
                error.code = 'MODULE_NOT_FOUND';
                throw error;
            };

            expect(loadBootstrapShim(content, { './migrations': missingShim })()).to.deep.equal([]);
        });

        it('should rethrow MODULE_NOT_FOUND raised inside config/migrations.js', async function () {
            await redboxLoader.generateBootstrapShim(configDir, []);
            const content = await fsPromises.readFile(path.join(configDir, 'bootstrap.js'), 'utf8');

            const missingHookInsideShim = () => {
                const error = new Error("Cannot find module 'some-uninstalled-hook'") as NodeJS.ErrnoException;
                error.code = 'MODULE_NOT_FOUND';
                throw error;
            };

            expect(loadBootstrapShim(content, { './migrations': missingHookInsideShim })).to.throw("Cannot find module 'some-uninstalled-hook'");
        });
    });

    describe('findAndRegisterHooks', function () {
        it('reports missing advertised registrations at error level', async function () {
            const name = 'redbox-hook-empty';
            const flags = ['hasServices', 'hasControllers', 'hasConfig', 'hasModels', 'hasPolicies',
                'hasBootstrap', 'hasMigrations', 'hasFormConfigs', 'hasApiRoutes'];
            const sails = Object.fromEntries(flags.map(flag => [flag, true]));
            await createHookModule(sandboxDir, name, { name, sails }, 'module.exports = {};');
            await fsPromises.writeFile(path.join(sandboxDir, 'package.json'), JSON.stringify({ dependencies: { [name]: '1.0.0' } }));
            const error = sinon.stub(console, 'error');
            try {
                await redboxLoader.findAndRegisterHooks(sandboxDir);
                await redboxLoader.findAndRegisterHookConfigs(sandboxDir);
                for (const flag of flags) {
                    sinon.assert.calledWith(error, '[redbox-loader:error]', sinon.match(`Hook ${name} has '${flag}: true'`));
                }
            } finally {
                error.restore();
            }
        });

        it('logs missing compiled entry points during hook and config registration', async function () {
            const name = 'redbox-hook-unbuilt';
            const dir = path.join(sandboxDir, 'node_modules', name);
            await fsPromises.mkdir(dir, { recursive: true });
            await fsPromises.writeFile(path.join(dir, 'package.json'), JSON.stringify({
                name, main: 'dist/index.js', sails: { hasServices: true, hasConfig: true },
            }));
            await fsPromises.writeFile(path.join(sandboxDir, 'package.json'), JSON.stringify({ dependencies: { [name]: '1.0.0' } }));
            const error = sinon.stub(console, 'error');
            try {
                for (const register of [redboxLoader.findAndRegisterHooks, redboxLoader.findAndRegisterHookConfigs]) {
                    await register(sandboxDir);
                    sinon.assert.calledWith(error, '[redbox-loader:error]', sinon.match(/entry point.*redbox-hook-unbuilt/));
                    error.resetHistory();
                }
            } finally {
                error.restore();
            }
        });

        it('reports throwing registrations at error level', async function () {
            const name = 'redbox-hook-broken';
            await createHookModule(sandboxDir, name, { name, sails: { hasServices: true } },
                "exports.registerRedboxServices = () => { throw new Error('registration failed'); };");
            await fsPromises.writeFile(path.join(sandboxDir, 'package.json'), JSON.stringify({ dependencies: { [name]: '1.0.0' } }));
            const error = sinon.stub(console, 'error');
            try {
                await redboxLoader.findAndRegisterHooks(sandboxDir);
                sinon.assert.calledWith(error, '[redbox-loader:error]', sinon.match(/redbox-hook-broken.*registration failed/));
            } finally {
                error.restore();
            }
        });

        it('should return empty arrays for hooks when no dependencies have sails config', async function () {
            const result = await redboxLoader.findAndRegisterHooks(sandboxDir);
            expect(result.hookModels).to.deep.equal({});
            expect(result.hookPolicies).to.deep.equal({});
            expect(result.hookBootstraps).to.deep.equal([]);
            expect(result.hookApiRoutes).to.deep.equal([]);
            expect(result.hookMigrations).to.deep.equal([]);
        });

        // Note: Testing actual hook discovery requires real modules in node_modules
        // which require.resolve can find.
        // Here we just verify the function handles dependencies without crashing.
        it('should handle dependencies that do not have sails config gracefully', async function () {
            // Update sandbox package.json to include a fake dependency
            // that won't be found (simulates require.resolve failure)
            await fsPromises.writeFile(path.join(sandboxDir, 'package.json'), JSON.stringify({
                name: 'test-app',
                dependencies: {
                    'nonexistent-module': '1.0.0'
                }
            }));

            const result = await redboxLoader.findAndRegisterHooks(sandboxDir);
            // Should not crash, just return empty
            expect(result.hookBootstraps).to.be.an('array');
            expect(result.hookMigrations).to.be.an('array');
        });

        it('should discover hook migrations exported by a hook dependency', async function () {
            const packageName = 'redbox-hook-migrations';
            await createHookModule(
                sandboxDir,
                packageName,
                {
                    name: packageName,
                    version: '1.0.0',
                    sails: { hasMigrations: true },
                },
                `module.exports.registerRedboxMigrations = function() {
                    return [{
                        name: '2026.06.08T10.00.00-hook',
                        up: async function() {}
                    }];
                };`
            );

            await fsPromises.writeFile(
                path.join(sandboxDir, 'package.json'),
                JSON.stringify({
                    name: 'test-app',
                    dependencies: {
                        [packageName]: '1.0.0',
                    },
                    devDependencies: {},
                })
            );

            const result = await redboxLoader.findAndRegisterHooks(sandboxDir);

            expect(result.hookMigrations).to.deep.equal([{ name: packageName, module: packageName }]);
        });

        it('should discover hook API routes exported by a hook dependency', async function () {
            const packageName = 'redbox-hook-api-routes';
            await createHookModule(
                sandboxDir,
                packageName,
                {
                    name: packageName,
                    version: '1.0.0',
                    sails: { hasApiRoutes: true },
                },
                `module.exports.registerHookApiRoutes = function() {
                    return [{
                        method: 'get',
                        path: '/:branding/:portal/api/hooks/example',
                        controller: 'hook/ExampleController',
                        action: 'show'
                    }];
                };`
            );

            await fsPromises.writeFile(
                path.join(sandboxDir, 'package.json'),
                JSON.stringify({
                    name: 'test-app',
                    dependencies: {
                        [packageName]: '1.0.0',
                    },
                    devDependencies: {},
                })
            );

            const result = await redboxLoader.findAndRegisterHooks(sandboxDir);

            expect(result.hookApiRoutes).to.deep.equal([{ name: packageName, module: packageName }]);
        });

        it('should resolve hook registry collisions using root hookLoadPriority', async function () {
            await createHookModule(
                sandboxDir,
                'redbox-hook-alpha',
                {
                    name: 'redbox-hook-alpha',
                    version: '1.0.0',
                    sails: {
                        hasModels: true,
                        hasServices: true,
                        hasControllers: true,
                        hasFormConfigs: true,
                    },
                },
                `module.exports.registerRedboxModels = function() { return { SharedModel: {} }; };
                 module.exports.registerRedboxServices = function() { return { SharedService: {} }; };
                 module.exports.registerRedboxControllers = function() { return { SharedController: {} }; };
                 module.exports.registerRedboxFormConfigs = function() { return { sharedForm: {} }; };`
            );
            await createHookModule(
                sandboxDir,
                'redbox-hook-zeta',
                {
                    name: 'redbox-hook-zeta',
                    version: '1.0.0',
                    sails: {
                        hasModels: true,
                        hasServices: true,
                        hasControllers: true,
                        hasFormConfigs: true,
                    },
                },
                `module.exports.registerRedboxModels = function() { return { SharedModel: {} }; };
                 module.exports.registerRedboxServices = function() { return { SharedService: {} }; };
                 module.exports.registerRedboxControllers = function() { return { SharedController: {} }; };
                 module.exports.registerRedboxFormConfigs = function() { return { sharedForm: {} }; };`
            );

            await fsPromises.writeFile(
                path.join(sandboxDir, 'package.json'),
                JSON.stringify({
                    name: 'test-app',
                    hookLoadPriority: ['redbox-hook-alpha'],
                    dependencies: {
                        'redbox-hook-alpha': '1.0.0',
                        'redbox-hook-zeta': '1.0.0',
                    },
                    devDependencies: {},
                })
            );

            const result = await redboxLoader.findAndRegisterHooks(sandboxDir);

            expect(result.hookModels.SharedModel.module).to.equal('redbox-hook-alpha');
            expect(result.hookServices.SharedService.module).to.equal('redbox-hook-alpha');
            expect(result.hookControllers.SharedController.module).to.equal('redbox-hook-alpha');
            expect(result.hookFormConfigs.sharedForm.module).to.equal('redbox-hook-alpha');
        });

        it('should preserve alphabetically-later-wins registry behavior without hookLoadPriority', async function () {
            await createHookModule(
                sandboxDir,
                'redbox-hook-alpha',
                {
                    name: 'redbox-hook-alpha',
                    version: '1.0.0',
                    sails: { hasServices: true },
                },
                `module.exports.registerRedboxServices = function() { return { SharedService: {} }; };`
            );
            await createHookModule(
                sandboxDir,
                'redbox-hook-zeta',
                {
                    name: 'redbox-hook-zeta',
                    version: '1.0.0',
                    sails: { hasServices: true },
                },
                `module.exports.registerRedboxServices = function() { return { SharedService: {} }; };`
            );

            await fsPromises.writeFile(
                path.join(sandboxDir, 'package.json'),
                JSON.stringify({
                    name: 'test-app',
                    dependencies: {
                        'redbox-hook-alpha': '1.0.0',
                        'redbox-hook-zeta': '1.0.0',
                    },
                    devDependencies: {},
                })
            );

            const result = await redboxLoader.findAndRegisterHooks(sandboxDir);

            expect(result.hookServices.SharedService.module).to.equal('redbox-hook-zeta');
        });

        it('should return hook config registrations in processing order', async function () {
            await createHookModule(
                sandboxDir,
                'redbox-hook-alpha',
                {
                    name: 'redbox-hook-alpha',
                    version: '1.0.0',
                    sails: { hasConfig: true },
                },
                `module.exports.registerRedboxConfig = function() { return { appmode: { value: 'alpha' } }; };`
            );
            await createHookModule(
                sandboxDir,
                'redbox-hook-zeta',
                {
                    name: 'redbox-hook-zeta',
                    version: '1.0.0',
                    sails: { hasConfig: true },
                },
                `module.exports.registerRedboxConfig = function() { return { appmode: { value: 'zeta' } }; };`
            );

            await fsPromises.writeFile(
                path.join(sandboxDir, 'package.json'),
                JSON.stringify({
                    name: 'test-app',
                    hookLoadPriority: ['redbox-hook-alpha'],
                    dependencies: {
                        'redbox-hook-alpha': '1.0.0',
                        'redbox-hook-zeta': '1.0.0',
                    },
                    devDependencies: {},
                })
            );

            const result = await redboxLoader.findAndRegisterHookConfigs(sandboxDir);

            expect(result.hookConfigs.map(hook => hook.name)).to.deep.equal([
                'redbox-hook-zeta',
                'redbox-hook-alpha',
            ]);
        });

        it('should return bootstrap, api route, and migration registrations in processing order', async function () {
            const indexJs = `module.exports.registerRedboxBootstrap = function() { return async function() {}; };
                module.exports.registerHookApiRoutes = function() { return []; };
                module.exports.registerRedboxMigrations = function() { return []; };`;
            await createHookModule(
                sandboxDir,
                'redbox-hook-alpha',
                {
                    name: 'redbox-hook-alpha',
                    version: '1.0.0',
                    sails: { hasBootstrap: true, hasApiRoutes: true, hasMigrations: true },
                },
                indexJs
            );
            await createHookModule(
                sandboxDir,
                'redbox-hook-zeta',
                {
                    name: 'redbox-hook-zeta',
                    version: '1.0.0',
                    sails: { hasBootstrap: true, hasApiRoutes: true, hasMigrations: true },
                },
                indexJs
            );

            await fsPromises.writeFile(
                path.join(sandboxDir, 'package.json'),
                JSON.stringify({
                    name: 'test-app',
                    hookLoadPriority: ['redbox-hook-alpha'],
                    dependencies: {
                        'redbox-hook-alpha': '1.0.0',
                        'redbox-hook-zeta': '1.0.0',
                    },
                    devDependencies: {},
                })
            );

            const result = await redboxLoader.findAndRegisterHooks(sandboxDir);

            expect(result.hookBootstraps.map(hook => hook.name)).to.deep.equal([
                'redbox-hook-zeta',
                'redbox-hook-alpha',
            ]);
            expect(result.hookApiRoutes.map(hook => hook.name)).to.deep.equal([
                'redbox-hook-zeta',
                'redbox-hook-alpha',
            ]);
            expect(result.hookMigrations.map(hook => hook.name)).to.deep.equal([
                'redbox-hook-zeta',
                'redbox-hook-alpha',
            ]);
        });
    });

    describe('generateApiRouteHookConfig', function () {
        let configDir: string;

        beforeEach(async function () {
            configDir = path.join(sandboxDir, 'config');
            await fsPromises.mkdir(configDir, { recursive: true });
        });

        it('should generate apiRoutesHooks.js from discovered hook api routes', async function () {
            const packageName = 'redbox-hook-api-routes';
            const hookApiRoutes = [{ name: packageName, module: packageName }];

            const result = await redboxLoader.generateApiRouteHookConfig(configDir, hookApiRoutes);

            expect(result.generated).to.equal(1);
            expect(result.total).to.equal(1);

            const content = await fsPromises.readFile(path.join(configDir, 'apiRoutesHooks.js'), 'utf8');
            expect(content).to.include("registerHookApiRoutes");
            expect(content).to.include("module.exports.apiRoutesHooks = [");
            expect(content).to.include("require('redbox-hook-api-routes').registerHookApiRoutes");
            expect(() => new vm.Script(content)).to.not.throw();
        });
    });

    describe('discoverLocalMigrationFiles', function () {
        it('should list local migration JavaScript files in sorted order', async function () {
            const migrationsDir = path.join(sandboxDir, 'api', 'migrations');
            await fsPromises.mkdir(migrationsDir, { recursive: true });
            await fsPromises.writeFile(path.join(migrationsDir, '002-second.js'), 'module.exports = {};');
            await fsPromises.writeFile(path.join(migrationsDir, '001-first.js'), 'module.exports = {};');
            await fsPromises.writeFile(path.join(migrationsDir, 'notes.txt'), '');

            const files = await redboxLoader.discoverLocalMigrationFiles(sandboxDir);

            expect(files).to.deep.equal(['001-first.js', '002-second.js']);
        });

        it('should return an empty list when api/migrations does not exist', async function () {
            const files = await redboxLoader.discoverLocalMigrationFiles(sandboxDir);
            expect(files).to.deep.equal([]);
        });
    });

    describe('generateMigrationConfigShim', function () {
        let configDir: string;
        let originalNodeEnv: string | undefined;

        beforeEach(async function () {
            originalNodeEnv = process.env.NODE_ENV;
            configDir = path.join(sandboxDir, 'config');
            await fsPromises.mkdir(configDir, { recursive: true });
        });

        afterEach(function () {
            process.env.NODE_ENV = originalNodeEnv;
        });

        it('should generate a migrations.js shim aggregating hook and app-local migrations in name order', async function () {
            const packageName = 'redbox-hook-migrations';
            await createHookModule(
                sandboxDir,
                packageName,
                {
                    name: packageName,
                    version: '1.0.0',
                    sails: { hasMigrations: true },
                },
                `module.exports.registerRedboxMigrations = function() {
                    return [{
                        name: '2026.06.08T10.00.00-hook',
                        up: async function() {}
                    }];
                };`
            );

            const migrationsDir = path.join(sandboxDir, 'api', 'migrations');
            await fsPromises.mkdir(migrationsDir, { recursive: true });
            await fsPromises.writeFile(
                path.join(migrationsDir, '001-local.js'),
                `module.exports = {
                    name: '2026.06.08T09.00.00-local',
                    source: 'app',
                    up: async function() {}
                };`
            );

            const result = await redboxLoader.generateMigrationConfigShim(
                configDir,
                sandboxDir,
                [{ name: packageName, module: packageName }]
            );

            expect(result.generated).to.equal(1);
            const content = await fsPromises.readFile(path.join(configDir, 'migrations.js'), 'utf8');
            expect(content).to.include("require('redbox-hook-migrations').registerRedboxMigrations()");
            expect(content).to.include("require('../api/migrations/001-local.js')");
            expect(() => new vm.Script(content)).to.not.throw();

            const shimPath = path.join(configDir, 'migrations.js');
            delete require.cache[require.resolve(shimPath)];
            const loaded = require(shimPath) as { migrations: Array<{ name: string; source?: string }> };
            expect(loaded.migrations.map(migration => migration.name)).to.deep.equal([
                '2026.06.08T09.00.00-local',
                '2026.06.08T10.00.00-hook'
            ]);
            // source must be stamped onto each migration so MigrationRunner.logMigration
            // can persist it: auto-derived for the hook, explicit value preserved for the local one.
            expect(loaded.migrations.map(migration => migration.source)).to.deep.equal([
                'app',
                'hook:redbox-hook-migrations'
            ]);
        });

        it('should warn about duplicate migration names in development', async function () {
            process.env.NODE_ENV = 'development';
            const migrationsDir = path.join(sandboxDir, 'api', 'migrations');
            await fsPromises.mkdir(migrationsDir, { recursive: true });
            await fsPromises.writeFile(
                path.join(migrationsDir, '003-duplicate-a.js'),
                `module.exports = { name: 'duplicate', up: async function() {} };`
            );
            await fsPromises.writeFile(
                path.join(migrationsDir, '004-duplicate-b.js'),
                `module.exports = { name: 'duplicate', up: async function() {} };`
            );
            const warn = sinon.stub(console, 'warn');

            await redboxLoader.generateMigrationConfigShim(configDir, sandboxDir, []);

            const shimPath = path.join(configDir, 'migrations.js');
            delete require.cache[require.resolve(shimPath)];
            const loaded = require(shimPath) as { migrations: Array<{ name: string }> };
            expect(loaded.migrations.map(migration => migration.name)).to.deep.equal(['duplicate']);
            expect(warn.calledWithMatch('[redbox-loader:warn]', 'Duplicate Redbox migration name: duplicate')).to.be.true;
            warn.restore();
        });

        it('should throw on duplicate migration names in production', async function () {
            process.env.NODE_ENV = 'production';
            const migrationsDir = path.join(sandboxDir, 'api', 'migrations');
            await fsPromises.mkdir(migrationsDir, { recursive: true });
            await fsPromises.writeFile(
                path.join(migrationsDir, '005-duplicate-a.js'),
                `module.exports = { name: 'duplicate', up: async function() {} };`
            );
            await fsPromises.writeFile(
                path.join(migrationsDir, '006-duplicate-b.js'),
                `module.exports = { name: 'duplicate', up: async function() {} };`
            );

            await redboxLoader.generateMigrationConfigShim(configDir, sandboxDir, []);

            const shimPath = path.join(configDir, 'migrations.js');
            delete require.cache[require.resolve(shimPath)];
            expect(() => require(shimPath)).to.throw('Duplicate Redbox migration name: duplicate');
        });

        it('should name the offending source when a migration export is invalid', async function () {
            const migrationsDir = path.join(sandboxDir, 'api', 'migrations');
            await fsPromises.mkdir(migrationsDir, { recursive: true });
            await fsPromises.writeFile(
                path.join(migrationsDir, '007-bad.js'),
                `module.exports = { name: 'bad-migration' };`
            );

            await redboxLoader.generateMigrationConfigShim(configDir, sandboxDir, []);

            const shimPath = path.join(configDir, 'migrations.js');
            delete require.cache[require.resolve(shimPath)];
            expect(() => require(shimPath)).to.throw('Invalid Redbox migration export from api/migrations/007-bad.js');
        });

        it('should reject a hook whose registerRedboxMigrations is async', async function () {
            const packageName = 'redbox-hook-async-migrations';
            await createHookModule(
                sandboxDir,
                packageName,
                {
                    name: packageName,
                    version: '1.0.0',
                    sails: { hasMigrations: true },
                },
                `module.exports.registerRedboxMigrations = async function() {
                    return [];
                };`
            );

            await redboxLoader.generateMigrationConfigShim(configDir, sandboxDir, [
                { name: packageName, module: packageName }
            ]);

            const shimPath = path.join(configDir, 'migrations.js');
            delete require.cache[require.resolve(shimPath)];
            expect(() => require(shimPath)).to.throw(
                `Invalid Redbox migration export from hook:${packageName}. Expected an array of migrations (registerRedboxMigrations() must be synchronous).`
            );
        });

        it('should name both sources for duplicate migration names', async function () {
            process.env.NODE_ENV = 'production';
            const migrationsDir = path.join(sandboxDir, 'api', 'migrations');
            await fsPromises.mkdir(migrationsDir, { recursive: true });
            await fsPromises.writeFile(
                path.join(migrationsDir, '008-duplicate-a.js'),
                `module.exports = { name: 'duplicate', up: async function() {} };`
            );
            await fsPromises.writeFile(
                path.join(migrationsDir, '009-duplicate-b.js'),
                `module.exports = { name: 'duplicate', up: async function() {} };`
            );

            await redboxLoader.generateMigrationConfigShim(configDir, sandboxDir, []);

            const shimPath = path.join(configDir, 'migrations.js');
            delete require.cache[require.resolve(shimPath)];
            expect(() => require(shimPath)).to.throw(
                'Duplicate Redbox migration name: duplicate (from api/migrations/009-duplicate-b.js, first defined in api/migrations/008-duplicate-a.js)'
            );
        });
    });
});
