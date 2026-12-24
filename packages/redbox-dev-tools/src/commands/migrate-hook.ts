import type { Command } from 'commander';
import type { PlanOptions } from '../hook-migration/plan';
import { publish } from '../hook-migration/files';

export function registerHookMigration(program: Command) {
  program.command('migrate-hook').description('Review a v4 hook migration')
    .command('plan').description('Discover contributions without executing hook code')
    .requiredOption('--from <path>', 'Legacy hook')
    .requiredOption('--to <path>', 'Standard v5 scaffold')
    .requiredOption('--out <path>', 'Private review directory')
    .option('--decisions <path>', 'Reviewed decisions JSON')
    .option('--v4-base <path>', 'Matching legacy portal checkout')
    .option('--v4-base-version <version>', 'Explicit portal release for an untagged snapshot')
    .option('--env-names <path>', 'Whitespace-separated sails_* names only')
    .option('--json', 'Print the plan as JSON')
    .action((options: PlanOptions & { json?: boolean }) => {
      try {
        const { planMigration }: typeof import('../hook-migration/plan') = require('../hook-migration/plan');
        const result = planMigration(options);
        if (!program.opts().dryRun) publish(result.plan.out, result.reports);
        process.stdout.write(options.json ? result.reports['plan.json'] : result.markdown);
      } catch (error) {
        console.error(error instanceof Error ? error.message : 'Planning failed');
        process.exitCode = 1;
      }
    });
}
