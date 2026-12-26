import type { Command } from 'commander';
import type { PlanOptions } from '../hook-migration/plan';
import { publish } from '../hook-migration/files';

// Core imports can log after the command resolves. Keep the original writer
// for the result alone and route diagnostics to stderr until the CLI exits.
function resultWriter(json?: boolean) {
  const write = process.stdout.write.bind(process.stdout);
  if (json) process.stdout.write = process.stderr.write.bind(process.stderr);
  return write;
}

export function registerHookMigration(program: Command) {
  const migration = program.command('migrate-hook').description('Plan, apply and verify a static v4 hook migration');
  migration
    .command('plan')
    .description('Discover contributions without executing hook code')
    .requiredOption('--from <path>', 'Legacy hook')
    .requiredOption('--to <path>', 'Standard v5 scaffold')
    .requiredOption('--out <path>', 'Private review directory')
    .option('--decisions <path>', 'Reviewed decisions JSON')
    .option('--v4-base <path>', 'Matching legacy portal checkout')
    .option('--v4-base-version <version>', 'Explicit portal release for an untagged snapshot')
    .option('--live-inventory <path>', 'Private mongosh inventory JSON')
    .option('--env-names <path>', 'Whitespace-separated sails_* names only')
    .option('--json', 'Print the plan as JSON')
    .action((options: PlanOptions & { json?: boolean }) => {
      const write = resultWriter(options.json);
      try {
        const { planMigration }: typeof import('../hook-migration/plan') = require('../hook-migration/plan');
        const result = planMigration(options);
        if (!program.opts().dryRun) publish(result.plan.out, result.reports);
        write(options.json ? result.reports['plan.json'] : result.markdown);
      } catch (error) {
        console.error(error instanceof Error ? error.message : 'Planning failed');
        process.exitCode = 1;
      }
    });
  migration.command('cutover')
    .description('Check private rehearsal evidence and print the cutover runbook')
    .requiredOption('--plan <path>', 'Reviewed plan.json')
    .option('--evidence <path>', 'Ordered rehearsal log JSON')
    .option('--record-scenarios <file>', 'Same reviewed scenarios used for verification')
    .action(({ plan, evidence, recordScenarios }) => {
      try {
        const { cutover }: typeof import('../hook-migration/cutover') = require('../hook-migration/cutover');
        const report = cutover(plan, evidence, !!program.opts().dryRun, recordScenarios);
        process.stdout.write(report.markdown);
        if (!report.ready) process.exitCode = 2;
      } catch {
        console.error('Cutover blocked. Check plan freshness, evidence and edited report destinations.');
        process.exitCode = 2;
      }
    });
  for (const operation of ['apply', 'verify']) {
    const command = migration
      .command(operation)
      .description(
        operation === 'apply'
          ? 'Stage and publish reviewed configuration, forms, code, templates, assets and seeds'
          : 'Check registrations, renderers, branding, translations, seeds, secrets and packed files'
      );
    if (operation === 'verify')
      command
        .option('--records <dir>', 'Check private records and deleted snapshots against reviewed transforms')
        .option('--diagnostic-shadow', 'Report shadow rejection counts only (requires --integration --records, exits 2)')
        .option('--record-scenarios <file>', 'Role and transition probes (default review/record-scenarios.json)')
        .option('--integration', 'Run the generated disposable Docker Compose integration suite');
    command
      .requiredOption('--plan <path>', 'Private plan.json from migrate-hook plan')
      .option(
        '--only <groups...>',
        'Select config or presentation (includes its config dependencies and all hook resources)'
      )
      .option('--json', 'Print machine-readable check status')
      .action(
        async (options: { plan: string; only?: string[]; json?: boolean; integration?: boolean; records?: string; recordScenarios?: string; diagnosticShadow?: boolean }) => {
          const write = resultWriter(options.json);
          const { Blocked }: typeof import('../hook-migration/convert') = require('../hook-migration/convert');
          const dryRun = !!program.opts().dryRun;
          const result = {
            operation,
            applied: [] as string[],
            changes: [] as string[],
            issues: [] as string[],
            hook: 'untested',
            runtime: 'untested',
            code: 'untested',
            presentation: 'untested',
            data: 'untested',
            shapes: '',
            readiness: 'untested',
            next: '',
          };
          // Core visitors can print legacy values. Keep them out of CI output and private reports.
          const original = { ...console };
          try {
            for (const level of ['log', 'warn', 'debug', 'info', 'error'] as const) console[level] = () => {};
            if (options.only?.some(name => !['config', 'presentation'].includes(name)))
              throw new Blocked('Unsupported group. Available groups are config and presentation.');
            const scope = options.only?.includes('presentation') ? 'presentation' : !!options.only;
            const suffix = scope ? ' --only ' + (scope === true ? 'config' : scope) : '';
            if (operation === 'apply') {
              const { apply }: typeof import('../hook-migration/apply') = require('../hook-migration/apply');
              result.changes = await apply(options.plan, scope, dryRun);
              if (!dryRun) result.applied.push('config', ...(scope === 'presentation' ? ['presentation'] : []));
              result.next =
                'redbox-dev-tools migrate-hook ' +
                (dryRun ? 'apply' : 'verify') +
                ' --plan ' +
                JSON.stringify(options.plan) +
                suffix;
            } else {
              if (dryRun) throw new Error('verify does not support --dry-run');
              const { verify }: typeof import('../hook-migration/verify') = require('../hook-migration/verify');
              if ((options.recordScenarios || options.diagnosticShadow) && !(options.records && options.integration)) throw Error('Use --record-scenarios or --diagnostic-shadow with --integration --records');
              const evidence = await verify(options.plan, scope, !!options.integration, options.records, options.recordScenarios, options.diagnosticShadow);
              result.shapes = evidence.name;
              if (!scope && !options.diagnosticShadow) Object.assign(result, { receipt: {
                publicationHash: evidence.publicationHash, planHash: evidence.planHash, destinationHash: evidence.destinationHash,
                scenarioHash: evidence.scenarioHash ?? null, decisionHash: evidence.decisionHash,
                dashboardHash: evidence.dashboardHash, indexHash: evidence.indexHash,
                verifiedAt: new Date().toISOString(), hook: true,
                data: !!options.records && !!options.integration && evidence.runtimeChecked && !evidence.blocked,
              } });
              if (evidence.live) {
                result.readiness = 'blocked pending restored portal checks';
                result.issues.push(...evidence.live.issues, ...evidence.live.portal.blockers);
                Object.assign(result, { portal: evidence.live.portal });
                process.exitCode = 2;
              }
              if (options.records) {
                result.data = evidence.blocked ? 'blocked' : 'offline checks passed';
                Object.assign(result, {
                  structural: evidence.structural,
                  business: evidence.business,
                  unresolved: evidence.unresolved,
                  malformed: evidence.malformed,
                  unmapped: evidence.unmapped,
                  missingProbes: evidence.missingProbes,
                });
                if (evidence.shadow) {
                  process.exitCode = 2;
                  result.runtime = 'shadow diagnostics only';
                  result.issues.push('ENFORCE_REQUIRED');
                  Object.assign(result, { shadow: evidence.shadow });
                } else if (evidence.blocked || (options.integration && !evidence.runtimeChecked)) {
                  process.exitCode = 2;
                  if (evidence.blocked) result.issues.push('RECORD_REVIEW');
                  if (options.integration) result.issues.push('RUNTIME_RECORD_VALIDATION_UNTESTED');
                } else if (options.integration) {
                  result.runtime = 'enforced record checks passed';
                  result.data = 'sample round trips passed';
                }
              }
              result.hook = 'verified (config)';
              result.code = 'registration checks passed';
              result.presentation = scope === true ? 'partial (config scope)' : 'offline checks passed';
              if (options.integration && !options.records) result.runtime = 'registration tests passed';
              else if (!options.records)
                result.next =
                  'redbox-dev-tools migrate-hook verify --plan ' +
                  JSON.stringify(options.plan) +
                  ' --integration' +
                  suffix;
            }
          } catch (error) {
            process.exitCode = error instanceof Blocked ? 2 : 1;
            result.issues = error instanceof Error ? error.message.split('\n') : ['Migration failed'];
            if (operation === 'verify') result.hook = 'failed';
          } finally {
            Object.assign(console, original);
          }
          write(
            options.json
              ? JSON.stringify(result) + '\n'
              : Object.entries(result)
                  .map(
                    ([key, value]) =>
                      key +
                      ' ' +
                      (Array.isArray(value) && key !== 'shadow'
                        ? value.join('\n')
                        : typeof value === 'object'
                          ? JSON.stringify(value)
                          : value)
                  )
                  .join('\n') + '\n'
          );
        }
      );
  }
}
