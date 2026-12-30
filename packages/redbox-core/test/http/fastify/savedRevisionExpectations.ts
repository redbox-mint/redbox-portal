// These frozen HTTP examples predate savedRevision. The successful create/update
// examples each commit the revision they reload. Only extend those envelopes,
// retaining the original capture, including its normalized content length.
type Wire = { body?: unknown; text?: unknown; headers?: Record<string, string> };
type Observation = {
  wire?: Wire;
  result?: Wire;
  results?: Wire[];
  transitions?: { wire: Wire }[];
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
      if (Array.isArray(value))
        return value.map(row =>
          row.winner &&
          /\.(updateMeta|updateObjectMeta|update|transitionWorkflow|stepTo|(?:add|remove)(?:User|Role)(?:Edit|View))$/.test(
            row.route
          )
            ? { ...row, winner: saveResponse(row.winner) }
            : row
        );
      return observation.transitions
        ? {
            ...observation,
            transitions: observation.transitions.map(row => ({ ...row, wire: saveResponse(row.wire) })),
          }
        : value;
    default:
      return value;
  }
  return observation.wire ? { ...observation, wire: saveResponse(observation.wire) } : value;
}
