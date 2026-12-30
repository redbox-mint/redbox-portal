import type { FastifyRequest, FastifyReply } from 'fastify';
import type { Services } from '../../services/SavedGridService.js';
import { savedGridAction, savedGridFailure, type SavedGridAction } from '../actions/savedGrids.js';
import { defineController } from '../controllers.js';
import { readAction } from '../fastify/readActions.js';

export class SavedGridController {
  constructor(private readonly service: () => Services.SavedGrids) {}

  private run(action: SavedGridAction, request: FastifyRequest, reply: FastifyReply) {
    return readAction(request, reply, facts => savedGridAction(this.service(), action, facts), savedGridFailure);
  }
  list(request: FastifyRequest, reply: FastifyReply) {
    return this.run('list', request, reply);
  }
  schema(request: FastifyRequest, reply: FastifyReply) {
    return this.run('schema', request, reply);
  }
  stages(request: FastifyRequest, reply: FastifyReply) {
    return this.run('stages', request, reply);
  }
  read(request: FastifyRequest, reply: FastifyReply) {
    return this.run('read', request, reply);
  }
  create(request: FastifyRequest, reply: FastifyReply) {
    return this.run('create', request, reply);
  }
  update(request: FastifyRequest, reply: FastifyReply) {
    return this.run('update', request, reply);
  }
  remove(request: FastifyRequest, reply: FastifyReply) {
    return this.run('remove', request, reply);
  }
}
export const savedGridController = defineController({
  name: 'SavedGridController',
  actions: ['list', 'schema', 'stages', 'read', 'create', 'update', 'remove'],
  create: (input: () => Services.SavedGrids) => new SavedGridController(input),
});
