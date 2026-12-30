let expect: Chai.ExpectStatic;
import {
  emptyRecordSaveCompletion,
  isRecordSaveComplete,
  isRecordSaveOutcome,
  RECORD_SAVE_MESSAGE_MAX_LENGTH,
  RECORD_SAVE_VALIDATOR_CLASS_MAX_LENGTH,
  RECORD_SAVE_VALIDATOR_PARAMETER_LIMITS,
  reduceAttachmentStatus,
  sanitizeRecordSaveIssue,
  sanitizeRecordSaveValidatorParameters,
} from '../../src/index.js';
import type { RecordSaveCompletion, RecordSaveProblem } from '../../src/index.js';

function _assertRecordSaveProblemProvenanceTypes(): void {
  const _schemaProblem: RecordSaveProblem = {
    kind: 'validation',
    source: 'schema',
    phase: 'schema',
    issues: [{ message: '@record-schema.type' }],
  };
  const _lifecycleProblem: RecordSaveProblem = {
    kind: 'processing',
    phase: 'pre-save',
    issues: [{ message: '@record-save-failed' }],
  };
  // @ts-expect-error Schema provenance is valid only in the schema phase.
  const _schemaSourceWithLifecyclePhase: RecordSaveProblem = {
    kind: 'validation',
    source: 'schema',
    phase: 'pre-save',
    issues: [{ message: '@record-schema.type' }],
  };
  // @ts-expect-error The schema phase requires schema provenance.
  const _schemaPhaseWithoutSource: RecordSaveProblem = {
    kind: 'validation',
    phase: 'schema',
    issues: [{ message: '@record-schema.type' }],
  };
}

describe('record-save contracts', function () {
  before(async function () {
    expect = (await import('chai')).expect;
  });

  it('creates the empty completion value', function () {
    expect(emptyRecordSaveCompletion()).to.deep.equal({
      attachments: { status: 'not-required', items: [] },
    });
  });

  it('treats a saved outcome with incomplete attachments as incomplete', function () {
    expect(
      isRecordSaveComplete({
        outcome: 'saved',
        problems: [],
        completion: {
          attachments: {
            status: 'incomplete',
            items: [{ field: 'attachments', attachmentId: 'a', operation: 'add', status: 'incomplete' }],
          },
        },
      })
    ).to.equal(false);
  });

  it('treats a saved outcome with unknown attachment completion as incomplete', function () {
    expect(
      isRecordSaveComplete({
        outcome: 'saved',
        problems: [],
        completion: {
          attachments: {
            status: 'unknown',
            items: [{ field: 'attachments', attachmentId: 'a', operation: 'add', status: 'unknown' }],
          },
        },
      })
    ).to.equal(false);
  });

  it('rejects malformed completion data without throwing', function () {
    expect(
      isRecordSaveComplete({
        outcome: 'saved',
        problems: [],
        completion: {} as RecordSaveCompletion,
      })
    ).to.equal(false);
  });

  it('reduces attachment statuses with uncertainty taking precedence', function () {
    expect(reduceAttachmentStatus([])).to.equal('not-required');
    expect(
      reduceAttachmentStatus([
        { field: 'attachments', attachmentId: 'a', operation: 'add', status: 'unknown' },
        { field: 'attachments', attachmentId: 'b', operation: 'add', status: 'incomplete' },
      ])
    ).to.equal('unknown');
    expect(
      reduceAttachmentStatus([{ field: 'attachments', attachmentId: 'a', operation: 'add', status: 'incomplete' }])
    ).to.equal('incomplete');
    expect(
      reduceAttachmentStatus([{ field: 'attachments', attachmentId: 'a', operation: 'add', status: 'completed' }])
    ).to.equal('completed');
  });

  it('recognises only the public save outcomes', function () {
    expect(isRecordSaveOutcome('saved')).to.equal(true);
    expect(isRecordSaveOutcome('saved-with-warnings')).to.equal(true);
    expect(isRecordSaveOutcome('not-saved')).to.equal(true);
    expect(isRecordSaveOutcome('unknown')).to.equal(true);
    expect(isRecordSaveOutcome('other')).to.equal(false);
    expect(isRecordSaveOutcome(undefined)).to.equal(false);
  });

  it('preserves safe validator, target-field, and lineage metadata', function () {
    expect(
      sanitizeRecordSaveIssue({
        code: 'record-validation-failed',
        message: '@validator-error-min-length',
        field: 'title',
        pointer: '/metadata/title',
        class: 'minLength',
        params: {
          actualLength: 2,
          requiredLength: 3,
          validatorClasses: ['minLength', 'required'],
          actual: 'submitted-secret',
          expression: '$configuredSecret',
        },
        targetField: { dataModel: ['title'] },
        lineagePaths: {
          formConfig: ['componentDefinitions', 0],
          dataModel: ['title'],
          angularComponents: ['title'],
          angularComponentsJsonPointer: '/title',
        },
      })
    ).to.deep.equal({
      code: 'record-validation-failed',
      message: '@validator-error-min-length',
      field: 'title',
      pointer: '/metadata/title',
      class: 'minLength',
      params: { actualLength: 2, requiredLength: 3 },
      targetField: { dataModel: ['title'] },
      lineagePaths: {
        formConfig: ['componentDefinitions', 0],
        dataModel: ['title'],
        angularComponents: ['title'],
        angularComponentsJsonPointer: '/title',
      },
    });
  });

  it('preserves root and nested RFC 6901 pointers', function () {
    for (const pointer of ['', '/metadata/title', '/a~0b/~1']) {
      expect(
        sanitizeRecordSaveIssue({
          code: 'record-schema.type',
          message: '@record-schema.type',
          pointer,
        })
      ).to.deep.equal({
        code: 'record-schema.type',
        message: '@record-schema.type',
        pointer,
      });
    }
  });

  it('drops malformed RFC 6901 pointer escapes', function () {
    for (const pointer of ['/a~2b', '/a~']) {
      expect(sanitizeRecordSaveIssue({ message: 'safe', pointer })).to.deep.equal({ message: 'safe' });
    }
  });

  it('preserves only allowlisted schema expected types', function () {
    expect(
      sanitizeRecordSaveIssue({
        message: '@record-schema.type',
        expected: { type: 'string', submitted: 'secret' },
      })
    ).to.deep.equal({
      message: '@record-schema.type',
      expected: { type: 'string' },
    });
    expect(
      sanitizeRecordSaveIssue({
        message: '@record-schema.type',
        expected: { type: 'custom', submitted: 'secret' },
      })
    ).to.deep.equal({ message: '@record-schema.type' });
  });

  it('drops raw exception/request data and nested validator values', function () {
    const issue = sanitizeRecordSaveIssue({
      message: '@validator-error',
      class: 'required',
      params: {
        required: true,
        nested: { token: 'secret' },
        executable: () => 'secret',
      },
      exception: new Error('database password'),
      request: { headers: { authorization: 'secret' } },
      user: { id: 'private' },
    });

    expect(issue).to.deep.equal({
      message: '@validator-error',
      class: 'required',
      params: { required: true },
    });
    expect(JSON.stringify(issue)).not.to.contain('database password');
    expect(JSON.stringify(issue)).not.to.contain('authorization');
    expect(JSON.stringify(issue)).not.to.contain('private');
  });

  it('returns undefined when no safe validator parameters survive', function () {
    expect(
      sanitizeRecordSaveValidatorParameters({ nested: { secret: true }, invalid: () => true }, 'required')
    ).to.equal(undefined);
    expect(
      sanitizeRecordSaveIssue({ message: 'safe', targetField: { unknown: ['secret'] }, lineagePaths: {} })
    ).to.deep.equal({ message: 'safe' });
  });

  it('uses validator-specific parameter allowlists', function () {
    const params = sanitizeRecordSaveValidatorParameters(
      {
        actualLength: 2,
        requiredLength: 10,
        actual: 'submitted-secret',
        expression: '$configured-secret',
        description: 'configured-secret-description',
      },
      'minLength'
    );

    expect(params).to.deep.equal({ actualLength: 2, requiredLength: 10 });
  });

  it('bounds the public issue message', function () {
    const issue = sanitizeRecordSaveIssue({ message: 'x'.repeat(RECORD_SAVE_MESSAGE_MAX_LENGTH + 10) });
    expect(issue.message).to.have.length(RECORD_SAVE_MESSAGE_MAX_LENGTH);
  });

  it('does not publish arbitrary parameters for unknown or expression validators', function () {
    expect(sanitizeRecordSaveValidatorParameters({ actual: 'secret' }, 'jsonata-expression')).to.equal(undefined);
    expect(sanitizeRecordSaveValidatorParameters({ safeLooking: true }, 'third-party-validator')).to.equal(undefined);
  });

  it('drops an excessive validator class identifier', function () {
    const issue = sanitizeRecordSaveIssue({
      message: '@validator-error',
      class: 'x'.repeat(RECORD_SAVE_VALIDATOR_CLASS_MAX_LENGTH + 1),
    });

    expect(issue).to.deep.equal({ message: '@validator-error' });
  });

  it('bounds and validates every public issue locator', function () {
    expect(
      sanitizeRecordSaveIssue({
        message: 'safe',
        code: `bad code ${'x'.repeat(200)}`,
        field: '../secret',
        pointer: 'not-a-pointer',
        attachmentId: `attachment/${'x'.repeat(200)}`,
        class: 'bad class',
      })
    ).to.deep.equal({ message: 'safe' });
  });
});
