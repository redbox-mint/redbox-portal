import raid, { RaidApi } from '@researchdatabox/raido-openapi-generated-node';
import rva, { ResourcesApi } from '@researchdatabox/rva-registry-openapi-generated-node';
import models, { FormComponentDefinition } from '@researchdatabox/sails-ng-common';

export const defaultRaid: typeof RaidApi = raid.RaidApi;
export const defaultRva: typeof ResourcesApi = rva.ResourcesApi;
export const defaultShared: typeof FormComponentDefinition = models.FormComponentDefinition;
