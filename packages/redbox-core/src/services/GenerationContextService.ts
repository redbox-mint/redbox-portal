import type { GenerationOwner } from './generation/require-service';
import { questionDefaults } from './generation/launch';
import { validateAnswers } from './generation/validateAnswers';
import { Services as services } from '../CoreService';
import { GenerationActorContext, GenerationError, GenerationFrozenInput, GenerationProfileDefinitionV1 } from '../model/generation';
import { requireService } from './generation/require-service';
import { prepareContext, projectAllowedPaths } from './generation/context';
import type { GenerationDocument } from '@researchdatabox/sails-ng-common';

type RecordLike = { redboxOid?: string; metadata?: Record<string, unknown>; metaMetadata?: Record<string, unknown>; workflow?: Record<string, unknown> };
interface RecordsLike {
  getMeta(oid: string): Promise<RecordLike>;
  hasViewAccess(brand: unknown, user: unknown, roles: unknown[], record: unknown): boolean;
}

export namespace Services {
  export class GenerationContextService extends services.Core.Service {
    constructor(private readonly owner: GenerationOwner) { super(owner.log); }

    protected override _exportedMethods = ['projectAllowedPaths', 'buildQuestionDefaults', 'validateAnswers', 'prepare'];

    public projectAllowedPaths(source: Record<string, unknown>, allowedPaths: string[], maxBytes: number): Record<string, unknown> {
      return projectAllowedPaths(source, allowedPaths, maxBytes);
    }

    public buildQuestionDefaults(definition: GenerationProfileDefinitionV1, sources: Record<string, unknown>): Array<{ id: string; value: unknown }> {
      return questionDefaults(definition, sources);
    }

    public validateAnswers(definition: GenerationProfileDefinitionV1, answers: Array<{ id: string; value: unknown }>): void {
      validateAnswers(definition, answers);
    }

    public async prepare(input: {
      actor: GenerationActorContext;
      brand: unknown;
      user: unknown;
      sourceRefs: Array<{ slotId: string; oid: string; recordType: string }>;
      definition: GenerationProfileDefinitionV1;
      answers: Array<{ id: string; value: unknown }>;
      targetForm: { recordType: string; formName?: string; mode: 'create' };
      targetDraft: Record<string, unknown>;
      documents?: GenerationDocument[];
      documentNotes?: string;
    }): Promise<GenerationFrozenInput> {
      const records = requireService<RecordsLike>(this.owner, 'recordsservice', ['getMeta', 'hasViewAccess']);
      const userRoles = input.user && typeof input.user === 'object' && Array.isArray(Reflect.get(input.user, 'roles'))
        ? Reflect.get(input.user, 'roles') as unknown[]
        : [];
      return prepareContext(input, {
        maxFiles: () => this.owner.config.generation.documents.maxFiles,
        validate: this.validateAnswers.bind(this),
        project: this.projectAllowedPaths.bind(this),
        metadata: async oid => {
          const record = await records.getMeta(oid);
          if (!record || record.metaMetadata?.brandId !== input.actor.brandId ||
            !records.hasViewAccess(input.brand, input.user, userRoles, record)) {
            throw new GenerationError('GENERATION_SOURCE_FORBIDDEN', 'Generation source is not available');
          }
          return record.metadata ?? {};
        },
      });
    }
  }
}
