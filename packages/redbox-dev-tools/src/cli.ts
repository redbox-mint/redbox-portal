import { createRequire } from 'node:module';
import { spawnSync } from 'child_process';
import { isPublicExtensionEntry } from '@researchdatabox/redbox-core/extensions';
import { Command } from 'commander';
import * as fs from 'fs';
import * as path from 'path';
import { resolvePaths } from './utils/paths.js';
import { generateHookArchetype } from './templates/hook-archetype.js';
import {
  registerClientFormConfigCommand,
  registerMigrateDataClassificationCommand,
  registerMigrateFigshareConfigCommand,
  registerMigrateFormConfigCommand,
  registerQuestionTreeDiagramCommand,
} from './commands/form-config.js';
import { generateCompletionScript } from './completion/index.js';
import { parseLanguageDefaults, parseNavMappings, parseRoutes } from './cli-parsers.js';
import { registerSyncTranslationCommand } from './commands/sync-translation.js';
import { findRetiredFrameworkDependencies, findRetiredViewApis, hasRuntimeExtensionExport } from './utils/v6-checks.js';

const require = createRequire(import.meta.url);

const program = new Command();
const packageJson = readPackageJson(path.resolve(import.meta.dirname, '..', 'package.json')) as { version?: string };
// List of dependencies that are common in our legacy hooks but should not be in modern hook packages as they are supplied by redbox-core
const forbiddenHookDeps = ['axios', 'rxjs', 'lodash', 'mocha', 'chai', 'ts-node', 'typescript'];
const allowedSharedHookDeps: Record<'dependencies' | 'devDependencies' | 'peerDependencies', Set<string>> = {
  dependencies: new Set<string>(),
  devDependencies: new Set(['@researchdatabox/redbox-core', '@researchdatabox/redbox-dev-tools']),
  peerDependencies: new Set(['@researchdatabox/redbox-core']),
};

function readPackageJson(pkgPath: string): any {
  return JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
}

function writePackageJson(pkgPath: string, pkg: any): void {
  fs.writeFileSync(pkgPath, JSON.stringify(pkg, null, 2) + '\n');
}

function isForbiddenSharedHookDep(section: keyof typeof allowedSharedHookDeps, depName: string): boolean {
  if (!depName.startsWith('@researchdatabox/')) {
    return false;
  }

  return !allowedSharedHookDeps[section].has(depName);
}

function migrateHookDependencyContract(pkg: any): any {
  const nextPkg = { ...pkg };
  nextPkg.dependencies = { ...(pkg.dependencies ?? {}) };
  nextPkg.devDependencies = { ...(pkg.devDependencies ?? {}) };
  nextPkg.peerDependencies = { ...(pkg.peerDependencies ?? {}) };

  for (const section of Object.keys(allowedSharedHookDeps) as Array<keyof typeof allowedSharedHookDeps>) {
    for (const depName of Object.keys(nextPkg[section] ?? {})) {
      if (isForbiddenSharedHookDep(section, depName)) {
        delete nextPkg[section][depName];
      }
    }
  }

  for (const depName of forbiddenHookDeps) {
    delete nextPkg.dependencies[depName];
    // The v6 scaffold builds with its explicitly pinned local compiler.
    if (depName !== 'typescript') delete nextPkg.devDependencies[depName];
    delete nextPkg.peerDependencies[depName];
  }

  const exactOrInstalled = (version: unknown, installed: string): string =>
    typeof version === 'string' && /^(?:\d+\.\d+\.\d+(?:-[\w.-]+)?$|file:|workspace:)/.test(version)
      ? version
      : installed;
  const coreVersion = readPackageJson(require.resolve('@researchdatabox/redbox-core/package.json')).version;
  if (nextPkg.devDependencies.typescript != null)
    nextPkg.devDependencies.typescript = exactOrInstalled(
      nextPkg.devDependencies.typescript,
      readPackageJson(require.resolve('typescript/package.json')).version
    );
  nextPkg.peerDependencies['@researchdatabox/redbox-core'] = exactOrInstalled(
    nextPkg.peerDependencies['@researchdatabox/redbox-core'],
    coreVersion
  );
  nextPkg.devDependencies['@researchdatabox/redbox-core'] = exactOrInstalled(
    nextPkg.devDependencies['@researchdatabox/redbox-core'],
    coreVersion
  );
  nextPkg.devDependencies['@researchdatabox/redbox-dev-tools'] = exactOrInstalled(
    nextPkg.devDependencies['@researchdatabox/redbox-dev-tools'],
    packageJson.version!
  );

  return nextPkg;
}

function findForbiddenHookDeps(pkg: any): string[] {
  const sections = ['dependencies', 'devDependencies', 'peerDependencies'] as const;
  const findings: string[] = [];

  for (const section of sections) {
    const deps = pkg[section] ?? {};

    for (const depName of Object.keys(deps)) {
      if (!/^(?:\d+\.\d+\.\d+(?:-[\w.-]+)?$|file:|workspace:)/.test(deps[depName]))
        findings.push(`${section}.${depName}: exact version required`);
      if (isForbiddenSharedHookDep(section, depName)) {
        findings.push(`${section}.${depName}`);
      }
    }

    for (const depName of forbiddenHookDeps) {
      if (section === 'devDependencies' && depName === 'typescript') continue;
      if (deps[depName] != null) {
        findings.push(`${section}.${depName}`);
      }
    }
  }

  return findings;
}

program
  .name('redbox-dev-tools')
  .description('CLI for ReDBox hook development and code generation')
  .version(packageJson.version ?? '0.0.0')
  .option('--root <path>', 'ReDBox repo root directory (required for generators)')
  .option('--core-types-root <path>', 'Override core-types package root')
  .option('--angular-root <path>', 'Override angular projects root')
  .option('--dry-run', 'Print intended changes without writing files', false);

function resolveSkillsDir(): string {
  return path.resolve(import.meta.dirname, '..', 'skills');
}

program
  .command('completion <shell>')
  .description('Output shell completion script for bash, zsh, fish, or powershell')
  .action((shell: string) => {
    const normalized = shell.toLowerCase();
    try {
      const script = generateCompletionScript(normalized);
      process.stdout.write(script);
    } catch (error: any) {
      console.error(`\n❌ Error: ${error.message}\n`);
      process.exit(1);
    }
  });

registerMigrateFormConfigCommand(program);
registerMigrateDataClassificationCommand(program);
registerMigrateFigshareConfigCommand(program);
registerClientFormConfigCommand(program);
registerQuestionTreeDiagramCommand(program);
registerSyncTranslationCommand(program);

program
  .command('init [name]')
  .description('Initialize a ReDBox v6 extension project')
  .option('--template <template>', 'Archetype template: v6', 'v6')
  .option('--description <description>', 'Project description')
  .option('--force', 'Overwrite existing archetype files', false)
  .action((name: string | undefined, options: { template: string; description?: string; force?: boolean }) => {
    if (options.template !== 'v6') {
      console.error(`❌ Unsupported template: ${options.template}. Supported template: v6`);
      process.exit(1);
    }

    const cwd = process.cwd();
    const packageName = name || path.basename(cwd);

    console.log(`🚀 Initializing ReDBox hook archetype for ${packageName}...\n`);

    const result = generateHookArchetype({
      cwd,
      packageName,
      description: options.description,
      force: options.force,
      templateName: options.template,
    });

    for (const createdPath of result.created) {
      console.log(`✅ Created ${createdPath}`);
    }

    for (const skippedPath of result.skipped) {
      console.log(`ℹ️  Skipped existing ${skippedPath}`);
    }

    console.log('\n✨ Archetype ready!\n');
    console.log('Next steps:');
    console.log('  1. Install dependencies with the matching v6 core; follow README.md');
    console.log('  2. Compile TypeScript: npm run build');
    console.log('  3. Bind concrete factory inputs in your application; see README.md\n');
  });

program
  .command('check')
  .description('Validate that a hook uses the shared Redbox dependency contract')
  .option('--v6', 'Also check neutral v6 metadata, runtime exports and retired APIs in views/')
  .action((options: { v6?: boolean }) => {
    const packageJsonPath = path.join(process.cwd(), 'package.json');
    if (!fs.existsSync(packageJsonPath)) {
      console.error('❌ package.json not found in the current directory.');
      process.exit(1);
    }

    const pkg = readPackageJson(packageJsonPath);
    const findings = findForbiddenHookDeps(pkg);
    if (options.v6 || pkg.redbox?.extension != null) {
      findings.push(...findRetiredFrameworkDependencies(pkg));
      if (pkg.sails != null) findings.push('sails: remove legacy hook discovery metadata');
      const entry = pkg.redbox?.extension;
      if (!isPublicExtensionEntry(entry)) findings.push('redbox.extension: declare a public v6 extension subpath');
      else if (!hasRuntimeExtensionExport(pkg.exports, entry))
        findings.push('exports: expose the declared redbox.extension subpath with a runtime target');
      findings.push(...findRetiredViewApis(process.cwd()));
    }

    if (findings.length === 0) {
      console.log('✅ Hook dependency contract looks good.');
      return;
    }

    console.error('❌ Hook dependency contract violations found:');
    for (const finding of findings) {
      console.error(`  - ${finding}`);
    }
    console.error(
      'Shared runtime dependencies should come from @researchdatabox/redbox-core, and shared toolchain dependencies should come from @researchdatabox/redbox-dev-tools.'
    );
    process.exit(1);
  });

program
  .command('migrate-hook-dependencies')
  .description('Rewrite the current hook package.json to the minimal shared dependency contract')
  .action(() => {
    const packageJsonPath = path.join(process.cwd(), 'package.json');
    if (!fs.existsSync(packageJsonPath)) {
      console.error('❌ package.json not found in the current directory.');
      process.exit(1);
    }

    const pkg = readPackageJson(packageJsonPath);
    const migratedPkg = migrateHookDependencyContract(pkg);
    writePackageJson(packageJsonPath, migratedPkg);
    console.log('✅ Updated package.json to use the minimal shared hook dependency contract.');
  });

const generate = program.command('generate').alias('g').description('Generate code components');

generate
  .command('controller <name>')
  .description('Generate a new ReDBox controller')
  .option('--actions <actions>', 'Comma-separated list of actions', val => val.split(','))
  .option('--webservice', 'Generate as a webservice controller', false)
  .option('--class-name <className>', 'Override controller class name (defaults to name without Controller suffix)')
  .option('--route <route>', 'Single route (deprecated, use --routes)')
  .option(
    '--routes <routes>',
    'Action-to-route mappings: action:verb:path[:role1:role2],... (e.g., list:get:/api/items:Admin:Researcher,delete:delete:/api/items/:id:Admin)',
    parseRoutes
  )
  .option(
    '--nav <nav>',
    'Navigation mappings: action:type[:containerId]:labelKey[:itemId],... (e.g., list:menu:plan:create-rdmp:plan-create)',
    parseNavMappings
  )
  .option(
    '--lang <lang>',
    'Language defaults: key=value[:lang],... (e.g., menu-custom=Custom menu:en)',
    parseLanguageDefaults
  )
  .option('--auth <roles>', 'Default roles for auth rules (can be overridden per-route)', val => val.split(','))
  .option('--public', 'Explicitly allow unauthenticated access (default: protected)')
  .action(async (name, options) => {
    try {
      const globalOptions = program.opts();
      const paths = resolvePaths(globalOptions);

      const { ControllerGenerator } = await import('./generators/controller.js');
      const generator = new ControllerGenerator({
        name,
        actions: options.actions,
        webservice: options.webservice,
        route: options.route,
        routes: options.routes,
        auth: options.auth,
        public: options.public,
        navigation: options.nav,
        languageDefaults: options.lang,
        className: options.className,
        dryRun: globalOptions.dryRun,
        root: paths.root,
        paths,
      });

      console.log(`\n🛠️  Generating controller: ${name}...\n`);
      await generator.generate();
      console.log('\n✅ Done!\n');
    } catch (error: any) {
      console.error(`\n❌ Error: ${error.message}\n`);
      process.exit(1);
    }
  });

generate
  .command('service <name>')
  .description('Generate a new ReDBox service')
  .option('--methods <methods>', 'Comma-separated list of methods', val => val.split(','))
  .action(async (name, options) => {
    try {
      const globalOptions = program.opts();
      const paths = resolvePaths(globalOptions);

      const { ServiceGenerator } = await import('./generators/service.js');
      const generator = new ServiceGenerator({
        name,
        methods: options.methods,
        dryRun: globalOptions.dryRun,
        root: paths.root,
        paths,
      });

      console.log(`\n🛠️  Generating service: ${name}...\n`);
      await generator.generate();
      console.log('\n✅ Done!\n');
    } catch (error: any) {
      console.error(`\n❌ Error: ${error.message}\n`);
      process.exit(1);
    }
  });

generate
  .command('method')
  .description('Add a method to an existing controller or service')
  .requiredOption('--file <path>', 'Path to existing controller or service file')
  .requiredOption('--method <name>', 'Method name to add')
  .option('--route <route>', 'Route path (for controllers)')
  .option('--http <verb>', 'HTTP verb (GET, POST, etc.)')
  .option('--auth <roles>', 'Comma-separated list of roles', val => val.split(','))
  .option('--public', 'Explicitly allow unauthenticated access (default: protected)')
  .option(
    '--nav <nav>',
    'Navigation mappings: type[:containerId]:labelKey[:itemId],... (e.g., menu:plan:create-rdmp:plan-create)',
    parseNavMappings
  )
  .option(
    '--lang <lang>',
    'Language defaults: key=value[:lang],... (e.g., menu-custom=Custom menu:en)',
    parseLanguageDefaults
  )
  .action(async options => {
    try {
      const globalOptions = program.opts();
      const paths = resolvePaths(globalOptions);

      const { AddMethodGenerator } = await import('./generators/add-method.js');
      const generator = new AddMethodGenerator({
        file: options.file,
        method: options.method,
        route: options.route,
        http: options.http,
        auth: options.auth,
        public: options.public,
        navigation: options.nav,
        languageDefaults: options.lang,
        dryRun: globalOptions.dryRun,
        root: paths.root,
        paths,
      });

      console.log(`\n🛠️  Adding method ${options.method} to ${options.file}...\n`);
      await generator.generate();
      console.log('\n✅ Done!\n');
    } catch (error: any) {
      console.error(`\n❌ Error: ${error.message}\n`);
      process.exit(1);
    }
  });

generate
  .command('angular-app <name>')
  .description('Scaffold a new Angular app for embedded EJS usage')
  .requiredOption('--ejs-view <view>', 'EJS view name')
  .option('--auth <roles>', 'Comma-separated list of roles', val => val.split(','))
  .action(async (name, options) => {
    try {
      const globalOptions = program.opts();
      const paths = resolvePaths(globalOptions);

      const { AngularAppGenerator } = await import('./generators/angular-app.js');
      const generator = new AngularAppGenerator({
        name,
        ejsView: options.ejsView,
        auth: options.auth,
        dryRun: globalOptions.dryRun,
        root: paths.root,
        paths,
      });

      console.log(`\n🛠️  Generating Angular app: ${name}...\n`);
      await generator.generate();
      console.log('\n✅ Done!\n');
    } catch (error: any) {
      console.error(`\n❌ Error: ${error.message}\n`);
      process.exit(1);
    }
  });

generate
  .command('angular-service <name>')
  .description('Generate a new Angular service extending HttpClientService')
  .requiredOption('--app <app>', 'Target Angular app name')
  .option('--methods <methods>', 'Comma-separated list of methods', val => val.split(','))
  .action(async (name, options) => {
    try {
      const globalOptions = program.opts();
      const paths = resolvePaths(globalOptions);

      const { AngularServiceGenerator } = await import('./generators/angular-service.js');
      const generator = new AngularServiceGenerator({
        name,
        app: options.app,
        methods: options.methods,
        dryRun: globalOptions.dryRun,
        root: paths.root,
        paths,
      });

      console.log(`\n🛠️  Generating Angular service: ${name} for app ${options.app}...\n`);
      await generator.generate();
      console.log('\n✅ Done!\n');
    } catch (error: any) {
      console.error(`\n❌ Error: ${error.message}\n`);
      process.exit(1);
    }
  });

generate
  .command('form-component <name>')
  .description('Generate scaffold for a new form component across Angular and sails-ng-common')
  .option('--app <app>', 'Target Angular app name', 'form')
  .option('--with-service', 'Also generate a companion Angular HttpClient service', false)
  .action(async (name, options) => {
    try {
      const globalOptions = program.opts();
      const paths = resolvePaths(globalOptions);

      const { FormComponentGenerator } = await import('./generators/form-component.js');
      const generator = new FormComponentGenerator({
        name,
        app: options.app,
        withService: options.withService,
        dryRun: globalOptions.dryRun,
        root: paths.root,
        paths,
      });

      console.log(`\n🛠️  Generating form component scaffold: ${name}...\n`);
      await generator.generate();
      console.log('\n✅ Done!\n');
    } catch (error: any) {
      console.error(`\n❌ Error: ${error.message}\n`);
      process.exit(1);
    }
  });

generate
  .command('migration <description>')
  .description('Generate a TypeScript data migration for a v6 extension in src/migrations/')
  .action(async (description: string) => {
    try {
      const globalOptions = program.opts();
      const paths = resolvePaths(globalOptions);

      const { MigrationGenerator } = await import('./generators/migration.js');
      const generator = new MigrationGenerator({
        description,
        dryRun: globalOptions.dryRun,
        root: paths.root,
      });

      console.log(`\n🛠️  Generating data migration: ${description}...\n`);
      await generator.generate();
      const binding = `migration${generator.migrationName.replace(/-/g, '_')}`;
      console.log(`\nImplement idempotent run() in ${path.relative(paths.root, generator.migrationPath)}.`);
      console.log('Add these lines to the public extension entry point (src/index.ts in the v6 scaffold).');
      console.log(`  import { migration as ${binding} } from './migrations/${generator.migrationName}.js';`);
      console.log(`  export { ${binding} };`);
      console.log(`  Add ${binding} to the migrations array returned by registerRedboxExtension().`);
      console.log(`In the deployment, import ${binding} from the installed hook.`);
      console.log(
        'Add its binding by name to the existing createPortalFastifyApplication bindings.work callback. ' +
          'See the Data Migrations wiki page.'
      );
      console.log('Verify startup records the migration name in the migration ledger.\n');
    } catch (error: any) {
      console.error(`\n❌ Error: ${error.message}\n`);
      process.exit(1);
    }
  });

generate
  .command('form-field <name>')
  .description('Generate a new form field DSL configuration')
  .requiredOption('--type <type>', 'Record type')
  .action(async (name, options) => {
    try {
      const globalOptions = program.opts();
      const paths = resolvePaths(globalOptions);

      const { FormFieldGenerator } = await import('./generators/form-field.js');
      const generator = new FormFieldGenerator({
        name,
        type: options.type,
        dryRun: globalOptions.dryRun,
        root: paths.root,
      });

      console.log(`\n🛠️  Generating form field config: ${name}...\n`);
      await generator.generate();
      console.log('\n✅ Done!\n');
    } catch (error: any) {
      console.error(`\n❌ Error: ${error.message}\n`);
      process.exit(1);
    }
  });

program
  .command('install-skills')
  .alias('skills')
  .description('Install bundled agent skills using the vercel-labs skills CLI')
  .allowUnknownOption(true)
  .allowExcessArguments(true)
  .action(() => {
    const skillsDir = resolveSkillsDir();
    if (!fs.existsSync(skillsDir)) {
      console.error(`Skills directory not found: ${skillsDir}`);
      process.exit(1);
    }

    const rawArgs = process.argv.slice(2);
    const cmdIndex = rawArgs.findIndex(arg => arg === 'install-skills' || arg === 'skills');
    const forwardedArgs = cmdIndex === -1 ? [] : rawArgs.slice(cmdIndex + 1);
    const result = spawnSync('npx', ['skills', 'add', skillsDir, ...forwardedArgs], {
      stdio: 'inherit',
      shell: process.platform === 'win32',
    });

    if (result.error) {
      console.error('Failed to run npx skills:', result.error.message);
      process.exit(1);
    }

    process.exit(result.status === null ? 1 : result.status);
  });

generate
  .command('model <name>')
  .description('Explain migration from retired model generators')
  .allowUnknownOption()
  .action(() => {
    console.error(
      'Model generation has been removed. Add declared Prisma fields and service/repository operations; see Persistence-Migration.md.'
    );
    process.exitCode = 1;
  });

program.parse();
