import axios = require('axios');
import RaidSdk = require('@researchdatabox/raido-openapi-generated-node');
import RvaSdk = require('@researchdatabox/rva-registry-openapi-generated-node');
import Shared = require('@researchdatabox/sails-ng-common');
import type { RaidDto } from '@researchdatabox/raido-openapi-generated-node';
import { RaidApi as DeepRaid } from '@researchdatabox/raido-openapi-generated-node/dist/api';
import { ResourcesApi as DeepRva } from '@researchdatabox/rva-registry-openapi-generated-node/dist/api.js';
import { FormComponentDefinition, nothingLogger } from '@researchdatabox/sails-ng-common';
import {
  FormComponentDefinition as RuntimeDefinition,
  handlebarsTemplate,
} from '@researchdatabox/sails-ng-common/runtime';
import { nothingLogger as deepLogger, type ILogger } from '@researchdatabox/sails-ng-common/dist/src/logger.model';
import { nothingLogger as deepLoggerWithExtension } from '@researchdatabox/sails-ng-common/dist/src/logger.model.js';
// @ts-expect-error The native build directory is private.
import type * as InternalLogger from '@researchdatabox/sails-ng-common/dist/node/logger.model.js';

type NativeRaid = import('@researchdatabox/raido-openapi-generated-node', {
  with: { 'resolution-mode': 'import' },
}).RaidApi;

export const raid: RaidSdk.RaidApi = new DeepRaid(new RaidSdk.Configuration(), undefined, axios.create());
export const nativeRaid: NativeRaid = raid;
export const raidResult: Promise<RaidDto> = raid.findRaidByName('10.1234', 'fixture').then(result => result.data);
export const rva: RvaSdk.ResourcesApi = new DeepRva(new RvaSdk.Configuration(), undefined, axios.create());
export const sharedDefinition: typeof FormComponentDefinition = RuntimeDefinition;
const sharedLogger: ILogger = Shared.nothingLogger;
export const loggers: Shared.ILogger[] = [sharedLogger, nothingLogger, deepLogger, deepLoggerWithExtension];
export { handlebarsTemplate };
