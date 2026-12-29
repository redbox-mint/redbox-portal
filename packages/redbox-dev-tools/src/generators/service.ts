import * as path from 'path';
import { Project, QuoteKind } from 'ts-morph';
import { Generator, GeneratorOptions } from '../utils/generator';
import { RedboxPaths } from '../utils/paths';
import { updateServiceIndex } from '../utils/config-helper';

export interface ServiceGeneratorOptions extends GeneratorOptions {
  name: string;
  methods?: string[];
  paths: RedboxPaths;
}

export class ServiceGenerator extends Generator {
  private name: string;
  private methods: string[];
  private paths: RedboxPaths;
  private project: Project;

  constructor(options: ServiceGeneratorOptions) {
    super(options);
    this.name = options.name;
    this.methods = options.methods || [];
    this.paths = options.paths;
    this.project = new Project({
      manipulationSettings: {
        quoteKind: QuoteKind.Single,
      },
    });
  }

  public async generate(): Promise<void> {
    const serviceName = this.name.endsWith('Service') ? this.name : `${this.name}Service`;
    const className = this.name.endsWith('Service')
      ? this.name.replace(/Service$/, '')
      : this.name;

    if (![serviceName, ...this.methods].every(name => /^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) ||
        this.methods.some(name => ['initialize', 'close', 'constructor'].includes(name)))
      throw new Error('Invalid service identifier or reserved lifecycle method.');
    const serviceDir = path.join(this.paths.coreTypes, 'src', 'services');
    const servicePath = path.join(serviceDir, `${serviceName}.ts`);

    const content = this.generateServiceContent(className, serviceName);
    this.writeFile(servicePath, content);

    if (!this.dryRun) {
      await updateServiceIndex({
        project: this.project,
        paths: this.paths,
        root: this.root,
        serviceName: serviceName,
        className: className,
        dryRun: this.dryRun
      });
    }
  }

  private generateServiceContent(className: string, serviceName: string): string {
    const methods = this.methods.map(method => `
  public async ${method}(..._args: unknown[]): Promise<Record<string, unknown>> {
    return { message: 'Method ${method} in ${serviceName}' };
  }`).join('\n');
    return `import type { ApplicationModule } from '@researchdatabox/redbox-core/application';

export class ${className}Service implements ApplicationModule {
  async initialize(): Promise<void> {}
  async close(): Promise<void> {}
${methods}
}

export const registration = { name: '${serviceName}', create: () => new ${className}Service() };
`;
  }
}
