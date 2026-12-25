import type { Observable } from 'rxjs';
import type { FormConfigFrame, FormModesConfig, ReusableFormDefinitions } from '@researchdatabox/sails-ng-common';
import type { BrandingModel, RecordModel, UserModel } from '../model';
import type { RecordRelation } from '../config/recordtype.config';

interface RelatedType {
  id?: string;
  name?: string;
  relatedTo?: RecordRelation[];
}

export interface RelatedRecordFormsInput {
  config: {
    reusableFormDefinitions?: ReusableFormDefinitions;
    recordtype?: Record<string, RelatedType>;
  };
  forms: {
    getFormByName(name: string, edit: boolean, brandId: string): Observable<{ configuration?: FormConfigFrame } | null>;
    buildClientFormConfig(
      form: FormConfigFrame,
      mode: FormModesConfig,
      roles: string[],
      metadata: Record<string, unknown>,
      definitions: ReusableFormDefinitions | undefined,
      branding: string,
      variables: Record<string, unknown>,
      access: { user: UserModel; brand: BrandingModel; record: RecordModel },
      preserveDefaults: boolean,
      suppressRelatedResolution: boolean
    ): Promise<FormConfigFrame | undefined>;
  };
  recordTypes: { get(brand: BrandingModel, name: string): Observable<RelatedType | null> };
  workflows: { getAllForRecordType(type: RelatedType): Observable<{ config: unknown }[]> };
  branding: { getDefault(): { id?: string | number } | null | undefined };
  consistency: {
    projectMetadataClientFormConfig(
      metadata: Record<string, unknown>,
      form: FormConfigFrame,
      mode: FormModesConfig,
      definitions?: ReusableFormDefinitions
    ): Promise<Record<string, unknown>>;
  };
  evaluateContextVariables(
    req: { user?: Record<string, unknown>; session: unknown; headers: unknown; param(name: string): string | undefined },
    record: { metaMetadata?: unknown; metadata: Record<string, unknown> }
  ): Record<string, unknown>;
}
