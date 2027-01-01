import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);

const { expect } = require('chai');
const path = require('path');
const fs = require('fs');
const os = require('os');
const migrationGeneratorModule = require('../../src/generators/migration');

describe('MigrationGenerator', () => {
  let tempRoot: string;

  beforeEach(() => {
    tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'redbox-test-'));
  });

  afterEach(() => {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  });

  it('generates a timestamped TypeScript extension migration', async () => {
    const generator = new migrationGeneratorModule.MigrationGenerator({
      description: 'Backfill dataset label',
      root: tempRoot,
      now: new Date(Date.UTC(2026, 5, 8, 10, 0, 0)),
    });

    await generator.generate();

    const migrationPath = path.join(tempRoot, 'src', 'migrations', '20260608T100000-backfill-dataset-label.ts');
    expect(generator.migrationName).to.equal('20260608T100000-backfill-dataset-label');
    expect(generator.migrationPath).to.equal(migrationPath);
    expect(fs.existsSync(migrationPath)).to.be.true;

    const content = fs.readFileSync(migrationPath, 'utf-8');
    expect(content).to.contain("name: '20260608T100000-backfill-dataset-label'");
    expect(content).to.contain("import type { ExtensionWork } from '@researchdatabox/redbox-core/extensions';");
    expect(content).to.contain('export const migration = {');
    expect(content).to.contain('satisfies ExtensionWork;');
    expect(content).to.contain('async run()');
    expect(content).to.contain('registerRedboxExtension()');
    expect(fs.existsSync(path.join(tempRoot, 'api'))).to.be.false;

    const ts = require('typescript');
    const { outputText } = ts.transpileModule(content, {
      compilerOptions: { module: ts.ModuleKind.CommonJS },
    });
    const compiledPath = migrationPath.replace(/\.ts$/, '.cjs');
    fs.writeFileSync(compiledPath, outputText);
    const { migration } = require(compiledPath);
    expect(migration.name).to.equal('20260608T100000-backfill-dataset-label');
    expect(migration.run).to.be.a('function');
    await migration.run().then(
      () => expect.fail('an unfinished migration must fail before it is recorded'),
      (error: Error) => expect(error.message).to.equal(`Migration ${migration.name} is not implemented yet`)
    );
  });

  it('should respect dry-run option', async () => {
    const generator = new migrationGeneratorModule.MigrationGenerator({
      description: 'dry run migration',
      dryRun: true,
      root: tempRoot,
    });

    await generator.generate();

    expect(fs.readdirSync(tempRoot)).to.deep.equal([]);
  });

  it('should reject descriptions that produce an empty slug', async () => {
    const generator = new migrationGeneratorModule.MigrationGenerator({
      description: '!!!',
      root: tempRoot,
    });

    let caught: Error | undefined;
    try {
      await generator.generate();
    } catch (error) {
      caught = error as Error;
    }

    expect(caught).to.exist;
    expect(caught!.message).to.contain('Cannot derive a migration name');
  });
});
