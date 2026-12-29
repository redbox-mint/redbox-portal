import type { Services as BrandingTypes } from '@researchdatabox/redbox-core/dist/branding/Branding';
import type { Services as AsynchsTypes } from '@researchdatabox/redbox-core/dist/progress/Asynchs';
import type { Services as WorkspaceAsyncServiceTypes } from '@researchdatabox/redbox-core/dist/workspaces/WorkspaceAsync';
import type { PersistenceOwner } from '@researchdatabox/redbox-core/dist/persistence/owner';
import assert from 'node:assert/strict';
import { firstValueFrom } from 'rxjs';
import { getProgressRepositories } from '@researchdatabox/redbox-core/dist/persistence/runtime';

interface BoundServices {
  BrandingService: BrandingTypes.Branding;
  AsynchsService: AsynchsTypes.Asynchs;
  WorkspaceAsyncService: WorkspaceAsyncServiceTypes.WorkspaceAsyncService;
}
const { current, service } = require('../../helpers/portalFixture.cjs') as {
  current(): { owner: PersistenceOwner };
  service<K extends keyof BoundServices>(name: K): BoundServices[K];
};

describe('J1 progress/workspace persistence through the selected backend', () => {
  it('uses its independent selector and preserves progress lifecycle and references through service Observables', async () => {
    const repositories = getProgressRepositories(current().owner),
      brand = service('BrandingService').getDefault();
    const row = await firstValueFrom(
      service('AsynchsService').start({
        name: 'p5-progress',
        branding: brand.id,
        started_by: 'admin',
        relatedRecordId: 'p5-opaque-oid',
        taskType: 'p5-test',
        targetIdx: 2,
        metadata: { result: false },
      })
    );
    const id = String(row.id);
    try {
      const read = await repositories.progress.listProgress({ id });
      assert.equal(read[0].branding, brand.id);
      assert.equal(read[0].relatedRecordId, 'p5-opaque-oid');
      assert.equal(read[0].currentIdx, 0);
      await firstValueFrom(
        service('AsynchsService').update({ id }, { currentIdx: 2, metadata: { result: { done: true }, failures: [] } })
      );
      const finished = await firstValueFrom(service('AsynchsService').finish(id));
      assert.equal(finished[0].status, 'finished');
      assert(finished[0].date_completed);
      assert.equal((await repositories.progress.listProgress({ id })).length, 1);
    } finally {
      await repositories.progress.removeProgress({ id });
    }
  });
  it('retains workspace started/pending/finished/error results, service return arrays and cleanup', async () => {
    const workspaces = getProgressRepositories(current().owner).workspaces;
    const row = await firstValueFrom(
      service('WorkspaceAsyncService').start({
        name: 'p5-workspace',
        recordType: 'workspace',
        username: 'admin',
        service: 'test',
        method: 'run',
        args: [],
      })
    );
    const id = String(row.id);
    try {
      await workspaces.reviseStatus(id, { status: 'pending' });
      assert((await firstValueFrom(service('WorkspaceAsyncService').pending())).some(r => r.id === id));
      const rows = await firstValueFrom(
        service('WorkspaceAsyncService').update(id, { status: 'finished', message: { result: false, failures: [] } })
      );
      assert.equal(rows[0].status, 'finished');
      assert(rows[0].date_completed);
      await workspaces.reviseStatus(id, { status: 'error', message: { failure: 'fixture' } });
      assert((await workspaces.listStatus('error', 'workspace')).some(r => r.id === id));
    } finally {
      await workspaces.removeWork(id);
    }
  });
});
