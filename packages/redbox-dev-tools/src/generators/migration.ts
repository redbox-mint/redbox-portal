import * as path from 'path';
import { Generator, GeneratorOptions } from '../utils/generator.js';

export interface MigrationGeneratorOptions extends GeneratorOptions {
  description: string;
  /** Override the clock, used by tests for deterministic file names. */
  now?: Date;
}

function slugify(description: string): string {
  return description
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

function formatTimestamp(now: Date): string {
  const pad = (value: number) => String(value).padStart(2, '0');
  return (
    `${now.getUTCFullYear()}${pad(now.getUTCMonth() + 1)}${pad(now.getUTCDate())}` +
    `T${pad(now.getUTCHours())}${pad(now.getUTCMinutes())}${pad(now.getUTCSeconds())}`
  );
}

export class MigrationGenerator extends Generator {
  private description: string;
  private now: Date;

  public migrationName = '';
  public migrationPath = '';

  constructor(options: MigrationGeneratorOptions) {
    super(options);
    this.description = options.description;
    this.now = options.now ?? new Date();
  }

  public async generate(): Promise<void> {
    const slug = slugify(this.description);
    if (!slug) {
      throw new Error(
        `Cannot derive a migration name from description "${this.description}". Use letters, numbers, and hyphens.`
      );
    }

    this.migrationName = `${formatTimestamp(this.now)}-${slug}`;
    this.migrationPath = path.join(this.root, 'src', 'migrations', `${this.migrationName}.ts`);

    this.writeFile(this.migrationPath, this.generateMigrationContent(slug));
  }

  private generateMigrationContent(slug: string): string {
    return `import type { ExtensionWork } from '@researchdatabox/redbox-core/extensions';

/**
 * Data migration: ${slug}
 *
 * Include this operation in the migrations returned by registerRedboxExtension().
 * Migrations MUST be idempotent: if the process crashes after run() completes
 * but before the run is logged, the migration runs again on the next initialization.
 * See the Data Migrations wiki page for the full contract.
 */
export const migration = {
  name: '${this.migrationName}',

  async run() {
    // TODO: implement the forward data transformation.
    // Use core repository operations after persistence initialization.
    throw new Error('Migration ${this.migrationName} is not implemented yet');
  },
} satisfies ExtensionWork;
`;
  }
}
