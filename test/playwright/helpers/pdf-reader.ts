import { expect } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { type PortalApi, type ResourceLedger } from '../fixtures/resources';
import { findUser, trackUser } from './users';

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
  expect(body.status).toBe(true);
  resources.track({
    kind: 'pdf-user-key',
    id: user.id,
    cleanup: async () => {
      const revoked = await api.mutate('post', 'admin/users/revokeKey', { userid: user.id });
      expect(revoked.ok()).toBeTruthy();
      expect((await revoked.json()).status).toBe(true);
    },
  });
  if (typeof body.message !== 'string' || !body.message) throw new Error('Test PDF reader was not provisioned.');
  return body.message as string;
}

export function pdfReaderCredentials(resources: ResourceLedger) {
  return { username: resources.name('checkbox', 'pdf'), password: 'Checkbox-' + randomUUID() };
}
