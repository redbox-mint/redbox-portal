import type { PostgresqlPrismaClient } from '@researchdatabox/redbox-prisma-postgres';
import { postgresqlDocuments } from '../prisma/postgresqlDocuments.js';
import { generationFields } from './fields.js';
import { generationIndexes } from './indexes.js';
import { generationRepository } from './repository.js';

export function postgresqlGenerationRepository(prisma: PostgresqlPrismaClient) {
  const constraints: Record<string, string[]> = {};
  for (const index of generationIndexes) {
    if (index.unique) (constraints[index.collection] ??= []).push(index.collection + '_' + index.name);
  }
  const { documents, count } = postgresqlDocuments(
    prisma,
    generationFields,
    {
      generationbinding: row => prisma.orm.redbox.GenerationBinding.create(row),
      generationfieldprovenance: row => prisma.orm.redbox.GenerationFieldProvenance.create(row),
      generationmodelconnection: row => prisma.orm.redbox.GenerationModelConnection.create(row),
      generationmodeldeployment: row => prisma.orm.redbox.GenerationModelDeployment.create(row),
      generationprofile: row => prisma.orm.redbox.GenerationProfile.create(row),
      generationprofileversion: row => prisma.orm.redbox.GenerationProfileVersion.create(row),
      generationrun: row => prisma.orm.redbox.GenerationRun.create(row),
      generationrunartifact: row => prisma.orm.redbox.GenerationRunArtifact.create(row),
      knowledgechunk: row => prisma.orm.redbox.KnowledgeChunk.create(row),
      knowledgecollection: row => prisma.orm.redbox.KnowledgeCollection.create(row),
      knowledgecollectionversion: row => prisma.orm.redbox.KnowledgeCollectionVersion.create(row),
      knowledgedocument: row => prisma.orm.redbox.KnowledgeDocument.create(row),
    },
    constraints,
    'A generation entry with this key already exists.'
  );
  return generationRepository({ ...documents, count });
}
