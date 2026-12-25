import type { SavedExplorerQueryPage } from '@researchdatabox/sails-ng-common';
import { type SavedGridListOptions } from './SavedGridService';
import { explorerRecordTypeLabel, publishedExplorations } from './named-query/explorer-links';
import { explorerPage, savedExploration } from './named-query/owned-explorer';
import { prepareExplorerNamedQuery } from './named-query/explorer-promotion';
import { NamedQueryAssistanceError } from '../utilities/NamedQueryPreview';
import type { BrandingModel } from '../model';
import type { ReadCaller } from '../record-graphql/read-record';
import { Services as FieldServices } from './FieldDescriptionsService';
import { Services as Domain } from '../queries/NamedQueryEditor';
import { ownedService } from './ownedService';

export namespace Services {
  export class NamedQueryEditor extends ownedService(Domain.NamedQueryEditor, () => ({
    get queries() { return NamedQueryService; },
    get graph() { return RecordGraphqlService; },
    get fields() {
      return (sails.services?.fielddescriptionsservice as unknown as FieldServices.FieldDescriptions | undefined) ??
        new FieldServices.FieldDescriptions();
    },
  })) {
    protected override _exportedMethods = [
      'canCreate',
      'preparePromotion',
      'savedExplorations',
      'prepareSavedExploration',
      'schemaTargets',
      'graphqlSchema',
      'describeFields',
      'validateDraft',
      'describeDraft',
      'describeSaved',
      'previewDraft',
    ];

    public canCreate(brand: BrandingModel, portal: string, user: Record<string, unknown> | undefined): boolean {
      if (!brand?.id || !portal || !user?.username || !Array.isArray(user.roles)) return false;
      const roles = user.roles.filter((role): role is { id: string } => !!role && typeof role === 'object' && typeof role.id === 'string');
      const path = `${BrandingService.getRootContext()}/${brand.name}/${portal}/api/named-query`;
      const rules = PathRulesService.getRulesFromPath(path, brand);
      return !!rules?.length && PathRulesService.canWrite(rules, roles, brand.name);
    }

    public preparePromotion(input: unknown, caller: ReadCaller) {
      if (!this.canCreate(caller?.brand, caller?.portal, caller?.user))
        throw new NamedQueryAssistanceError('NAMED_QUERY_CREATE_FORBIDDEN', 403);
      return prepareExplorerNamedQuery(input, caller);
    }

    public async savedExplorations(caller: ReadCaller, after?: string, options: SavedGridListOptions = {}): Promise<SavedExplorerQueryPage> {
      const scope = { brandId: String(caller.brand.id), portal: caller.portal };
      const page = await SavedGridService.list(scope, after, options);
      const grids = await publishedExplorations(scope, page.grids);
      return explorerPage(grids, page.next, explorerRecordTypeLabel);
    }

    public async prepareSavedExploration(input: unknown, caller: ReadCaller) {
      if (!this.canCreate(caller?.brand, caller?.portal, caller?.user))
        throw new NamedQueryAssistanceError('NAMED_QUERY_CREATE_FORBIDDEN', 403);
      const grid = await savedExploration(input, caller, (scope, id) => SavedGridService.read(scope, id));
      return this.preparePromotion(grid, caller);
    }
  }
}

declare global {
  let NamedQueryEditorService: Services.NamedQueryEditor;
}
