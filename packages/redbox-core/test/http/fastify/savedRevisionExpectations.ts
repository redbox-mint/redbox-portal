import assert from 'node:assert/strict';

// These frozen HTTP examples predate savedRevision. The successful create/update
// examples each commit the revision they reload. Only extend those envelopes,
// retaining the original capture, including its normalized content length.
type Wire = { body?: unknown; text?: unknown; headers?: Record<string, string> };
type Observation = {
  wire?: Wire;
  result?: Wire;
  results?: Wire[];
  good?: Wire;
};

function saveResponse(wire: Wire): Wire {
  const key = wire.text === undefined ? 'body' : 'text';
  const source = wire[key];
  const encoded = typeof source === 'string';
  if (encoded && !source.includes('"outcome":"saved')) return wire;
  const body = encoded ? JSON.parse(source) : source;
  if (!['saved', 'saved-with-warnings'].includes(body?.meta?.outcome)) return wire;
  const updated = structuredClone(body);
  let extra = 0;
  for (const name of ['meta', 'data']) {
    const response = updated[name];
    if (!response?.concurrency || response.outcome !== updated.meta.outcome) continue;
    const { mode, revision, ...rest } = response.concurrency;
    response.concurrency = { mode, revision, savedRevision: revision, ...rest };
    extra += Buffer.byteLength(',"savedRevision":' + revision);
  }
  const result = { ...wire, [key]: encoded ? JSON.stringify(updated) : updated };
  if (wire.headers?.['content-length'])
    result.headers = { ...wire.headers, 'content-length': String(Number(wire.headers['content-length']) + extra) };
  return result;
}

// Lifecycle captures predate actor projections and row-independent form fingerprints.
// Keep the captured state intact, including timestamps on real accounts.
type Actor = { username?: string; lastLogin?: string };
function projectActor(user?: Actor) {
  if (user?.username === 'pilot-admin' && user.lastLogin === '<time>') delete user.lastLogin;
}

function projectState(state: unknown) {
  assert(state && typeof state === 'object');
  assert('recordaudit' in state && Array.isArray(state.recordaudit));
  assert('jobs' in state && Array.isArray(state.jobs));
  for (const audit of state.recordaudit) projectActor(audit.user);
  for (const job of state.jobs) if (job.name === 'FM026-Trigger') projectActor(job.data.user);
}

const capturedDraft = 'sha256:c5e02cf82c4b1363042c189882d287a5d8f0d19d9b19c7e7b127a010a21d70f1';
const capturedPublished = 'sha256:475d7e5457cf934a5224fc5ff291ce78db8332b61ff10f76ee7d754faa5dd0a9';
const draft = 'sha256:3d9420a7bcb4384bd46f2f692c5e32e2b2a582529d47e23acfe5dd63a2462c8f';
const published = 'sha256:74b3913539f638365148e2f61ea39b089667eb8cf4f0d1de920f24cec5913d99';

function withFingerprint(wire: Wire, captured: string, expected: string): Wire {
  if (typeof wire.text !== 'string') return wire;
  return {
    ...wire,
    text: wire.text.replaceAll('"formFingerprint":"' + captured + '"', '"formFingerprint":"' + expected + '"'),
  };
}

function lifecycleExpectation(value: unknown) {
  const capture = structuredClone(value);
  if (Array.isArray(capture)) {
    for (const row of capture) {
      projectState(row.retry ? row.retry.state : row.state);
      if (
        row.winner &&
        /\.(updateMeta|updateObjectMeta|update|transitionWorkflow|stepTo|(?:add|remove)(?:User|Role)(?:Edit|View))$/.test(
          row.route
        )
      )
        row.winner = saveResponse(row.winner);
      if (row.route !== 'RecordController.update' && row.route !== 'RecordController.stepTo') continue;
      // The winner returns the committed form. The losing writer sees that same
      // stage, while the earlier stale request still sees the original draft.
      const transition = row.route === 'RecordController.stepTo';
      const before = transition ? capturedPublished : capturedDraft;
      const current = transition ? published : draft;
      const concurrency = row.trace.domainDecision.concurrency;
      if (concurrency.formFingerprint === before) concurrency.formFingerprint = current;
      row.winner = withFingerprint(row.winner, capturedDraft, current);
      row.loser = withFingerprint(row.loser, before, current);
      row.stale = withFingerprint(row.stale, capturedDraft, draft);
    }
    return capture;
  }
  assert(capture && typeof capture === 'object');
  for (const key of ['first', 'retry', 'result', 'state']) {
    if (!Object.hasOwn(capture, key)) continue;
    const result: unknown = Reflect.get(capture, key);
    assert(result && typeof result === 'object' && 'state' in result);
    projectState(result.state);
  }
  if ('transitions' in capture) {
    assert(Array.isArray(capture.transitions));
    for (const transition of capture.transitions) {
      projectState(transition.state);
      // The browser transition returns to draft from published.
      transition.wire = withFingerprint(saveResponse(transition.wire), capturedPublished, draft);
    }
  }
  return capture;
}

export function savedRevisionExpectation(kind: string, key: string, value: unknown): unknown {
  const observation = value as Observation;
  switch (kind) {
    case 'mutation':
      // Deletes, restores and purges have a separate lifecycle.
      if (
        !/\/(recordmeta|records\/(objectmetadata|permissions|workflow)|record\/workflow)\/|post .*\/records\/metadata\//.test(
          key
        )
      )
        return value;
      break;
    case 'browserSaveWarnings':
    case 'retirementLatePolicy':
    case 'retirementRecordBoundary':
      break;
    case 'metadata':
      return observation.result ? { ...observation, result: saveResponse(observation.result) } : value;
    case 'uploads':
      return saveResponse(value as Wire);
    case 'pilot-mongo':
      return observation.results ? { ...observation, results: observation.results.map(saveResponse) } : value;
    case 'raw-socket-mongo':
      if (Array.isArray(value)) return value.map(saveResponse);
      return observation.good ? { ...observation, good: saveResponse(observation.good) } : value;
    case 'mutation-lifecycle-mongo':
      return lifecycleExpectation(value);
    default:
      return value;
  }
  return observation.wire ? { ...observation, wire: saveResponse(observation.wire) } : value;
}
