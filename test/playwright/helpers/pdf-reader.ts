import { expect } from '@playwright/test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { type PortalApi, type ResourceLedger } from '../fixtures/resources';
import { findUser, trackUser } from './users';

function assertKeyStatus(body: unknown, operation: 'issue' | 'revoke'): asserts body is { status: true } {
  // Keep the response body out of failure messages because it can contain the key.
  assert(
    body !== null && typeof body === 'object' && 'status' in body && body.status === true,
    `The portal did not confirm the PDF reader key ${operation} request.`
  );
}

/** Create a dedicated browser and PDF reader for the disposable development portal. */
export async function createPdfReader(
  api: PortalApi,
  resources: ResourceLedger,
  username: string,
  password: string,
  roles: readonly string[]
) {
  const response = await api.mutate('post', 'admin/users/newUser', {
    username,
    details: { name: username, email: username + '@example.invalid', password, roles },
  });
  expect(response.ok()).toBeTruthy();
  const user = await findUser(api.request, username);
  trackUser(api, resources, user);
  const issued = await api.mutate('post', 'admin/users/genKey', { userid: user.id });
  expect(issued.ok()).toBeTruthy();
  const body = await issued.json();
  assertKeyStatus(body, 'issue');
  resources.track({
    kind: 'pdf-user-key',
    id: user.id,
    cleanup: async () => {
      const revoked = await api.mutate('post', 'admin/users/revokeKey', { userid: user.id });
      expect(revoked.ok()).toBeTruthy();
      assertKeyStatus(await revoked.json(), 'revoke');
    },
  });
  assert(
    'message' in body && typeof body.message === 'string' && body.message.length > 0,
    'The portal confirmed PDF reader key issuance without returning a key.'
  );
  return body.message;
}

export function pdfReaderCredentials(resources: ResourceLedger) {
  return { username: resources.name('checkbox', 'pdf'), password: 'Checkbox-' + randomUUID() };
}
