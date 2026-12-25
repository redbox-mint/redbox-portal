import type { Request } from 'express';
import _ from 'lodash';
import { brandRoleNames } from '../../BrandRoleAuthorization';
import { FormRowSave, formRowSigner, FormSaveInputError } from '../../utilities/FormSaveMetadata';
import {
  isRouteFormFingerprint, routeFormMatches, type RecordRouteForm,
} from '../../RecordRouteForm';
import type { RecordModel } from '../../model/storage/RecordModel';
import type { BrandingModel } from '../../model/storage/BrandingModel';
import type { UserModel } from '../../model/storage/UserModel';
import type { FormProjection } from '../../forms/FormProjection';
import { requestGrants } from './routeFormGrants';
import type { RecordMutationHttpInput } from './recordMutations';

export class FormSelectionChanged extends Error {}
export class FormSessionFailure extends Error {}

export interface PreparedBrowserSave {
  grant?: RecordRouteForm;
  metadata?: Record<string, unknown>;
  confirm?: (saved: RecordModel) => ReturnType<FormRowSave['savedConfirmation']>;
}

interface EditRequest {
  req: Request;
  brand: BrandingModel;
  user: UserModel;
  portal: string;
  oid: string;
  record: RecordModel;
  typeName: string;
  selected: string;
  target: string;
  fingerprint?: string;
  body: Record<string, unknown>;
  partial: boolean;
  rowEdits: boolean;
}

/** Only called after the route has loaded the authoritative record and checked edit access. */
export async function prepareBrowserSave(
  input: RecordMutationHttpInput, projection: FormProjection, edit: EditRequest
): Promise<PreparedBrowserSave> {
  const { req, brand, user, portal, oid, record, selected, target, fingerprint, body } = edit;
  const stored = record.metaMetadata.form ?? '';
  if ((edit.partial || isRouteFormFingerprint(fingerprint)) &&
      (record.redboxOid !== oid || !record.metaMetadata.type || record.metaMetadata.type !== edit.typeName))
    throw new FormSelectionChanged();
  let grant: RecordRouteForm | undefined;
  if (isRouteFormFingerprint(fingerprint)) {
    const grants = requestGrants(req, input.routeForms);
    if (!grants) throw new FormSelectionChanged();
    try {
      grant = await grants.readFingerprint(oid, fingerprint);
    } catch {
      throw new FormSessionFailure();
    }
    if (!grant || !user.username || !grant.formName || grant.formName === stored || grant.fingerprint !== fingerprint ||
        grant.oid !== oid || grant.username !== user.username || grant.brandId !== brand.id ||
        !routeFormMatches(record, grant) || (selected && selected !== grant.formName) ||
        !await grants.allowed(record, grant.formName, target || undefined)) throw new FormSelectionChanged();
  } else if (selected && selected !== stored) throw new FormSelectionChanged();
  if (!grant && !edit.partial) return {};
  if (edit.rowEdits && !_.isPlainObject(body.rowEdits))
    throw new FormSaveInputError('Invalid repeatable row edits.');
  const name = grant?.formName ?? stored;
  if (!name || !input.forms.getForm) throw new Error('Form provider unavailable');
  const form = await input.forms.getForm(brand, name, true, '', record);
  if (!form?.configuration) {
    if (grant) throw new FormSelectionChanged();
    throw new Error('Missing edit configuration');
  }
  const configuredType = String(form.configuration.type ?? '').trim();
  if (form.name !== name || (form.branding && String(form.branding) !== String(brand.id)) ||
      (configuredType && configuredType !== record.metaMetadata.type)) throw new FormSelectionChanged();
  // The save pipeline recomputes the latest fingerprint and gives stale revision precedence.
  if (!edit.partial) return { grant };
  let rows: FormRowSave | undefined;
  const submitted = edit.rowEdits ? body.metadata : body;
  if (!_.isPlainObject(submitted)) throw new FormSaveInputError('Invalid form save payload.');
  if (edit.rowEdits) {
    if (!req.session) throw new FormSessionFailure();
    rows = new FormRowSave(body.rowEdits as Record<string, unknown>, formRowSigner(req, oid));
  }
  const variables = input.contextVariables.evaluateContextVariables({
    user, session: req.session, headers: req.headers,
    param: key => req.params[key] ?? body[key] ?? req.query[key],
    get: key => req.get(key),
  }, record);
  const client = await input.forms.buildClientFormConfig(
    form.configuration, 'edit', brandRoleNames(brand, user), _.cloneDeep(record.metadata),
    input.reusableFormDefinitions, brand.name, variables, { user, brand, record, portal },
    false, true, { hydrateVocabulary: false }
  );
  const merged = await projection.mergeRecordClientFormConfig(
    { redboxOid: oid, metadata: _.cloneDeep(record.metadata) },
    { redboxOid: oid, metadata: _.cloneDeep(submitted as Record<string, unknown>) },
    client, 'edit', input.reusableFormDefinitions, { partialFormSave: true, rows }
  );
  if (!rows) return { grant, metadata: merged.metadata };
  const confirmedRows = rows;
  const expected = _.cloneDeep(merged.metadata);
  return {
    grant, metadata: merged.metadata,
    confirm: saved => confirmedRows.savedConfirmation(expected, saved.metadata),
  };
}
