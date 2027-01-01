import { strict as assert } from 'node:assert';
import jsonata from 'jsonata';
import { readFileSync } from 'node:fs';
import { FormConfigExports } from '../../../redbox-hook-dev/src/form-config/index.js';
import {
  generateRecordSchemaRolloutEvidence,
  type RecordSchemaRolloutEvidenceReport,
} from '../../scripts/verify-record-schema-rollout.js';
import { sourcePath } from '../support/source-paths.js';
import { recordtype } from '../../../redbox-hook-dev/src/config/recordtype.js';
import { workflow } from '../../../redbox-hook-dev/src/config/workflow.js';
import {
  relatedPlanEmail,
  relatedPlanDoi,
  relatedPlanDoiProfile,
  relatedPlanPdf,
  namedQuery,
} from '../../../redbox-hook-dev/src/config/related-record-examples.js';
import { compileRelatedDisplayContract } from '../../src/related-records/display-descriptors.js';

const plan = FormConfigExports['related-plan-1.0-draft'];
const fields = plan.componentDefinitions!;
const targets = fields.filter(field => field.relatedDisplay);

describe('generic related plan/activity examples', () => {
  it('registers separate forms, starting workflows, references and compatible view declarations', () => {
    for (const type of ['related-plan', 'related-activity']) {
      assert.equal(workflow[type].draft.config.form, `${type}-1.0-draft`);
      assert.equal(FormConfigExports[`${type}-1.0-draft`].type, type);
      assert.equal(recordtype[type].packageType, type);
    }
    const contract = compileRelatedDisplayContract(plan, {}, recordtype['related-plan'].relatedTo)!;
    assert.deepEqual(contract.displayTargets, [
      { metadataPointer: '/activityTitle', relationId: 'primaryActivity' },
      { metadataPointer: '/activityDates', relationId: 'primaryActivity' },
      { metadataPointer: '/activitySummaries', relationId: 'activities' },
    ]);
    assert.equal(contract.sources.length, 3);
    assert(!fields.find(field => field.name === 'notes')!.relatedDisplay);
  });

  it('populates current scalar/group/repeatables and clears old data during refresh and unlink', async () => {
    for (const field of targets) {
      const config = field.expressions![0].config;
      if (!('template' in config)) throw new Error('Missing population expression');
      assert.equal(config.runOnFormReady, false);
      const evaluate = async (value: object) =>
        JSON.parse(JSON.stringify(await jsonata(config.template!).evaluate({ event: { value } })));
      const ready = await evaluate({
        status: 'resolved',
        records: [
          { metadata: { title: 'Activity A', startDate: '2026-02-01', endDate: '2026-03-01' } },
          { metadata: { title: 'Activity B', startDate: '2027-02-01', endDate: '2027-03-01' } },
        ],
      });
      if (field.name === 'activityTitle') assert.equal(ready, 'Activity A');
      if (field.name === 'activityDates') assert.deepEqual(ready, { startDate: '2026-02-01', endDate: '2026-03-01' });
      if (field.name === 'activitySummaries')
        assert.deepEqual(
          ready.map((row: any) => row.title),
          ['Activity A', 'Activity B']
        );
      for (const status of ['empty', 'unavailable', 'failed']) {
        const empty = await evaluate({ status, records: [] });
        const loading = await evaluate({
          status: 'resolved',
          loading: true,
          records: [{ metadata: { title: 'Old' } }],
        });
        const expected =
          field.name === 'activityTitle' ? '' : field.name === 'activityDates' ? { startDate: '', endDate: '' } : [];
        assert.deepEqual(empty, expected);
        assert.deepEqual(loading, expected);
      }
    }
  });

  it('matches the approved create and update schemas when each related form is compiled independently', async () => {
    const approved: RecordSchemaRolloutEvidenceReport = JSON.parse(
      readFileSync(sourcePath(import.meta.dirname, '../snapshots/record-schema-shadow-rollout.json'), 'utf8')
    );
    for (const name of ['related-plan-1.0-draft', 'related-activity-1.0-draft']) {
      const id = `dev-hook/${name}`;
      const report = await generateRecordSchemaRolloutEvidence({ forms: [{ id, form: FormConfigExports[name] }] });
      assert.equal(report.summary.formsChecked, 1);
      assert.equal(report.summary.schemasChecked, 2);
      assert.equal(report.summary.unsupportedComponents, 0);
      assert.deepEqual(
        report.schemas,
        approved.schemas.filter(entry => entry.form === id)
      );
      assert.deepEqual(
        report.schemaDiagnostics,
        approved.schemaDiagnostics.filter(entry => entry.form === id)
      );
    }
  });

  it('keeps outbound operations off and PDF readiness scoped to the example operation', () => {
    assert.equal(relatedPlanEmail.options!.triggerCondition, '<%= false %>');
    assert.equal(relatedPlanDoi.options!.triggerCondition, '<%= false %>');
    assert.equal(relatedPlanDoiProfile.enabled, false);
    assert.equal(relatedPlanPdf.waitForRelatedData, true);
    const query = namedQuery.queries!.relatedPlansByActivityDate;
    if (!('relatedRecordFilters' in query)) throw new Error('Missing relation filter');
    assert.equal(query.relatedRecordFilters![0].relationId, 'activities');
    assert.equal(query.relatedRecordFilters![0].rootRecordType, 'related-plan');
    assert.equal(query.relatedRecordFilters![0].mongoQuery['metadata.startDate'], null);
  });
});
