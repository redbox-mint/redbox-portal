import type { FastifyRequest, FastifyReply } from 'fastify';
import { defineController } from '../controllers';
import { emailAction, type EmailInput } from '../actions/emailEditor';
import { gridAction, type GridInput } from '../actions/gridEditor';

export class SavedGridController {
  constructor(private readonly services: GridInput) {}
  list(request: FastifyRequest, reply: FastifyReply) {
    return gridAction(this.services, 'list', request, reply);
  }
  create(request: FastifyRequest, reply: FastifyReply) {
    return gridAction(this.services, 'create', request, reply);
  }
  schema(request: FastifyRequest, reply: FastifyReply) {
    return gridAction(this.services, 'schema', request, reply);
  }
  stages(request: FastifyRequest, reply: FastifyReply) {
    return gridAction(this.services, 'stages', request, reply);
  }
  read(request: FastifyRequest, reply: FastifyReply) {
    return gridAction(this.services, 'read', request, reply);
  }
  update(request: FastifyRequest, reply: FastifyReply) {
    return gridAction(this.services, 'update', request, reply);
  }
  remove(request: FastifyRequest, reply: FastifyReply) {
    return gridAction(this.services, 'remove', request, reply);
  }
}
export const savedGridController = defineController({
  name: 'SavedGridController',
  requires: ['portal-pages'],
  actions: ['list', 'create', 'schema', 'stages', 'read', 'update', 'remove'],
  create: (input: GridInput) => new SavedGridController(input),
});

export class EmailEditorController {
  constructor(private readonly services: EmailInput) {}
  schemaTargets(request: FastifyRequest, reply: FastifyReply) {
    return emailAction(this.services, 'schemaTargets', request, reply);
  }
  contextSchema(request: FastifyRequest, reply: FastifyReply) {
    return emailAction(this.services, 'contextSchema', request, reply);
  }
  previewFrame(request: FastifyRequest, reply: FastifyReply) {
    return emailAction(this.services, 'previewFrame', request, reply);
  }
  catalogue(request: FastifyRequest, reply: FastifyReply) {
    return emailAction(this.services, 'catalogue', request, reply);
  }
  editor(request: FastifyRequest, reply: FastifyReply) {
    return emailAction(this.services, 'editor', request, reply);
  }
  saveDraft(request: FastifyRequest, reply: FastifyReply) {
    return emailAction(this.services, 'saveDraft', request, reply);
  }
  discardDraft(request: FastifyRequest, reply: FastifyReply) {
    return emailAction(this.services, 'discardDraft', request, reply);
  }
  fromDefault(request: FastifyRequest, reply: FastifyReply) {
    return emailAction(this.services, 'fromDefault', request, reply);
  }
  validate(request: FastifyRequest, reply: FastifyReply) {
    return emailAction(this.services, 'validate', request, reply);
  }
  preview(request: FastifyRequest, reply: FastifyReply) {
    return emailAction(this.services, 'preview', request, reply);
  }
  searchRecords(request: FastifyRequest, reply: FastifyReply) {
    return emailAction(this.services, 'searchRecords', request, reply);
  }
  recordContext(request: FastifyRequest, reply: FastifyReply) {
    return emailAction(this.services, 'recordContext', request, reply);
  }
  publish(request: FastifyRequest, reply: FastifyReply) {
    return emailAction(this.services, 'publish', request, reply);
  }
  reset(request: FastifyRequest, reply: FastifyReply) {
    return emailAction(this.services, 'reset', request, reply);
  }
  history(request: FastifyRequest, reply: FastifyReply) {
    return emailAction(this.services, 'history', request, reply);
  }
  historyVersion(request: FastifyRequest, reply: FastifyReply) {
    return emailAction(this.services, 'historyVersion', request, reply);
  }
  restore(request: FastifyRequest, reply: FastifyReply) {
    return emailAction(this.services, 'restore', request, reply);
  }
}
