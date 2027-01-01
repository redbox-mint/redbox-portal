import type { MongoCollection } from '@prisma/orm-mongo/orm';
import type { Contract } from '../prisma/generated/contract.js';
import type { CorePrismaClient } from '../prisma/client.js';
import { prismaModelValues } from '../prisma/modelValues.js';
import { prismaModelFilter } from '../prisma/modelFilter.js';
import { projectReferenceFields } from './selection.js';
import { coercePersistenceQueryScalar, persistenceQueryFields } from '../scalars.js';
import type { ReferenceCollection } from './physical.js';
import type {
  ReferenceRepositories,
  Definition,
  DefinitionValues,
  FormDefinition,
  BrandedDefinition,
  WorkflowDefinition,
  DashboardDefinition,
  ReportDefinitionRow,
  NamedQueryDefinitionRow,
  SavedGridRow,
} from './ReferenceRepositories.js';
import { formEditorOverrideKey } from './ReferenceRepositories.js';
import {
  referenceFields,
  referenceId as id,
  encodeReference,
  decodeReference,
  referenceOperation,
} from './physical.js';

export interface ReferenceDocuments {
  list(
    collection: ReferenceCollection,
    where: DefinitionValues,
    page?: { sort: Record<string, 1 | -1>; rows: number }
  ): Promise<DefinitionValues[]>;
  find(collection: ReferenceCollection, where: DefinitionValues): Promise<DefinitionValues | null>;
  create(collection: ReferenceCollection, values: DefinitionValues): Promise<DefinitionValues>;
  update(
    collection: ReferenceCollection,
    where: DefinitionValues,
    values: DefinitionValues
  ): Promise<DefinitionValues | null>;
  delete(collection: ReferenceCollection, where: DefinitionValues, many: boolean): Promise<DefinitionValues | null>;
}

export function prismaReferenceRepositories(client: CorePrismaClient): ReferenceRepositories {
  // A union of model handles shares one Prisma collection API; its decoded row type is the model union.
  const model = (name: ReferenceCollection) =>
    client.orm[name] as MongoCollection<
      Contract,
      | 'ThemeConfig'
      | 'Form'
      | 'RecordType'
      | 'WorkflowStep'
      | 'DashboardType'
      | 'RBReport'
      | 'SavedGrid'
      | 'NamedQuery'
      | 'WorkspaceType'
    >;
  return referenceRepositories({
    list: (collection, where, page) => {
      const query = model(collection).where(prismaModelFilter(where));
      return (page ? query.orderBy(page.sort).limit(page.rows) : query).all().toArray();
    },
    find: (collection, where) => model(collection).where(prismaModelFilter(where)).first(),
    create: (collection, values) => model(collection).create(prismaModelValues(values)),
    update: (collection, where, values) =>
      model(collection).where(prismaModelFilter(where)).update(prismaModelValues(values)),
    async delete(collection, where, many) {
      const query = model(collection).where(prismaModelFilter(where));
      if (!many) return query.delete();
      await query.deleteAndCount();
      return null;
    },
  });
}

const gridRow = (row: DefinitionValues) => decodeReference<SavedGridRow>('savedgrid', row, true)!;

export function referenceRepositories(documents: ReferenceDocuments): ReferenceRepositories {
  const list = async <T extends Definition>(
    collection: ReferenceCollection,
    where: DefinitionValues,
    fields?: readonly string[] | null
  ): Promise<T[]> =>
    (await documents.list(collection, where)).map(row =>
      projectReferenceFields(decodeReference<T>(collection, row, true)!, fields)
    );
  const one = async <T extends Definition>(
    collection: ReferenceCollection,
    where: DefinitionValues,
    fields?: readonly string[] | null
  ): Promise<T | null> => {
    const row = decodeReference<T>(collection, await documents.find(collection, where), true);
    return row ? projectReferenceFields(row, fields) : null;
  };
  const create = async <T extends Definition>(collection: ReferenceCollection, values: DefinitionValues): Promise<T> =>
    decodeReference<T>(collection, await documents.create(collection, encodeReference(collection, values)), true)!;
  const patch = async <T extends Definition>(
    collection: ReferenceCollection,
    where: DefinitionValues,
    values: DefinitionValues
  ): Promise<T | null> =>
    decodeReference<T>(
      collection,
      await documents.update(collection, where, encodeReference(collection, values, true)),
      true
    );
  const remove = async (collection: ReferenceCollection, where: DefinitionValues, many = true): Promise<void> => {
    await documents.delete(collection, where, many);
  };
  const consolidate =
    (collection: 'recordtype' | 'form' | 'workflowstep') => (kept: string, removed: readonly string[]) =>
      referenceOperation(async () => {
        if (!removed.length) return;
        const duplicates = { $in: removed.map(id) };
        if (collection !== 'workflowstep') {
          const field = collection === 'form' ? 'form' : 'recordType';
          const steps = await list<WorkflowDefinition>('workflowstep', { [field]: duplicates });
          for (const step of steps) {
            // A concurrent refresh may already have rebound or removed this stage.
            await patch('workflowstep', { _id: id(step.id), [field]: duplicates }, { [field]: kept });
          }
        }
        await remove(collection, { _id: duplicates });
      });
  const byBrand = (branding: string) => ({ branding: id(branding) });
  const byKey = (key: string) => ({ key: coercePersistenceQueryScalar(key, 'string') });
  return {
    themes: {
      list: () => referenceOperation(() => list<Definition>('themeconfig', {})),
      findByName: name =>
        referenceOperation(() =>
          one<Definition>('themeconfig', { name: coercePersistenceQueryScalar(name, 'string') })
        ),
      reviseDefinition: (identity, values) =>
        referenceOperation(() => patch<Definition>('themeconfig', { _id: id(identity) }, values)),
      createDefinition: values => referenceOperation(() => create<Definition>('themeconfig', values)),
    },
    forms: {
      consolidate: consolidate('form'),
      list: branding =>
        referenceOperation(() => list<FormDefinition>('form', branding === undefined ? {} : byBrand(branding))),
      listByName: (name, branding) =>
        referenceOperation(() =>
          list<FormDefinition>('form', { ...persistenceQueryFields({ name }), ...byBrand(branding) })
        ),
      findByName: (name, branding) =>
        referenceOperation(() =>
          one<FormDefinition>('form', {
            ...persistenceQueryFields({ name }),
            ...(branding === undefined ? {} : byBrand(branding)),
          })
        ),
      findByIds: ids => referenceOperation(() => list<FormDefinition>('form', { _id: { $in: ids.map(id) } })),
      removeByName: (name, branding) =>
        referenceOperation(async () => {
          const row = await one<FormDefinition>('form', { ...persistenceQueryFields({ name }), ...byBrand(branding) });
          if (row) await remove('form', { _id: id(row.id) }, false);
        }),
      createDefinition: values => referenceOperation(() => create<FormDefinition>('form', values)),
      replaceConfiguration: (form, configuration, overridden) =>
        referenceOperation(() =>
          patch<FormDefinition>(
            'form',
            { _id: id(form.id), ...byBrand(form.branding), updatedAt: form.updatedAt ?? null },
            {
              configuration: overridden ? { ...configuration, [formEditorOverrideKey]: true } : configuration,
              updatedAt: new Date(Math.max(Date.now(), (Date.parse(form.updatedAt ?? '') || 0) + 1)).toISOString(),
            }
          )
        ),
    },
    recordTypes: {
      consolidate: consolidate('recordtype'),
      listForBrand: (branding, fields) =>
        referenceOperation(() => list<BrandedDefinition>('recordtype', byBrand(branding), fields)),
      findByName: (branding, name, fields) =>
        referenceOperation(() =>
          one<BrandedDefinition>('recordtype', { ...byBrand(branding), ...persistenceQueryFields({ name }) }, fields)
        ),
      findByKey: key => referenceOperation(() => one<BrandedDefinition>('recordtype', byKey(key))),
      reviseDefinition: (identity, values) =>
        referenceOperation(() => patch<BrandedDefinition>('recordtype', { _id: id(identity) }, values)),
      removeForBrand: branding => referenceOperation(() => remove('recordtype', byBrand(branding))),
      createDefinition: values => referenceOperation(() => create<BrandedDefinition>('recordtype', values)),
    },
    workflows: {
      consolidate: consolidate('workflowstep'),
      reviseDefinition: (identity, values) =>
        referenceOperation(() => patch<WorkflowDefinition>('workflowstep', { _id: id(identity) }, values)),
      listAll: () => referenceOperation(() => list<WorkflowDefinition>('workflowstep', {})),
      listForRecordType: (recordType, includeHidden = true) =>
        referenceOperation(() =>
          list<WorkflowDefinition>('workflowstep', {
            recordType: id(recordType),
            ...(includeHidden ? {} : { hidden: { $ne: true } }),
          })
        ),
      findByName: (recordType, name) =>
        referenceOperation(() =>
          one<WorkflowDefinition>('workflowstep', { recordType: id(recordType), ...persistenceQueryFields({ name }) })
        ),
      findStarting: recordType =>
        referenceOperation(() =>
          one<WorkflowDefinition>('workflowstep', { recordType: id(recordType), starting: true })
        ),
      attachForm: (identity, form, config) =>
        referenceOperation(async () => {
          const row = await patch<WorkflowDefinition>(
            'workflowstep',
            { _id: id(identity) },
            { form, ...(config ? { config } : {}) }
          );
          return row ? [row] : [];
        }),
      removeAllForBootstrap: () =>
        referenceOperation(async () => {
          await remove('workflowstep', { _id: { $exists: true } });
        }),
      createDefinition: values => referenceOperation(() => create<WorkflowDefinition>('workflowstep', values)),
    },
    dashboardTypes: {
      listForBrand: branding => referenceOperation(() => list<DashboardDefinition>('dashboardtype', byBrand(branding))),
      findByName: (branding, name) =>
        referenceOperation(() =>
          one<DashboardDefinition>('dashboardtype', { ...byBrand(branding), ...persistenceQueryFields({ name }) })
        ),
      reviseDefinition: (branding, name, values) =>
        referenceOperation(async () => {
          const where = { ...byBrand(branding), ...persistenceQueryFields({ name }) };
          // Validate submitted fields even if no definition matches, without merging a read into the patch.
          const submitted = encodeReference('dashboardtype', values, true);
          return decodeReference<DashboardDefinition>(
            'dashboardtype',
            await documents.update('dashboardtype', where, submitted),
            true
          );
        }),
      removeForBrand: (branding, name) =>
        referenceOperation(() =>
          remove('dashboardtype', {
            ...byBrand(branding),
            ...(name === undefined ? {} : persistenceQueryFields({ name })),
          })
        ),
      createDefinition: values => referenceOperation(() => create<DashboardDefinition>('dashboardtype', values)),
    },
    reports: {
      listForBrand: branding => referenceOperation(() => list<ReportDefinitionRow>('report', byBrand(branding))),
      findByKey: key => referenceOperation(() => one<ReportDefinitionRow>('report', byKey(key))),
      reviseDefinition: (key, values) =>
        referenceOperation(() => patch<ReportDefinitionRow>('report', byKey(key), values)),
      removeByKey: key => referenceOperation(() => remove('report', byKey(key), false)),
      createDefinition: values => referenceOperation(() => create<ReportDefinitionRow>('report', values)),
    },
    savedGrids: {
      list: (scope, after, { q, mode } = {}) =>
        referenceOperation(async () => {
          const literal = q?.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
          const match = { $regex: literal, $options: 'i' };
          const rows = await documents.list(
            'savedgrid',
            {
              ...scope,
              ...(after ? { _id: { $gt: after } } : {}),
              ...(mode ? { 'definition.mode': mode === 'graphql' ? mode : { $ne: 'graphql' } } : {}),
              ...(literal ? { $or: [{ 'definition.name': match }, { 'definition.recordType': match }] } : {}),
            },
            { sort: { _id: 1 }, rows: 101 }
          );
          return rows.map(gridRow);
        }),
      findByIds: (scope, ids) =>
        referenceOperation(async () =>
          (await documents.list('savedgrid', { ...scope, _id: { $in: ids.map(id) } })).map(gridRow)
        ),
      create: (scope, values) =>
        referenceOperation(async () =>
          gridRow(
            await documents.create('savedgrid', encodeReference('savedgrid', { ...values, ...scope, revision: 1 }))
          )
        ),
      update: (scope, identity, revision, values) =>
        referenceOperation(async () => {
          const row = await documents.update(
            'savedgrid',
            { ...scope, _id: id(identity), revision },
            encodeReference('savedgrid', { ...values, revision: revision + 1 }, true)
          );
          return row && gridRow(row);
        }),
      remove: (scope, identity, revision) =>
        referenceOperation(
          async () => !!(await documents.delete('savedgrid', { ...scope, _id: id(identity), revision }, false))
        ),
    },
    namedQueries: {
      listForBrand: branding =>
        referenceOperation(() => list<NamedQueryDefinitionRow>('namedquery', byBrand(branding))),
      findByKey: key => referenceOperation(() => one<NamedQueryDefinitionRow>('namedquery', byKey(key))),
      reviseDefinition: (key, values, reviewed) =>
        referenceOperation(() => {
          const where: DefinitionValues = byKey(key);
          if (reviewed) {
            // Compare the actual reviewed payload in the write. Timestamp precision alone
            // cannot distinguish two edits in the same millisecond.
            where._id = id(reviewed.id);
            where.branding = id(reviewed.branding);
            for (const field of Object.keys(referenceFields.namedquery)) {
              if (field !== 'key' && field !== 'branding') where[field] = reviewed[field] ?? null;
            }
          }
          return patch<NamedQueryDefinitionRow>('namedquery', where, values);
        }),
      removeByKey: key =>
        referenceOperation(async () =>
          decodeReference<NamedQueryDefinitionRow>(
            'namedquery',
            await documents.delete('namedquery', byKey(key), false),
            true
          )
        ),
      createDefinition: values => referenceOperation(() => create<NamedQueryDefinitionRow>('namedquery', values)),
    },
    workspaceTypes: {
      listForBrand: branding => referenceOperation(() => list<BrandedDefinition>('workspacetype', byBrand(branding))),
      findByName: (branding, name) =>
        referenceOperation(() =>
          one<BrandedDefinition>('workspacetype', { ...byBrand(branding), ...persistenceQueryFields({ name }) })
        ),
      setLogo: (identity, logo) =>
        referenceOperation(async () => {
          await patch<BrandedDefinition>('workspacetype', { _id: id(identity) }, { logo });
        }),
      removeForBrand: branding => referenceOperation(() => remove('workspacetype', byBrand(branding))),
      createDefinition: values => referenceOperation(() => create<BrandedDefinition>('workspacetype', values)),
    },
    async workflowForms(recordType) {
      const steps = await this.workflows.listForRecordType(recordType);
      const forms = await this.forms.findByIds([
        ...new Set(steps.map(step => step.form).filter((value): value is string => Boolean(value))),
      ]);
      const byId = new Map(forms.map(form => [form.id, form]));
      return steps.map(step => ({ ...step, form: step.form ? (byId.get(step.form) ?? null) : null }));
    },
  };
}
