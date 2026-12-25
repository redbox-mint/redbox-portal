import { strict as assert } from 'node:assert';
import { firstValueFrom } from 'rxjs';
import * as sinon from 'sinon';
import { portalReferencePlan } from '../../src/application/portal/reference';
import { issueRouteFormContract } from '../../src/RecordRouteForm';

describe('Portal workflow validation', function () {
  const type = { id: 'type-id', name: 'rdmp' };
  const visible = { name: 'draft', hidden: false, config: { form: 'draft' } };
  const hidden = { name: 'review-step', hidden: true, config: { form: 'source', workflow: { stage: 'under-review' } } };
  const candidate = {
    redboxOid: 'record-id', metadata: {}, workflow: { stage: 'under-review' },
    metaMetadata: { brandId: 'brand-id', type: type.name, form: 'source' },
  };

  async function fixture(rows: typeof visible[], check: (plan: ReturnType<typeof portalReferencePlan>) => Promise<void>) {
    const workflows = {
      listForRecordType: async (id: string, includeHidden = true) => {
        assert.equal(id, type.id);
        return rows.filter(row => includeHidden || !row.hidden);
      },
      findByName: async (id: string, name: string) => {
        assert.equal(id, type.id);
        return rows.find(row => row.name === name) ?? null;
      },
    };
    const stub = sinon.stub(require('../../src/persistence/reference/runtime'), 'getReferenceRepositories')
      .returns({ workflows });
    const close: Array<() => Promise<void>> = [];
    try {
      const plan = portalReferencePlan({} as never, { server: { rootContext: '/' } } as never, {} as never, {} as never);
      for (const domain of [plan.workflows, plan.validation]) {
        const module = domain.bind({ declaration: domain.declaration } as never)();
        close.unshift(async () => { await module.close(); });
        await module.initialize();
      }
      await check(plan);
    } finally {
      stub.restore();
      for (const release of close) await release();
    }
  }

  async function select(plan: ReturnType<typeof portalReferencePlan>) {
    // Exercise the production selector and its bound readers without loading forms or starting persistence.
    const validation = plan.validation.get() as unknown as {
      dependencies(): unknown;
      resolveFormSelection(request: unknown, recordType: typeof type, diagnostics: unknown[], readers: unknown):
        Promise<{ workflowStep?: string; formName: string } | undefined>;
    };
    const diagnostics: Array<{ code: string; severity: string }> = [];
    const routeFormContract = issueRouteFormContract({
      oid: candidate.redboxOid, brandId: candidate.metaMetadata.brandId, username: 'editor', recordType: type.name,
      storedForm: candidate.metaMetadata.form, stage: candidate.workflow.stage, formName: 'draft',
    });
    const selected = await validation.resolveFormSelection({
      source: { candidate, routeFormContract, writeKind: 'update' },
      operation: 'finaliseDraftSave', requireResolvedWorkflowStep: true,
    }, type, diagnostics, validation.dependencies());
    return { selected, diagnostics };
  }

  it('resolves a hidden stage alias using the stored form', async function () {
    const other = { ...hidden, name: 'other-step', config: { ...hidden.config, form: 'draft' } };
    await fixture([visible, hidden, other], async plan => {
      const { selected, diagnostics } = await select(plan);
      assert.deepEqual(diagnostics, []);
      assert.equal(selected?.workflowStep, hidden.name);
      assert.equal(selected?.formName, 'draft');
    });
  });

  it('rejects ambiguous and missing persisted stages', async function () {
    for (const rows of [[visible, hidden, { ...hidden, name: 'duplicate-step' }], [visible]]) {
      await fixture(rows, async plan => {
        const { diagnostics } = await select(plan);
        assert.deepEqual(diagnostics.map(d => [d.code, d.severity]), [['record-validation-workflow-step-not-found', 'error']]);
      });
    }
  });

  it('keeps dashboard workflow lists visible only', async function () {
    await fixture([visible, hidden], async plan => {
      const workflows = plan.workflows.get();
      assert.deepEqual(await firstValueFrom(workflows.getAllForRecordType(type)), [visible]);
      assert.deepEqual(await firstValueFrom(workflows.getAllForRecordTypeIncludingHidden(type)), [visible, hidden]);
    });
  });
});
