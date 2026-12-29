import type { Request } from 'express';
import type { FormProjection } from '../../forms/FormProjection';
import { formRowSigner } from '../../utilities/FormSaveMetadata';
import { requestGrants } from './routeFormGrants';
import type { RecordMutationHttpInput } from './recordMutations';
import { prepareBrowserSave as prepare } from '../actions/browserFormSave';
export { FormSelectionChanged, FormSessionFailure, type PreparedBrowserSave } from '../actions/browserFormSave';

type EditRequest = Omit<Parameters<typeof prepare>[2], 'req' | 'ports'> & { req: Request };

/** Preserve the existing Express helper contract for direct callers. */
export function prepareBrowserSave(input: RecordMutationHttpInput, projection: FormProjection, edit: EditRequest) {
  return prepare(input, projection, {
    ...edit,
    ports: {
      grants: () => requestGrants(edit.req, input.routeForms),
      sign: oid => formRowSigner(edit.req, oid),
    },
  });
}
