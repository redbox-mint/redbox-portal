import path from 'node:path';
import { firstValueFrom } from 'rxjs';
import type { GenerationConfig } from '../../config/generationDefaults';
import type { PortalDomainConfiguration } from '../../configuration/PortalDomainConfiguration';
import { getGenerationModelRepository } from '../../persistence/generation-model/runtime';
import { getGenerationProfileRepository } from '../../persistence/generation-profile/runtime';
import { getKnowledgeRepository } from '../../persistence/knowledge/runtime';
import type { PersistenceOwner } from '../../persistence/owner';
import { GenerationBootstrap, type BootstrapFiles } from '../../services/generation/GenerationBootstrap';
import { GenerationKnowledge } from '../../services/generation/GenerationKnowledge';
import { GenerationProfiles } from '../../services/generation/GenerationProfiles';
import { GenerationSchema } from '../../services/generation/Schema';
import { profileFormFields } from '../../services/generation/profile-admin-fields';
import { pointersOverlap } from '../../services/generation/pointersOverlap';
import { saveBinding } from '../../services/generation/saveBinding';
import type { portalDataPlan } from './data';
import type { portalGenerationModels } from './generationModels';

type Owner = PersistenceOwner & { config: Pick<PortalDomainConfiguration, 'workflow' | 'reusableFormDefinitions'> & {
  generation: GenerationConfig; bootstrap: { bootstrapDataPath: string };
} };

export function portalGenerationBootstrap(owner: Owner, data: Pick<ReturnType<typeof portalDataPlan>, 'reference'>,
  models: ReturnType<typeof portalGenerationModels>, appPath: string, files?: BootstrapFiles) {
  return async () => {
    const { generation, bootstrap, workflow, reusableFormDefinitions } = owner.config;
    if (!generation.enabled || !generation.bootstrap.enabled) return;
    try {
      const root = path.resolve(appPath, bootstrap.bootstrapDataPath, generation.bootstrap.directory);
      const ref = data.reference;
      const brand = ref.branding.get().getDefault();
      const brandId = String(brand?.id ?? '');
      if (!brandId || !brand.name) throw new Error('Missing brand');
      const stores = {
        brandId, config: () => generation, models: () => getGenerationModelRepository(owner),
        profileStore: () => getGenerationProfileRepository(owner), knowledgeStore: () => getKnowledgeRepository(owner),
      };
      const model = models(brandId);
      const profiles = new GenerationProfiles(stores);
      const knowledge = new GenerationKnowledge(stores.knowledgeStore, () => generation.context.maxChunkBytes);
      const schema = new GenerationSchema(() => generation.provider.maxResponseBytes);
      const domain = new GenerationBootstrap({
        ...stores, profiles: () => profiles, knowledge: () => knowledge,
        prepare: docs => {
          if (!docs.length) throw new Error('Empty guidance');
          knowledge.prepare(docs);
        },
        modelService: () => ({
          createConnection: (id, fields) => model.seedConnection(id, fields),
          createDeployment: (id, fields) => model.createDeployment(id, fields),
          publishDeployment: (...args) => model.publishDeployment(...args),
        }),
        warn: () => owner.log.warn('Skipped generation bootstrap item'),
        bind: (id, input) => saveBinding(id, input, {
          insertOnly: true, store: stores.profileStore, profiles: () => profiles, schema: () => schema, workflow: () => workflow,
          form: async (name, scope, binding, version) => {
            const start = Object.values(workflow[binding.targetRecordType]).filter(stage => stage.starting);
            const definition = profiles.validateDefinition(version.definition);
            const target = definition.targetForm;
            if (scope !== brandId || start.length !== 1 || start[0].config.form !== name ||
                (target && (target.recordType !== binding.targetRecordType || target.formName !== name)) ||
                !Array.isArray(binding.allowedRoles)) throw new Error('Invalid target workflow');
            const roles = binding.allowedRoles.map(name => {
              const role = ref.roles.get().getRole(brand, name);
              if (!start[0].config.authorization.editRoles.includes(name) || !role?.id || role.name !== name ||
                  String(role.branding?.id ?? role.branding) !== scope) throw new Error('Invalid target role');
              return { id: String(role.id), name };
            });
            const forms = ref.forms.get();
            const row = await firstValueFrom(forms.getFormByName(name, true, scope));
            if (!row?.configuration || row.name !== name || row.configuration.type !== binding.targetRecordType ||
                String(typeof row.branding === 'object' ? row.branding?.id : row.branding) !== scope)
              throw new Error('Invalid target form');
            const pointer = binding.sourceRelationship?.metadataPointer;
            const slot = definition.sourceSlots.find(s => s.id === binding.sourceRelationship?.sourceSlotId);
            if (binding.sourceRecordType) {
              const stages = Object.values(workflow[binding.sourceRecordType] ?? {});
              if (!stages.length || binding.sourceWorkflowStages?.some(stage => !stages.some(s => s.config.workflow.stage === stage)) ||
                  typeof pointer !== 'string' || !slot || definition.targetFields.some(field => pointersOverlap(field.metadataPointer, pointer)) ||
                  binding.sourceValueMappings?.some(mapping => !slot.allowedPaths.includes(mapping.sourceMetadataPointer) ||
                    pointersOverlap(mapping.targetMetadataPointer, pointer))) throw new Error('Invalid source mapping');
            }
            for (const role of roles) {
              const access = { brand, user: { id: 'generation-bootstrap', username: '', type: 'local', name: '', email: '', roles: [role] } };
              const effective = await forms.buildClientFormConfig(structuredClone(row.configuration), 'edit', [role.name], null,
                reusableFormDefinitions, brand.name, undefined, access, false, true, { hydrateVocabulary: false });
              const frame = { ...row.configuration, componentDefinitions: effective.componentDefinitions };
              const targets = schema.validateTargets(definition, frame, true);
              const fields = profileFormFields(frame, label => label);
              for (const field of definition.targetFields) {
                const output = fields.find(f => f.pointer === field.metadataPointer)?.output;
                const limit = field.maxLength ?? ('maxLength' in field.output ? field.output.maxLength : undefined);
                if (!output || output.kind !== field.output.kind ||
                    ('maxLength' in output && output.maxLength && (limit ?? Infinity) > output.maxLength) ||
                    ('values' in output && (!('values' in field.output) ||
                      JSON.stringify([...output.values].sort()) !== JSON.stringify([...field.output.values].sort()))))
                  throw new Error('Generation field changed');
              }
              if (typeof pointer === 'string') {
                const parent = pointer.slice(0, pointer.lastIndexOf('/'));
                const relation = targets.get(pointer) ?? (pointer.endsWith('/oid') ? targets.get(parent) : undefined);
                if (!relation || relation.disabled || (!targets.has(pointer) && relation.componentClass !== 'RecordSelectorComponent')) throw new Error('Invalid source relationship');
              }
              for (const mapping of binding.sourceValueMappings ?? []) {
                const field = targets.get(mapping.targetMetadataPointer);
                if (!field || field.disabled || !fields.find(f => f.pointer === mapping.targetMetadataPointer)?.output) throw new Error('Invalid target mapping');
              }
            }
            return row;
          },
        }),
      }, files);
      await domain.bootstrap(brandId, root);
    } catch {
      throw new Error('Generation bootstrap unavailable');
    }
  };
}
