import type { Request, Response, Router } from 'express';
import { BrandingModel } from '../../../../packages/redbox-core/src/model/storage/BrandingModel';
import { bindHttpPolicies, createHttpPolicies, pilotPolicyChain, requestContext, type HttpPolicyInput } from '../../../../packages/redbox-core/src/http/express/policies';
import { httpAction } from '../../../../packages/redbox-core/src/http/express/action';
import type { RecordContract } from '../../../../packages/redbox-core/src/record-contract/types';
import { readAuthorizedRecord, ReadError, type ReadCaller, type ReadPorts } from './access';
import { createRecordYoga, QUERY_LIMITS } from './graphql';
import { isObject } from './renderer';
import { projectMetadata, ProjectionError } from './projection';

export const prototypePolicies = pilotPolicyChain.map(name => name.toLowerCase());

/** Investigation only. Supplying a separate router keeps the portal untouched. */
export function mountPrototype(router: Router, contracts: readonly RecordContract[], ports: ReadPorts,
  input: HttpPolicyInput, observe?: (name: string) => void) {
  const actions = createPrototypeActions(contracts, ports);
  const policies = createHttpPolicies(input);
  const chain = prototypePolicies.flatMap(name => [
    httpAction(async (_req, _res, next) => { observe?.(name); next(); }),
    ...bindHttpPolicies([name], policies),
  ]);
  router.post('/:branding/:portal/api/graphql', ...chain, httpAction(actions.graphql));
  router.get('/:branding/:portal/api/record-metadata-projection/:oid', ...chain, httpAction(actions.projection));
  return actions.schema;
}

function createPrototypeActions(contracts: readonly RecordContract[], ports: ReadPorts) {
  const { yoga, schema } = createRecordYoga(contracts, ports);
  function callerFromRequest(req: Request, res: Response): ReadCaller | undefined {
    const { actor, brand, portal } = requestContext(req);
    if (!actor?.username) {
      res.status(401).json({ errors: [{ message: 'Authentication is required.' }] });
      return;
    }
    if (!brand.id || !brand.name || !portal) {
      res.status(404).json({ errors: [{ message: 'No accessible request scope was found.' }] });
      return;
    }
    return { brand: Object.assign(new BrandingModel(), brand), portal, user: { ...actor } };
  }
  function sendBounded(res: Response, status: number, body: string): void {
    res.set({
      'Cache-Control': 'private, no-store',
      Vary: 'Authorization, Cookie',
      'Content-Type': 'application/json',
    });
    if (Buffer.byteLength(body) > QUERY_LIMITS.responseBytes) {
      res.status(413).json({
        errors: [{ message: 'Response exceeds the investigation limit.', extensions: { code: 'RESPONSE_LIMIT' } }],
      });
      return;
    }
    res.status(status).send(body);
  }
  return {
    schema,
    graphql: async (req: Request, res: Response): Promise<void> => {
      const caller = callerFromRequest(req, res);
      if (!caller) return;
      if (
        req.method !== 'POST' ||
        !isObject(req.body) ||
        Buffer.byteLength(JSON.stringify(req.body)) > QUERY_LIMITS.bytes
      ) {
        res.status(400).json({ errors: [{ message: 'Expected a bounded JSON POST request.' }] });
        return;
      }
      // Express has parsed the body already. Yoga consumes a reconstructed request
      // here rather than re-reading the drained IncomingMessage stream.
      const response = await yoga.fetch(
        'http://redbox.local/graphql',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Accept: 'application/graphql-response+json' },
          body: JSON.stringify(req.body),
        },
        { caller }
      );
      sendBounded(res, response.status, await response.text());
    },
    projection: async (req: Request, res: Response): Promise<void> => {
      const caller = callerFromRequest(req, res);
      if (!caller) return;
      const oid = req.params.oid;
      const fields = req.query.fields;
      if (typeof oid !== 'string' || !oid || oid.length > 256 || (fields !== undefined && typeof fields !== 'string')) {
        res.status(400).json({ errors: [{ message: 'Invalid metadata projection request.' }] });
        return;
      }
      try {
        const record = await readAuthorizedRecord(ports, caller, oid);
        const data = projectMetadata(record.metadata, fields);
        sendBounded(res, 200, JSON.stringify({ data, meta: { oid: record.redboxOid } }));
      } catch (error) {
        if (error instanceof ReadError || error instanceof ProjectionError) {
          res.status(error instanceof ReadError ? error.status : 400).json({ errors: [{ message: error.message }] });
          return;
        }
        res.status(500).json({ errors: [{ message: 'Metadata read failed.' }] });
      }
    },
  };
}
