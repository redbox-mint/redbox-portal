import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);

const { expect } = require('chai');
const fs = require('fs');
const path = require('path');
const commander = require('commander');
const { execFileSync } = require('node:child_process');
const formConfigCommands = require('../../src/commands/form-config');
const packageRoot = fs.existsSync(path.resolve(import.meta.dirname, '..', '..', 'package.json'))
  ? path.resolve(import.meta.dirname, '..', '..')
  : path.resolve(import.meta.dirname, '..', '..', '..');
const testRoot = path.join(packageRoot, 'test');

describe('form-config commands', () => {
  let tempRoot: string;
  let inputLegacyFormPath: string;
  let inputLegacyDataClassifyDefFormPath: string;

  beforeEach(() => {
    tempRoot = path.join(testRoot, '.tmp', 'migrate-form-config');
    fs.rmSync(tempRoot, { recursive: true, force: true });
    fs.mkdirSync(tempRoot, { recursive: true });
    fs.writeFileSync(path.join(tempRoot, 'package.json'), JSON.stringify({ type: 'commonjs' }));
    inputLegacyFormPath = path.join(testRoot, 'resources', 'migrate-form-config', 'legacy-form.js');
    inputLegacyDataClassifyDefFormPath = path.join(
      testRoot,
      'resources',
      'migrate-form-config',
      'legacy-data-classification-definition.js'
    );
  });

  afterEach(() => {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  });

  function compileFixture(source: string): string {
    const configPath = path.join(tempRoot, 'tsconfig.json');
    fs.writeFileSync(
      configPath,
      JSON.stringify({
        compilerOptions: { module: 'NodeNext', target: 'ES2022', skipLibCheck: true, types: ['node'] },
        files: [source],
      })
    );
    execFileSync(process.execPath, [require.resolve('typescript/bin/tsc'), '-b', configPath]);
    return source.replace(/\.ts$/, '.js');
  }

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
      expect(content).to.contain(' as unknown as FormConfigFrame;');
      expect(content).to.contain('export default formConfig;');

      const migratedConfig = require(compileFixture(outputPath)).default;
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

    it('should migrate a legacy form config and write cjs format TS output', async () => {
      const program = buildProgram();
      const outputPath = path.join(tempRoot, 'fixture-1.0-draft-cjs.ts');

      await program.parseAsync(
        [
          'node',
          'redbox-dev-tools',
          'migrate-form-config',
          '--input',
          inputLegacyFormPath,
          '--output',
          outputPath,
          '--format',
          'cjs',
        ],
        { from: 'node' }
      );

      expect(fs.existsSync(outputPath)).to.be.true;
      const content = fs.readFileSync(outputPath, 'utf8');
      expect(content).to.contain('const dataClassification = require("./data-classification");');
      expect(content).to.contain("const QuestionTreeOutcomeInfoKey = 'questiontree-outcome-info';");
      expect(content).to.contain('module.exports =');
    });

    it('should respect global --dry-run and not write output file', async () => {
      const program = buildProgram();
      const outputPath = path.join(tempRoot, 'dry-run-fixture-1.0-draft.ts');

      await program.parseAsync(
        [
          'node',
          'redbox-dev-tools',
          '--dry-run',
          'migrate-form-config',
          '--input',
          inputLegacyFormPath,
          '--output',
          outputPath,
        ],
        { from: 'node' }
      );

      expect(fs.existsSync(outputPath)).to.be.false;
    });
  });

  describe('migrate-data-classification', () => {
    it('should migrate a legacy data classification and write question tree config TS output', async () => {
      const program = buildProgram();
      const outputPath = path.join(tempRoot, 'fixture-migrate-question-tree.ts');

      await program.parseAsync(
        [
          'node',
          'redbox-dev-tools',
          'migrate-data-classification',
          '--input',
          inputLegacyDataClassifyDefFormPath,
          '--output',
          outputPath,
        ],
        { from: 'node' }
      );

      expect(fs.existsSync(outputPath)).to.be.true;
      const content = fs.readFileSync(outputPath, 'utf8');
      expect(content).to.contain(
        'import {QuestionTreeFieldComponentConfigFrame} from "@researchdatabox/sails-ng-common";'
      );
      expect(content).to.contain('const questionTreeConfig: QuestionTreeFieldComponentConfigFrame = ');
      expect(content).to.contain('export default questionTreeConfig;');
    });

    it('should migrate a legacy data classification and write question tree config cjs TS output', async () => {
      const program = buildProgram();
      const outputPath = path.join(tempRoot, 'fixture-migrate-question-tree-cjs.ts');

      await program.parseAsync(
        [
          'node',
          'redbox-dev-tools',
          'migrate-data-classification',
          '--input',
          inputLegacyDataClassifyDefFormPath,
          '--output',
          outputPath,
          '--format',
          'cjs',
        ],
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
        [
          'node',
          'redbox-dev-tools',
          '--dry-run',
          'migrate-data-classification',
          '--input',
          inputLegacyDataClassifyDefFormPath,
          '--output',
          outputPath,
        ],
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
        [
          'node',
          'redbox-dev-tools',
          'migrate-form-config',
          '--input',
          inputLegacyFormPath,
          '--output',
          outputFormConfigPath,
        ],
        { from: 'node' }
      );
      expect(fs.existsSync(outputFormConfigPath)).to.be.true;

      // create client form config
      const outputClientPath = path.join(tempRoot, 'fixture-client-form-config.ts');
      await program.parseAsync(
        [
          'node',
          'redbox-dev-tools',
          'client-form-config',
          '--input',
          compileFixture(outputFormConfigPath),
          '--output',
          outputClientPath,
        ],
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
        [
          'node',
          'redbox-dev-tools',
          'migrate-data-classification',
          '--input',
          inputLegacyDataClassifyDefFormPath,
          '--output',
          outputQuestionTreeConfigPath,
          '--format',
          'cjs',
        ],
        { from: 'node' }
      );
      expect(fs.existsSync(outputQuestionTreeConfigPath)).to.be.true;

      // create diagram
      const outputDiagramPath = path.join(tempRoot, 'fixture-question-tree-diagram.txt');
      await program.parseAsync(
        [
          'node',
          'redbox-dev-tools',
          'question-tree-diagram',
          '--input',
          compileFixture(outputQuestionTreeConfigPath),
          '--output',
          outputDiagramPath,
        ],
        { from: 'node' }
      );

      expect(fs.existsSync(outputDiagramPath)).to.be.true;
      const content = fs.readFileSync(outputDiagramPath, 'utf8');
      expect(content).to.contain('flowchart LR');
    });
  });

  describe('migrate-figshare-config', () => {
    function writeLegacyFigshareFixtures() {
      const figshareApiPath = path.join(tempRoot, 'figshareAPI.js');
      const figshareApiEnvPath = path.join(tempRoot, 'figshareAPIEnv.js');
      const figshareForMappingPath = path.join(tempRoot, 'figshareReDBoxFORMapping.js');

      fs.writeFileSync(
        figshareApiPath,
        `module.exports.figshareAPI = {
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
      paramMap: { status: 'queued' },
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
};`,
        'utf8'
      );

      fs.writeFileSync(
        figshareApiEnvPath,
        `module.exports.figshareAPIEnv = {
  overrideArtifacts: {
    APIToken: 'override-token',
    baseURL: 'https://override.api.figshare.com',
    frontEndURL: 'https://override.figshare.com'
  }
};`,
        'utf8'
      );

      fs.writeFileSync(
        figshareForMappingPath,
        `module.exports.figshareReDBoxFORMapping = {
  FORMapping: [
    { redboxCode: '0101', figshareCategoryId: 100 }
  ]
};`,
        'utf8'
      );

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
          'default',
        ],
        { from: 'node' }
      );

      const outputPath = path.join(outputDir, 'default.figsharePublishing.json');
      expect(fs.existsSync(outputPath)).to.equal(true);
      const migrated = JSON.parse(fs.readFileSync(outputPath, 'utf8'));

      expect(migrated.connection.baseUrl).to.equal('https://override.api.figshare.com');
      expect(migrated.connection.token).to.equal('override-token');
      expect(migrated.categories.mappingTable[0].figshareCategoryId).to.equal(100);
      expect(migrated.record.allFilesUploadedPath).to.equal('metadata.figshare_all_files_uploaded');
      expect(migrated.queue.publishAfterUploadDelay).to.equal('immediate');
      expect(migrated.queue.uploadedFilesCleanupDelay).to.equal('in 10 minutes');
      expect(migrated.workflow.transitionJob.username).to.equal('job-user');
      expect(migrated.testing.mode).to.equal('fixture');
      expect(migrated.migrationReport.unsupportedLegacyTemplates).to.deep.equal(['templates.customField']);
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
          outputDir,
        ],
        { from: 'node' }
      );

      const outputPath = path.join(outputDir, 'default.figsharePublishing.json');
      const migrated = JSON.parse(fs.readFileSync(outputPath, 'utf8'));
      expect(migrated.connection.baseUrl).to.equal('https://api.figshare.com');
      expect(migrated.categories.mappingTable).to.deep.equal([]);
    });

    it('should enable the migrated config when connection values come from figshareAPIEnv overrides', async () => {
      const program = buildProgram();
      const outputDir = path.join(tempRoot, 'figshare-output-overrides');
      const figshareApiPath = path.join(tempRoot, 'figshareAPI-overrides.js');
      const figshareApiEnvPath = path.join(tempRoot, 'figshareAPIEnv-overrides.js');

      fs.writeFileSync(
        figshareApiPath,
        `module.exports.figshareAPI = {
  APIToken: '',
  baseURL: '',
  frontEndURL: '',
  mapping: {}
};`,
        'utf8'
      );

      fs.writeFileSync(
        figshareApiEnvPath,
        `module.exports.figshareAPIEnv = {
  overrideArtifacts: {
    APIToken: 'override-token',
    baseURL: 'https://override.api.figshare.com',
    frontEndURL: 'https://override.figshare.com'
  }
};`,
        'utf8'
      );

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
          outputDir,
        ],
        { from: 'node' }
      );

      const outputPath = path.join(outputDir, 'default.figsharePublishing.json');
      const migrated = JSON.parse(fs.readFileSync(outputPath, 'utf8'));
      expect(migrated.enabled).to.equal(true);
      expect(migrated.connection.baseUrl).to.equal('https://override.api.figshare.com');
    });
  });
});
