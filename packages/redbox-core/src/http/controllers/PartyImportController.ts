import { randomUUID } from 'node:crypto';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { defineController } from '../controllers.js';
import { readAction } from '../fastify/readActions.js';
import { resolvedRequestContract } from '../fastify/validation.js';
import { referenceData, referenceErrors, referenceValidationErrors } from '../actions/reference.js';
import { integrationAdministratorPrelude } from '../actions/integrationGuard.js';
import { userFromActor } from '../actors.js';
import { BrandingModel } from '../../model/storage/BrandingModel.js';
import type { CacheEntryRepository, PartyImportClaims } from '../../persistence/cache/CacheEntryRepository.js';
import { PartyImport, PartyImportError, partyImportHash, type PartyImportInput } from '../../records/PartyImport.js';
import { validateApiRouteRequest } from '../../api-routes/validation.js';
import { partyImportInput } from '../../api-routes/groups/party-import.js';

declare module 'fastify' {
  interface Session {
    partyImport?: { token: string; hash: string; expires: number };
  }
}

const lifetime = 15 * 60;
interface Input extends PartyImportInput {
  readonly store: CacheEntryRepository & PartyImportClaims;
}

export class PartyImportController {
  private readonly service: PartyImport;
  constructor(private readonly input: Input) {
    this.service = new PartyImport(input);
  }

  inspect(request: FastifyRequest, reply: FastifyReply) {
    return this.run('inspect', request, reply);
  }

  preview(request: FastifyRequest, reply: FastifyReply) {
    return this.run('preview', request, reply);
  }

  apply(request: FastifyRequest, reply: FastifyReply) {
    return this.run('apply', request, reply);
  }

  private run(action: 'inspect' | 'preview' | 'apply', request: FastifyRequest, reply: FastifyReply) {
    const contract = resolvedRequestContract(request);
    return readAction(
      request,
      reply,
      async facts => {
        const refusal = integrationAdministratorPrelude(facts);
        if (refusal) return refusal;
        const actor = facts.context.actor!;
        if (request.headers.authorization !== undefined || request.session?.get('passport')?.user !== actor.id)
          return referenceErrors(facts, 403, [{ detail: 'Administrator session required' }]);
        const valid = validateApiRouteRequest(facts, contract);
        if (!valid.valid) return referenceValidationErrors(facts, valid.issues);
        const raw = contract.request?.body?.content['application/json']?.schema?.safeParse(request.body);
        if (!raw?.success) throw new PartyImportError(400, 'invalid-import');
        const body = raw.data as { csv: string; mapping?: unknown; token?: string };
        if (action === 'inspect') return referenceData(facts, await this.service.inspect(body.csv));

        const input = partyImportInput.parse({ csv: body.csv, mapping: body.mapping });
        const brand = Object.assign(new BrandingModel(), facts.context.brand);
        const user = userFromActor(actor);
        const hash = partyImportHash(input, brand.id, actor.id);
        const store = this.input.store;
        if (action === 'preview') {
          const result = await this.service.preview(input.csv, input.mapping, brand, user);
          const token = randomUUID();
          const now = Math.floor(Date.now() / 1000);
          await store.expirePartyImports(now - lifetime);
          await store.create({ name: `party-import:${token}`, ts_added: now, data: { hash } });
          request.session.set('partyImport', { token, hash, expires: now + lifetime });
          await request.session.save();
          return referenceData(facts, { ...result, token });
        }

        const ticket = request.session.get('partyImport');
        if (
          !ticket ||
          ticket.expires <= Date.now() / 1000 ||
          ticket.hash !== hash ||
          ticket.token !== body.token ||
          !(await store.consumePartyImport(ticket.token, hash))
        )
          throw new PartyImportError(409, 'preview-required');
        // The conditional delete is the cross-process boundary. Persist the
        // session change before the first record write, including on lost replies.
        request.session.set('partyImport', undefined);
        await request.session.save();
        return referenceData(
          facts,
          await this.service.apply(input.csv, input.mapping, brand, user, facts.context.portal)
        );
      },
      (facts, error) => {
        const code = error instanceof PartyImportError ? error.code : 'import-failed';
        const status = error instanceof PartyImportError ? error.status : 500;
        return referenceErrors(facts, status, [{ code, detail: code }]);
      },
      true
    );
  }
}

export const partyImportController = defineController({
  name: 'PartyImportController',
  actions: ['inspect', 'preview', 'apply'],
  create: (input: Input) => new PartyImportController(input),
});
