const { expect } = require('chai');
const fs = require('fs');
const path = require('path');
const commander = require('commander');
const { spawnSync } = require('node:child_process');
const loadTs = require('../support/load-ts.cjs');
const formConfigCommands = loadTs(module, '../../src/commands/form-config');
const packageRoot = fs.existsSync(path.resolve(__dirname, '..', '..', 'package.json'))
  ? path.resolve(__dirname, '..', '..')
  : path.resolve(__dirname, '..', '..', '..');
const testRoot = path.join(packageRoot, 'test');

describe('form-config commands', () => {
  let tempRoot: string;
  let inputLegacyFormPath: string;
  let inputLegacyDataClassifyDefFormPath: string;

  it('rejects cycles at the back reference and permits shared objects', () => {
    const shared = { optional: undefined };
    expect(() => formConfigCommands.assertJsonSafe([shared, shared], new Set())).not.to.throw();
    const items: unknown[] = [];
    items.push({ parent: items });
    expect(() => formConfigCommands.assertJsonSafe({ items }, new Set()))
      .to.throw('cannot be preserved in JSON at /items/0/parent (cycle)');
  });

  it('reports the escaped JSON pointer and type of unsupported values', () => {
    for (const [value, type] of [[/abc/, 'RegExp'], [new Date(), 'Date'], [() => true, 'function'], [undefined, 'undefined']]) {
      const form = { componentDefinitions: [{ config: { 'a/b~': [value] } }] };
      expect(() => formConfigCommands.assertJsonSafe(form, new Set()))
        .to.throw(`cannot be preserved in JSON at /componentDefinitions/0/config/a~1b~0/0 (${type})`);
    }
  });

  it('creates helpers exclusively and refuses different files and symlinks', () => {
    const helper = path.join(tempRoot, '_helpers.ts');
    const target = path.join(tempRoot, 'missing.ts');
    const write = (value: string) => formConfigCommands.writeMigrationHelper(helper, value);
    write('existing');
    write('existing');
    expect(() => write('different')).to.throw(/different/);
    expect(fs.readFileSync(helper, 'utf8')).to.equal('existing');
    fs.unlinkSync(helper);
    fs.symlinkSync(target, helper);
    expect(() => write('existing')).to.throw(/non-regular/);
    expect(fs.existsSync(target)).to.equal(false);
    fs.writeFileSync(target, 'existing');
    expect(() => write('existing')).to.throw(/non-regular/);
  });

  for (const alias of ['symlinked directory', 'hard link']) {
    it('rejects a report aliasing a migration destination via a ' + alias, function () {
      this.timeout(20000);
      const output = path.join(tempRoot, 'form.ts');
      const helper = path.join(tempRoot, '_helpers.ts');
      const link = path.join(tempRoot, 'alias');
      const report = alias === 'hard link' ? link : path.join(link, '_helpers.ts');
      fs.writeFileSync(output, 'original');
      if (alias === 'hard link') fs.linkSync(output, report);
      else fs.symlinkSync(tempRoot, link, 'dir');
      const result = spawnSync(process.execPath, ['-r', require.resolve('ts-node/register'),
        path.join(packageRoot, 'src/cli.ts'), 'migrate-form-config', '--helpers',
        '-i', inputLegacyFormPath, '-o', output, '--report-json', report], {
        encoding: 'utf8', env: { ...process.env, TS_NODE_TRANSPILE_ONLY: 'true' }
      });
      expect(result.status, result.stderr).to.equal(1);
      expect(result.stderr).to.include('paths must be distinct');
      expect(fs.existsSync(helper)).to.equal(false);
      expect(fs.readFileSync(output, 'utf8')).to.equal('original');
    });
  }

  const originalExit = process.exit;
  beforeEach(() => {
    process.exit = code => { throw new Error(`Unexpected process.exit(${code})`); };
    tempRoot = path.join(testRoot, '.tmp', 'migrate-form-config');
    fs.rmSync(tempRoot, { recursive: true, force: true });
    fs.mkdirSync(tempRoot, { recursive: true });
    inputLegacyFormPath = path.join(testRoot, 'resources', 'migrate-form-config', 'legacy-form.js');
    inputLegacyDataClassifyDefFormPath = path.join(testRoot, 'resources', 'migrate-form-config', 'legacy-data-classification-definition.js');
  });

  afterEach(() => {
    process.exit = originalExit;
    fs.rmSync(tempRoot, { recursive: true, force: true });
  });

  function buildProgram() {
    const program = new commander.Command();
    program
      .name('redbox-dev-tools')
      .option('--root <path>')
      .option('--core-types-root <path>')
      .option('--angular-root <path>')
      .option('--dry-run', 'Print intended changes without writing files', false);
    formConfigCommands.registerMigrateFormConfigCommand(program);
    formConfigCommands.registerMigrateDataClassificationCommand(program);
    formConfigCommands.registerMigrateFigshareConfigCommand(program);
    formConfigCommands.registerClientFormConfigCommand(program);
    formConfigCommands.registerQuestionTreeDiagramCommand(program);
    return program;
  }

  for (const command of ['migrate-form-config', 'migrate-data-classification']) {
    it(command + ' preserves existing output on verification failure', async () => {
      const input = command === 'migrate-form-config' ? inputLegacyFormPath : inputLegacyDataClassifyDefFormPath;
      const output = path.join(tempRoot, 'existing.ts');
      fs.writeFileSync(output, 'original');
      const core = require('@researchdatabox/redbox-core');
      const cached = require.cache[require.resolve('@researchdatabox/redbox-core')]!;
      let verified = false;
      try {
        cached.exports = {
          ...core,
          migrateFormConfigVerify: async () => {
            verified = true;
            throw new Error('deliberate failure');
          },
        };
        await require('node:assert/strict').rejects(
          buildProgram().parseAsync(['node', 'cli', command, '-i', input, '-o', output]), /Unexpected process\.exit\(1\)/
        );
        expect(verified).to.equal(true);
        expect(fs.readFileSync(output, 'utf8')).to.equal('original');
        expect(fs.readdirSync(tempRoot)).to.deep.equal(['existing.ts']);
      } finally {
        cached.exports = core;
      }
    });
  }

  it('verifies the serialized contributor config written to disk', async () => {
    const input = path.join(tempRoot, 'contributors.js');
    const output = path.join(tempRoot, 'output.ts');
    fs.writeFileSync(input, `module.exports = {name:'sample',fields:[
      {class:'ContributorField',definition:{name:'contributor_ci'}}
    ]}`);
    const core = require('@researchdatabox/redbox-core');
    const cached = require.cache[require.resolve('@researchdatabox/redbox-core')]!;
    let verified: unknown;
    try {
      cached.exports = {
        ...core,
        migrateFormConfigVerify: async (config: unknown, logger: unknown) => {
          verified = config;
          return core.migrateFormConfigVerify(config, logger);
        },
      };
      await buildProgram().parseAsync(['node', 'cli', 'migrate-form-config', '-i', input, '-o', output]);
    } finally {
      cached.exports = core;
    }
    const emitted = JSON.parse(fs.readFileSync(output, 'utf8').split('const formConfig = ')[1].split(';\nexport default formConfig')[0]);
    expect(emitted.componentDefinitions[0].name).to.equal('contributor_ci');
    require('node:assert/strict').deepEqual(verified, emitted);
  });

  it('refuses to write when source validation is lost or edit access cannot be enforced', function () {
    this.timeout(60000);
    const input = path.join(tempRoot, 'legacy.js');
    const output = path.join(tempRoot, 'output.ts');
    const overrides = path.join(tempRoot, 'overrides.json');
    const child = { class: 'TextField', definition: { name: 'answer', required: true } };
    const parent = (type: string, fields = [child]) => ({ class: type, definition: { name: 'group', fields } });
    const omit = { omissions: ['/fields/0'] };
    for (const [field, options, error] of [
      ...['CustomTabs', 'Unknown', 'AsynchField', 'RecordPermissionsField', 'TabOrAccordionContainer'].map(type => [
        parent(type),
        {},
        '/fields/0/definition/fields/0/component',
      ]),
      [
        parent('RepeatableContainer', [child, { ...child, definition: { ...child.definition, name: 'second' } }]),
        {},
        '/fields/0/definition/fields/1/component',
      ],
      [child, omit, '/fields/0/component'],
      [parent('Container'), omit, '/fields/0/definition/fields/0/component'],
      [child, { classes: { TextField: 'HtmlRaw' } }, '/fields/0/component'],
      [{ ...child, class: 'WorkspaceSelectorField' }, {}, '/fields/0/component'],
      ...[{ action: 'setRequired' }, [{ action: 'enableValidators' }], { action: 'custom' }, null, [null]].map(
        visibilityCriteria => [
          { ...child, definition: { name: 'answer', visibilityCriteria } },
          {},
          '/fields/0/definition/visibilityCriteria',
        ]
      ),
      [{ ...child, viewOnly: true, editOnly: true }, {}, 'Conflicting'],
      [{ ...child, needsEditAccess: true }, {}, 'needsEditAccess'],
    ] as any[]) {
      const accessBlock = field.needsEditAccess || field.viewOnly;
      const fields = accessBlock ? [field, field] : [field];
      fs.writeFileSync(input, 'module.exports = ' + JSON.stringify({ name: 'sample', fields }));
      fs.writeFileSync(overrides, JSON.stringify({ version: 1, ...options }));
      const result = spawnSync(
        process.execPath,
        [
          '-r',
          require.resolve('ts-node/register'),
          path.join(packageRoot, 'src/cli.ts'),
          'migrate-form-config',
          '-i',
          input,
          '-o',
          output,
          '--overrides',
          overrides,
          ...(accessBlock ? ['--accept-weakened-validation', '--report-json', output + '.json'] : []),
        ],
        { encoding: 'utf8', env: { ...process.env, TS_NODE_TRANSPILE_ONLY: 'true' } }
      );
      expect(result.status, field.class).to.equal(1);
      expect(result.stderr, field.class).to.include(error);
      if (accessBlock) {
        const report = JSON.parse(fs.readFileSync(output + '.json', 'utf8'));
        expect(report.rules.map((rule: { id: string }) => rule.id)).to.deep.equal([
          '/fields/0/component',
          '/fields/1/component',
        ]);
      }
      expect(fs.existsSync(output)).to.equal(false);
    }
  });

  it('keeps collection validation with an identity TextField override', function () {
    this.timeout(20000);
    const input = path.join(tempRoot, 'rows.js');
    const output = path.join(tempRoot, 'rows.ts');
    const overrides = path.join(tempRoot, 'overrides.json');
    fs.writeFileSync(
      input,
      `module.exports = {name:'sample',fields:[
      {class:'RepeatableContainer',compClass:'RepeatableTextfieldComponent',definition:{
        name:'rows',fields:[{class:'TextField',definition:{required:true}}]
      }}
    ]}`
    );
    fs.writeFileSync(overrides, JSON.stringify({ version: 1, classes: { TextField: 'TextField' } }));
    const result = spawnSync(
      process.execPath,
      [
        '-r',
        require.resolve('ts-node/register'),
        path.join(packageRoot, 'src/cli.ts'),
        'migrate-form-config',
        '-i',
        input,
        '-o',
        output,
        '--overrides',
        overrides,
      ],
      {
        encoding: 'utf8',
        env: { ...process.env, TS_NODE_TRANSPILE_ONLY: 'true' },
      }
    );
    expect(result.status, result.stderr).to.equal(0);
    expect(fs.readFileSync(output, 'utf8')).to.include('Required text rows');
  });

  it('blocks unresolved validation gaps before writing and supports both explicit escape routes', async function () {
    this.timeout(20000);
    const input = path.join(tempRoot, 'legacy.js');
    const output = path.join(tempRoot, 'output.ts');
    const overrides = path.join(tempRoot, 'migration-overrides.json');
    const report = path.join(tempRoot, 'report.json');
    const id = '/fields/1/definition/subscribe/driver/formModel_$_valueChanges/0';
    fs.writeFileSync(input, `module.exports = {name:'sample',fields:[
      {class:'TextField',definition:{name:'driver'}},
      {class:'TextField',definition:{name:'answer',subscribe:{driver:{formModel_$_valueChanges:[{action:'setRequired'}]}}}}
    ]}`);
    const run = (...args: string[]) => spawnSync(process.execPath, ['-r', require.resolve('ts-node/register'),
      path.join(packageRoot, 'src/cli.ts'), 'migrate-form-config', '--helpers',
      '-i', input, '-o', output, '--report-json', report, '--report-md', report + '.md', ...args], {
      encoding: 'utf8', env: { ...process.env, TS_NODE_TRANSPILE_ONLY: 'true' }
    });
    const blocked = run();
    expect(blocked.status).to.equal(1);
    expect(blocked.stderr).to.include(id).and.include('migration-overrides.json');
    expect(fs.readdirSync(tempRoot).sort()).to.deep.equal(['legacy.js', 'report.json', 'report.json.md']);
    expect(fs.readFileSync(report + '.md', 'utf8')).to.include('[weakens validation]');
    expect(JSON.parse(fs.readFileSync(report, 'utf8')).rules[0].weakensValidation).to.equal(true);
    const accepted = run('--accept-weakened-validation');
    expect(accepted.status, accepted.stderr).to.equal(0);
    expect(accepted.stderr).to.include('WARNING: WEAKENED VALIDATION');
    expect(JSON.parse(fs.readFileSync(report, 'utf8')).rules[0].weakensValidation).to.equal(true);
    fs.writeFileSync(overrides, JSON.stringify({ version: 1, validationOverrides: { [id]: 'Custom save validator' } }));
    const resolved = run('--overrides', overrides);
    expect(resolved.status, resolved.stderr).to.equal(0);
    expect(JSON.parse(fs.readFileSync(report, 'utf8')).rules[0].status).to.equal('overridden');
    expect(fs.existsSync(output)).to.equal(true);
  });

  it('applies Phase 1 selector and expression overrides before verification', async () => {
    const input = path.join(tempRoot, 'legacy.js');
    const output = path.join(tempRoot, 'output.ts');
    const overrides = path.join(tempRoot, 'migration-overrides.json');
    const report = path.join(tempRoot, 'report.json');
    fs.writeFileSync(input, `module.exports = {name:'sample',fields:[
      {class:'RelatedObjectSelector',definition:{name:'first'}},
      {class:'RelatedObjectSelector',definition:{name:'second'}},
      {class:'TextField',definition:{name:'title',disabledExpression:'<%= _.isEmpty(relatedRecordId) %>'}},
      {class:'TextField',definition:{name:'other',disabledExpression:'<%= custom() %>'}}
    ]}`);
    fs.writeFileSync(overrides, JSON.stringify({
      version: 1, selectors: { '/title': '/second' }, expressions: { '/other': { disabled: 'true' } },
    }));
    await buildProgram().parseAsync(['node', 'cli', 'migrate-form-config', '-i', input, '-o', output,
      '--report-json', report, '--overrides', overrides]);
    expect(fs.readFileSync(output, 'utf8')).to.contain('/second::field.value.changed');
    expect(JSON.parse(fs.readFileSync(report, 'utf8')).rules.map((rule: any) => rule.status))
      .to.deep.equal(['overridden', 'overridden']);
  });

  it('type checks both deterministic emitters and evaluates shared helpers to the verified form', async function () {
    this.timeout(30000);
    const input = path.join(tempRoot, 'legacy.js');
    const overrides = path.join(tempRoot, 'overrides.json');
    fs.writeFileSync(input, `module.exports = {name:'sample',fields:[
      {class:'Custom',definition:{name:'driver'}},
      {class:'TextField',definition:{name:'title',disabledExpression:'<%= custom() %>',visibilityCriteria:'yes',
        subscribe:{driver:{formModel_$_valueChanges:[{action:'setVisibility'}]}}}},
      {class:'TextField',definition:{name:'out',subscribe:{driver:{formModel_$_valueChanges:[{action:'custom'}]}}}},
      {class:'PageTitle',definition:{name:'omit'}}
    ]}`);
    fs.writeFileSync(overrides, JSON.stringify({version:1,classes:{Custom:'TextField'},fields:{'/fields/1':'renamed'},
      omissions:['/fields/3'], validationOverrides:{'/fields/2/definition/subscribe/driver/formModel_$_valueChanges/0':'Reviewed custom action'}, expressions:{'/renamed':{disabled:'true'},'/out':{value:'formData.driver'}},
      validationGroups:{custom:'all'},validationOperations:{check:['custom']}}));
    const files = ['default.ts', 'builders.ts'].map(name => path.join(tempRoot,name));
    for (const file of files) {
      const args = ['node','cli','migrate-form-config','-i',input,'-o',file,'--overrides',overrides];
      if (file === files[1]) args.push('--helpers');
      await buildProgram().parseAsync(args);
      const first = fs.readFileSync(file,'utf8');
      await buildProgram().parseAsync(args);
      expect(fs.readFileSync(file,'utf8')).to.equal(first);
    }
    const source = fs.readFileSync(files[1],'utf8');
    for (const fn of ['visibilityExpression','modelValueExpression','disabledExpression']) expect(source).to.include(fn+'(');
    const compiled = spawnSync(process.execPath,[require.resolve('typescript/bin/tsc'),'--noEmit','--skipLibCheck',
      '--module','commonjs','--target','es2022',...files],{encoding:'utf8'});
    expect(compiled.status,compiled.stdout+compiled.stderr).to.equal(0);
    const plain = require(files[0]).default;
    expect(plain.validationOperations.check.enabledValidationGroups).to.deep.equal(['custom']);
    expect(require(files[1]).default).to.deep.equal(plain);
  });

  it('writes both reports with acknowledged warnings and evicts shared legacy modules', async () => {
    const input = path.join(tempRoot, 'legacy.js');
    const output = path.join(tempRoot, 'output.ts');
    const overrides = path.join(tempRoot, 'migration-overrides.json');
    const json = path.join(tempRoot, 'report.json');
    const md = path.join(tempRoot, 'report.md');
    fs.writeFileSync(path.join(tempRoot, 'state.js'), 'module.exports = {count:0}');
    fs.writeFileSync(input, `module.exports = {name:'fixture',fields:[{class:'TextField',definition:{
      name:'field' + ++require('./state').count,disabledExpression:'<%= custom("privateSnippet") %>'
    }}]}`);
    fs.writeFileSync(overrides, JSON.stringify({version:1,acknowledgedWarnings:['/fields/0/disabled']}));
    const args = ['node', 'cli', 'migrate-form-config', '-i', input, '-o', output,
      '--report-json', json, '--report-md', md, '--overrides', overrides];
    await buildProgram().parseAsync([...args, '--dry-run']);
    for (const file of [json, md, output]) expect(fs.existsSync(file)).to.equal(false);
    await buildProgram().parseAsync(args);
    const report = JSON.parse(fs.readFileSync(json, 'utf8'));
    expect(report.rules[0].pointer).to.equal('/field1');
    expect(report.warnings[0].acknowledged).to.equal(true);
    expect(fs.readFileSync(md, 'utf8')).to.contain('disabledExpression');
  });

  describe('migrate-form-config', () => {
    it('should migrate a legacy form config and write TS output', async () => {
      const program = buildProgram();
      const outputPath = path.join(tempRoot, 'fixture-1.0-draft.ts');

      await program.parseAsync(
        ['node', 'redbox-dev-tools', 'migrate-form-config', '--input', inputLegacyFormPath, '--output', outputPath],
        { from: 'node' }
      );

      expect(fs.existsSync(outputPath)).to.be.true;
      const content = fs.readFileSync(outputPath, 'utf8');
      expect(content).to.contain("import { FormConfigFrame } from '@researchdatabox/sails-ng-common';");
      expect(content).to.contain('const formConfig = ');
      expect(content).to.contain(' as FormConfigFrame;');
      expect(content).to.contain('export default formConfig as FormConfigFrame;');

      const migratedConfig = loadTs(module, outputPath).default;
      const heading = migratedConfig.componentDefinitions.find(
        (component: { name?: string }) => component?.name === 'temporal_heading'
      );
      const linkValue = migratedConfig.componentDefinitions.find(
        (component: { name?: string }) => component?.name === 'citation_url-link-value'
      );
      expect(heading?.component?.config?.template).to.equal('<span></span>');
      expect(heading?.layout?.config?.label).to.equal('@dataPublication-temporalcoverage-heading');
      expect(heading?.layout?.config?.helpText).to.equal('@dataPublication-temporalcoverage-heading-help');
      expect(heading?.layout?.config?.cssClassesMap).to.deep.equal({ label: 'h4-header' });
      expect(linkValue).to.not.equal(undefined);
      expect(linkValue?.layout?.config?.label).to.equal(undefined);
      expect(linkValue?.layout?.config?.helpText).to.equal(undefined);
    });

    it('migrates the query vocabulary branch and builds its client form through the offline CLI', function () {
      this.timeout(30000);
      const input = path.join(testRoot, 'resources', 'migrate-form-config', 'legacy-query-form.js');
      const serverOutput = path.join(tempRoot, 'query-server.ts');
      const clientOutput = path.join(tempRoot, 'query-client.ts');
      for (const args of [
        ['migrate-form-config', '--input', input, '--output', serverOutput],
        ['client-form-config', '--input', serverOutput, '--output', clientOutput],
      ]) {
        // A fresh process has no Sails/service globals. Run the TS entry directly,
        // as in cli.test.ts: CI does not build this package's ignored dist output.
        const result = spawnSync(
          process.execPath,
          [
            '--no-experimental-strip-types',
            '--require',
            require.resolve('ts-node/register'),
            path.join(packageRoot, 'src', 'cli.ts'),
            ...args,
          ],
          {
            cwd: packageRoot,
            encoding: 'utf8',
            timeout: 25000,
            env: {
              ...process.env,
              TS_NODE_PROJECT: path.join(packageRoot, 'tsconfig.json'),
              TS_NODE_TRANSPILE_ONLY: 'true',
            },
          }
        );
        const output = `${result.stdout ?? ''}${result.stderr ?? ''}`;
        expect(result.error, output).to.equal(undefined);
        expect(result.status, output).to.equal(0);
        expect(output).to.contain('compatibility is unverified in offline config tooling');
        expect(output).to.contain('Done!');
      }
      for (const output of [serverOutput, clientOutput]) {
        const config = loadTs(module, output).default;
        expect(config.componentDefinitions[0].component.class).to.equal('TypeaheadInputComponent');
        expect(config.componentDefinitions[0].component.config.sourceType).to.equal('namedQuery');
        expect(config.componentDefinitions[0].component.config.queryId).to.equal('party');
      }
    });

    it('should migrate a legacy form config and write cjs format TS output', async () => {
      const program = buildProgram();
      const outputPath = path.join(tempRoot, 'fixture-1.0-draft-cjs.ts');

      await program.parseAsync(
        ['node', 'redbox-dev-tools', 'migrate-form-config', '--input', inputLegacyFormPath, '--output', outputPath, '--format', 'cjs'],
        { from: 'node' }
      );

      expect(fs.existsSync(outputPath)).to.be.true;
      const content = fs.readFileSync(outputPath, 'utf8');
      expect(content).to.contain("const dataClassification = require(\"./data-classification\");");
      expect(content).to.contain('const QuestionTreeOutcomeInfoKey = \'questiontree-outcome-info\';');
      expect(content).to.contain('module.exports =');
    });

    it('should respect global --dry-run and not write output file', async () => {
      const program = buildProgram();
      const outputPath = path.join(tempRoot, 'dry-run-fixture-1.0-draft.ts');

      await program.parseAsync(
        ['node', 'redbox-dev-tools', '--dry-run', 'migrate-form-config', '--input', inputLegacyFormPath, '--output', outputPath],
        { from: 'node' }
      );

      expect(fs.existsSync(outputPath)).to.be.false;
    });
  });

  describe('migrate-data-classification', () => {
    it('rejects an output hard-linked to the input', async () => {
      const input = path.join(tempRoot, 'input.js');
      const output = path.join(tempRoot, 'output.ts');
      fs.copyFileSync(inputLegacyDataClassifyDefFormPath, input);
      fs.linkSync(input, output);
      await require('node:assert/strict').rejects(
        buildProgram().parseAsync(['node', 'cli', 'migrate-data-classification', '-i', input, '-o', output]),
        /Unexpected process\.exit\(1\)/
      );
      expect(fs.statSync(output).ino).to.equal(fs.statSync(input).ino);
    });

    it('should migrate a legacy data classification and write question tree config TS output', async () => {
      const program = buildProgram();
      const outputPath = path.join(tempRoot, 'fixture-migrate-question-tree.ts');

      await program.parseAsync(
        ['node', 'redbox-dev-tools', 'migrate-data-classification', '--input', inputLegacyDataClassifyDefFormPath, '--output', outputPath],
        { from: 'node' }
      );

      expect(fs.existsSync(outputPath)).to.be.true;
      const content = fs.readFileSync(outputPath, 'utf8');
      expect(content).to.contain('import {QuestionTreeFieldComponentConfigFrame} from "@researchdatabox/sails-ng-common";');
      expect(content).to.contain('const questionTreeConfig: QuestionTreeFieldComponentConfigFrame = ');
      expect(content).to.contain('export default questionTreeConfig;');
    });

    it('should migrate a legacy data classification and write question tree config cjs TS output', async () => {
      const program = buildProgram();
      const outputPath = path.join(tempRoot, 'fixture-migrate-question-tree-cjs.ts');

      await program.parseAsync(
        ['node', 'redbox-dev-tools', 'migrate-data-classification', '--input', inputLegacyDataClassifyDefFormPath, '--output', outputPath, '--format', 'cjs'],
        { from: 'node' }
      );

      expect(fs.existsSync(outputPath)).to.be.true;
      const content = fs.readFileSync(outputPath, 'utf8');
      expect(content).to.contain('module.exports = {');
    });

    it('should respect global --dry-run and not write output file', async () => {
      const program = buildProgram();
      const outputPath = path.join(tempRoot, 'dry-run-fixture-migrate-question-tree.ts');

      await program.parseAsync(
        ['node', 'redbox-dev-tools', '--dry-run', 'migrate-data-classification', '--input', inputLegacyDataClassifyDefFormPath, '--output', outputPath],
        { from: 'node' }
      );

      expect(fs.existsSync(outputPath)).to.be.false;
    });
  });
  describe('client-form-config', () => {
    it('should create a client form config from a server form config', async () => {
      const program = buildProgram();

      // create server form config
      const outputFormConfigPath = path.join(tempRoot, 'fixture-server-form-config.ts');
      await program.parseAsync(
        ['node', 'redbox-dev-tools', 'migrate-form-config', '--input', inputLegacyFormPath, '--output', outputFormConfigPath],
        { from: 'node' }
      );
      expect(fs.existsSync(outputFormConfigPath)).to.be.true;

      // create client form config
      const outputClientPath = path.join(tempRoot, 'fixture-client-form-config.ts');
      await program.parseAsync(
        ['node', 'redbox-dev-tools', 'client-form-config', '--input', outputFormConfigPath, '--output', outputClientPath],
        { from: 'node' }
      );

      expect(fs.existsSync(outputClientPath)).to.be.true;
      const content = fs.readFileSync(outputClientPath, 'utf8');
      expect(content).to.contain("import { FormConfigFrame } from '@researchdatabox/sails-ng-common';");
      expect(content).to.contain('const clientFormConfig: FormConfigFrame = ');
      expect(content).to.contain('export default clientFormConfig;');
    });
  });
  describe('question-tree-diagram', () => {
    it('should create a diagram from a question tree config', async () => {
      const program = buildProgram();

      // create question tree config
      const outputQuestionTreeConfigPath = path.join(tempRoot, 'fixture-migrate-question-tree-for-diagram-cjs.ts');
      await program.parseAsync(
        ['node', 'redbox-dev-tools', 'migrate-data-classification', '--input', inputLegacyDataClassifyDefFormPath, '--output', outputQuestionTreeConfigPath, '--format', 'cjs'],
        { from: 'node' }
      );
      expect(fs.existsSync(outputQuestionTreeConfigPath)).to.be.true;

      // create diagram
      const outputDiagramPath = path.join(tempRoot, 'fixture-question-tree-diagram.txt');
      await program.parseAsync(
        ['node', 'redbox-dev-tools', 'question-tree-diagram', '--input', outputQuestionTreeConfigPath, '--output', outputDiagramPath],
        { from: 'node' }
      );

      expect(fs.existsSync(outputDiagramPath)).to.be.true;
      const content = fs.readFileSync(outputDiagramPath, 'utf8');
      expect(content).to.contain("flowchart LR");
    });
  });

  describe('migrate-figshare-config', () => {
    function writeLegacyFigshareFixtures() {
      const figshareApiPath = path.join(tempRoot, 'figshareAPI.js');
      const figshareApiEnvPath = path.join(tempRoot, 'figshareAPIEnv.js');
      const figshareForMappingPath = path.join(tempRoot, 'figshareReDBoxFORMapping.js');

      fs.writeFileSync(figshareApiPath, `module.exports.figshareAPI = {
  APIToken: 'secret-token',
  baseURL: 'https://api.figshare.com',
  frontEndURL: 'https://figshare.com',
  attachmentsFigshareTempDir: '/tmp/figshare',
  retry: { maxAttempts: 4, baseDelayMs: 100, maxDelayMs: 500, retryOnStatusCodes: [429, 500] },
  mapping: {
    figshareItemType: 'dataset',
    figshareItemGroupId: 42,
    figshareNeedsPublishAfterFileUpload: true,
    recordFigArticleId: 'metadata.figshare_article_id',
    recordFigArticleURL: ['metadata.figshare_article_location'],
    recordDataLocations: 'metadata.dataLocations',
    recordAllFilesUploaded: 'metadata.figshare_all_files_uploaded',
    recordAuthorUniqueBy: 'email',
    recordAuthorExternalName: 'text_full_name',
    figshareOnlyPublishSelectedAttachmentFiles: true,
    figshareOnlyPublishSelectedLocationURLs: false,
    figshareForceEmbargoUpdateAlways: true,
    schedulePublishAfterUploadJob: 'immediate',
    scheduleUploadedFilesCleanupJob: 'in 10 minutes',
    figshareScheduledTransitionRecordWorkflowFromArticlePropertiesJob: {
      enabled: 'true',
      namedQuery: 'queued-records',
      targetStep: 'published',
      paramMap: {
        status: 'queued', apiPass: 'private-value', arbitrary: 'private-value', auth: 'Bearer private-value', basicAuth: 'private-value',
        'x-amz-signature': 'private-value', sessionCookie: 'private-value', headers: { Cookie: 'private-value' },
        nested: [{ client_secret: 'private-value', apiKey: 'private-value', auth: { pass: 'private-value' } }]
      },
      figshareTargetFieldKey: 'status',
      figshareTargetFieldValue: 'public',
      username: 'job-user',
      userType: 'admin'
    },
    templates: {
      customField: '<% legacyTemplate %>'
    }
  },
  testMode: true
};`, 'utf8');

      fs.writeFileSync(figshareApiEnvPath, `module.exports.figshareAPIEnv = {
  overrideArtifacts: {
    APIToken: 'override-token',
    baseURL: '  https://private-value:private-value@override.api.figshare.com/api?apiKey=private-value  ',
    frontEndURL: 'https://override.figshare.com'
  }
};`, 'utf8');

      fs.writeFileSync(figshareForMappingPath, `module.exports.figshareReDBoxFORMapping = {
  FORMapping: [
    { redboxCode: '0101', figshareCategoryId: 100 }
  ]
};`, 'utf8');

      return { figshareApiPath, figshareApiEnvPath, figshareForMappingPath };
    }

    it('should migrate explicit legacy figshare config files into figsharePublishing JSON', async () => {
      const program = buildProgram();
      const outputDir = path.join(tempRoot, 'figshare-output');
      const { figshareApiPath, figshareApiEnvPath, figshareForMappingPath } = writeLegacyFigshareFixtures();

      await program.parseAsync(
        [
          'node',
          'redbox-dev-tools',
          'migrate-figshare-config',
          '--figshare-api',
          figshareApiPath,
          '--figshare-api-env',
          figshareApiEnvPath,
          '--figshare-for-mapping',
          figshareForMappingPath,
          '--output',
          outputDir,
          '--brands',
          'default'
        ],
        { from: 'node' }
      );

      const outputPath = path.join(outputDir, 'default.figsharePublishing.json');
      expect(fs.existsSync(outputPath)).to.equal(true);
      const migrated = JSON.parse(fs.readFileSync(outputPath, 'utf8'));

      expect(migrated.connection.baseUrl).to.equal('https://override.api.figshare.com/api');
      expect(migrated.connection.token).to.equal('');
      expect(JSON.stringify(migrated)).not.to.match(/private-value|override-token|secret-token/);
      expect(migrated.workflow.transitionJob.paramMap).to.deep.equal({ status: 'queued' });
      expect(migrated.workflow.transitionJob.enabled).to.equal(false);
      expect(migrated.migrationReport.omittedTransitionParameters).to.equal(8);
      expect(migrated.categories.mappingTable[0].figshareCategoryId).to.equal(100);
      expect(migrated.record.allFilesUploadedPath).to.equal('metadata.figshare_all_files_uploaded');
      expect(migrated.queue.publishAfterUploadDelay).to.equal('immediate');
      expect(migrated.queue.uploadedFilesCleanupDelay).to.equal('in 10 minutes');
      expect(migrated.workflow.transitionJob.username).to.equal('job-user');
      expect(migrated.testing.mode).to.equal('fixture');
      expect(migrated.migrationReport.unsupportedLegacyTemplates).to.deep.equal(['templates.customField']);
    });

    it('rejects objects in Figshare scalar and array fields before serialization', () => {
      const credential = { path: 'metadata.article', apiPass: 'SYNTHETIC-CREDENTIAL' };
      const convert = formConfigCommands.createMigratedFigsharePublishingConfig;
      const invalid = /^Invalid legacy Figshare field type or value$/;
      const job = 'figshareScheduledTransitionRecordWorkflowFromArticlePropertiesJob';
      for (const mapping of [
        { recordFigArticleURL: ['metadata.article', credential] },
        ...['recordFigArticleURL', 'recordFigArticleId', 'recordDataLocations', 'recordAllFilesUploaded',
          'recordLicensePath', 'recordCategoryPath', 'recordAuthorExternalName', 'recordAuthorUniqueBy',
          'figshareItemType', 'figshareItemGroupId', 'figshareNeedsPublishAfterFileUpload',
          'figshareOnlyPublishSelectedAttachmentFiles', 'figshareOnlyPublishSelectedLocationURLs',
          'figshareForceEmbargoUpdateAlways', 'schedulePublishAfterUploadJob', 'scheduleUploadedFilesCleanupJob']
          .map(key => ({ [key]: credential })),
        ...['enabled', 'namedQuery', 'targetStep', 'figshareTargetFieldKey', 'figshareTargetFieldValue', 'username', 'userType']
          .map(key => ({ [job]: { [key]: credential } })),
      ]) {
        expect(() => convert('default', { mapping })).to.throw(invalid);
        expect(() => convert('default', {}, { overrideArtifacts: { mapping } })).to.throw(invalid);
      }
      for (const api of [{ baseURL: credential }, { frontEndURL: credential }, { testMode: credential },
        { retry: { maxAttempts: credential } }, { retry: { retryOnStatusCodes: [credential] } }]) {
        expect(() => convert('default', api)).to.throw(invalid);
      }
      expect(() => convert('default', {}, {}, { FORMapping: [{ redboxCode: credential }] })).to.throw(invalid);
      expect(() => convert('default', {}, {}, { FORMapping: [{ figCode: credential }] })).to.throw(invalid);
    });

    it('only forwards validated transition selectors and removes signed relative URLs', () => {
      const migrate = (paramMap: unknown) => formConfigCommands.createMigratedFigsharePublishingConfig('default', {
        mapping: {
          figshareScheduledTransitionRecordWorkflowFromArticlePropertiesJob: { enabled: true, paramMap },
          recordFigArticleURL: ['/v2/article?access_token=private-value', '../article?apiPass=private-value',
            '?signature=private-value', 'https://user:private-value@example.org/article?token=private-value'],
        },
      });
      const safe = migrate({ status: 'queued' });
      expect(safe.workflow.transitionJob.enabled).to.equal(true);
      expect(safe.workflow.transitionJob.paramMap).to.deep.equal({ status: 'queued' });
      expect(safe.writeBack.articleUrls).to.deep.equal(['/v2/article', '../article', '', 'https://example.org/article']);
      for (const input of [{ apiPass: 'private-value' }, { unknown: 'private-value' }, { status: 'private-value' },
        { status: { nested: 'private-value' } }, { url: '/v2/article?access_token=private-value' }, ['private-value']]) {
        const migrated = migrate(input);
        expect(migrated.workflow.transitionJob.paramMap).to.deep.equal({});
        expect(migrated.workflow.transitionJob.enabled).to.equal(false);
        expect(JSON.stringify(migrated)).not.to.include('private-value');
      }
    });

    it('rejects protocol-relative and unsupported credential URLs without including their values', () => {
      for (const url of ['//private-value@host', 'ftp://private-value@host', 'http:private-value@host']) {
        for (const config of [
          { baseURL: url }, { frontEndURL: url },
          { mapping: { figshareScheduledTransitionRecordWorkflowFromArticlePropertiesJob: { paramMap: { url } } } },
        ]) {
          expect(() => formConfigCommands.createMigratedFigsharePublishingConfig('default', config))
            .to.throw(/^Expected an absolute HTTP\(S\) URL in Figshare configuration$/);
        }
      }
    });

    it('keeps malformed Figshare URL credentials out of stderr and output', function () {
      this.timeout(30000);
      const input = path.join(tempRoot, 'bad-url.js');
      const output = path.join(tempRoot, 'bad-output');
      fs.writeFileSync(input, "module.exports = { baseURL: ' https://private-value:private-value@[bad' };");
      const result = spawnSync(process.execPath, [
        '-r', require.resolve('ts-node/register'), path.join(packageRoot, 'src/cli.ts'),
        'migrate-figshare-config', '--figshare-api', input, '--output', output,
      ], { encoding: 'utf8', env: { ...process.env, TS_NODE_TRANSPILE_ONLY: 'true' }, timeout: 25000 });
      expect(result.status).to.equal(1);
      expect(result.stderr).to.include('Figshare migration failed');
      expect(result.stdout + result.stderr).not.to.include('private-value');
      expect(fs.existsSync(path.join(output, 'default.figsharePublishing.json'))).to.equal(false);
    });

    it('should support migrating with only the required figshare-api input', async () => {
      const program = buildProgram();
      const outputDir = path.join(tempRoot, 'figshare-output-minimal');
      const { figshareApiPath } = writeLegacyFigshareFixtures();

      await program.parseAsync(
        [
          'node',
          'redbox-dev-tools',
          'migrate-figshare-config',
          '--figshare-api',
          figshareApiPath,
          '--output',
          outputDir
        ],
        { from: 'node' }
      );

      const outputPath = path.join(outputDir, 'default.figsharePublishing.json');
      const migrated = JSON.parse(fs.readFileSync(outputPath, 'utf8'));
      expect(migrated.connection.baseUrl).to.equal('https://api.figshare.com');
      expect(migrated.categories.mappingTable).to.deep.equal([]);
    });

    it('keeps publishing disabled until credentials are supplied separately', async () => {
      const program = buildProgram();
      const outputDir = path.join(tempRoot, 'figshare-output-overrides');
      const figshareApiPath = path.join(tempRoot, 'figshareAPI-overrides.js');
      const figshareApiEnvPath = path.join(tempRoot, 'figshareAPIEnv-overrides.js');

      fs.writeFileSync(figshareApiPath, `module.exports.figshareAPI = {
  APIToken: '',
  baseURL: '',
  frontEndURL: '',
  mapping: {}
};`, 'utf8');

      fs.writeFileSync(figshareApiEnvPath, `module.exports.figshareAPIEnv = {
  overrideArtifacts: {
    APIToken: 'override-token',
    baseURL: 'https://override.api.figshare.com',
    frontEndURL: 'https://override.figshare.com'
  }
};`, 'utf8');

      await program.parseAsync(
        [
          'node',
          'redbox-dev-tools',
          'migrate-figshare-config',
          '--figshare-api',
          figshareApiPath,
          '--figshare-api-env',
          figshareApiEnvPath,
          '--output',
          outputDir
        ],
        { from: 'node' }
      );

      const outputPath = path.join(outputDir, 'default.figsharePublishing.json');
      const migrated = JSON.parse(fs.readFileSync(outputPath, 'utf8'));
      expect(migrated.enabled).to.equal(false);
      expect(migrated.connection.baseUrl).to.equal('https://override.api.figshare.com');
    });
  });
});
