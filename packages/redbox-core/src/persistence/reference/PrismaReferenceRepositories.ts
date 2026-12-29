import type { MongoCollection } from '@prisma/orm-mongo/orm';
import type { Contract } from '../prisma/generated/contract';
import type { CorePrismaClient } from '../prisma/client';
import { prismaModelFilter } from '../prisma/modelFilter';
import { prismaModelValues } from '../prisma/modelValues';
import { projectReferenceFields } from './selection';
import { coercePersistenceQueryScalar, persistenceQueryFields } from '../scalars';
import type { ReferenceCollection } from './physical';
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
} from './ReferenceRepositories';
import { formEditorOverrideKey } from './ReferenceRepositories';
import { referenceId as id, encodeReference, decodeReference, referenceOperation } from './physical';

export interface ReferenceDocuments {
  list(
    collection: ReferenceCollection,
    where: DefinitionValues,
    filter?: DefinitionValues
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
      | 'NamedQuery'
      | 'WorkspaceType'
    >;
  return referenceRepositories({
    async list(collection, where, filter) {
      // Model decoding drops historical hook settings on record types. Project the raw rows in the repository.
      if (collection === 'recordtype') {
        const plan = client.raw
          .collection('recordtype')
          .aggregate<DefinitionValues>([{ $match: where }])
          .build();
        return (await client.runtime()).query(plan).toArray();
      }
      let query = model(collection).where(prismaModelValues(where));
      if (filter) query = query.where(prismaModelFilter(filter));
      return query.all().toArray();
    },
    async find(collection, where) {
      if (collection === 'recordtype') {
        const plan = client.raw
          .collection('recordtype')
          .aggregate<DefinitionValues>([{ $match: where }, { $limit: 1 }])
          .build();
        return (await (await client.runtime()).query(plan).toArray())[0] ?? null;
      }
      return model(collection).where(prismaModelValues(where)).first();
    },
    create: (collection, values) => model(collection).create(prismaModelValues(values)),
    update: (collection, where, values) =>
      model(collection).where(prismaModelValues(where)).update(prismaModelValues(values)),
    async delete(collection, where, many) {
      const query = model(collection).where(prismaModelFilter(where));
      if (!many) return query.delete();
      await query.deleteAndCount();
      return null;
    },
  });
}

export function referenceRepositories(documents: ReferenceDocuments): ReferenceRepositories {
  const recordTypes = async (where: DefinitionValues, fields?: readonly string[] | null) =>
    (await documents.list('recordtype', where)).map(row =>
      projectReferenceFields(decodeReference<BrandedDefinition>('recordtype', row)!, fields)
    );
  const recordType = async (where: DefinitionValues, fields?: readonly string[] | null) => {
    const row = decodeReference<BrandedDefinition>('recordtype', await documents.find('recordtype', where));
    return row ? projectReferenceFields(row, fields) : null;
  };
  const list = async <T extends Definition>(
    collection: ReferenceCollection,
    where: DefinitionValues,
    fields?: readonly string[] | null,
    filter?: DefinitionValues
  ): Promise<T[]> => {
    return (await documents.list(collection, where, filter)).map(row =>
      projectReferenceFields(decodeReference<T>(collection, row, true)!, fields)
    );
  };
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
      removeDuplicate: identity => referenceOperation(() => remove('form', { _id: id(identity) }, false)),
      reviseDefinition: (identity, values) =>
        referenceOperation(() => patch<FormDefinition>('form', { _id: id(identity) }, values)),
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
      findByIds: ids =>
        referenceOperation(() => list<FormDefinition>('form', {}, undefined, { _id: { $in: ids.map(id) } })),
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
      removeDuplicate: identity => referenceOperation(() => remove('recordtype', { _id: id(identity) }, false)),
      listPartyTypes: () => referenceOperation(() => recordTypes({ name: 'party' })),
      listForBrand: (branding, fields) => referenceOperation(() => recordTypes(byBrand(branding), fields)),
      findByName: (branding, name, fields) =>
        referenceOperation(() => recordType({ ...byBrand(branding), ...persistenceQueryFields({ name }) }, fields)),
      findByKey: key => referenceOperation(() => recordType(byKey(key))),
      reviseDefinition: (identity, values) =>
        referenceOperation(async () => {
          const where = { _id: id(identity) };
          return (await patch('recordtype', where, values)) ? recordType(where) : null;
        }),
      removeForBrand: branding => referenceOperation(() => remove('recordtype', byBrand(branding))),
      createDefinition: values =>
        referenceOperation(async () => {
          const created = await create<BrandedDefinition>('recordtype', values);
          return (await recordType({ _id: id(created.id) })) ?? created;
        }),
    },
    workflows: {
      removeDuplicate: identity => referenceOperation(() => remove('workflowstep', { _id: id(identity) }, false)),
      reviseDefinition: (identity, values) =>
        referenceOperation(() => patch<WorkflowDefinition>('workflowstep', { _id: id(identity) }, values)),
      repointForms: (ids, target) =>
        referenceOperation(async () => {
          const steps = await list<WorkflowDefinition>('workflowstep', {}, undefined, { form: { $in: ids.map(id) } });
          for (const step of steps) {
            if (!(await patch('workflowstep', { _id: id(step.id), form: id(step.form) }, { form: target })))
              throw new Error('Workflow changed during form repair.');
          }
        }),
      listForRecordTypes: ids =>
        referenceOperation(() =>
          ids.length
            ? list<WorkflowDefinition>('workflowstep', {}, undefined, { recordType: { $in: ids.map(id) } })
            : Promise.resolve([])
        ),
      setStartingConfig: (expected, target) =>
        referenceOperation(() =>
          patch<WorkflowDefinition>(
            'workflowstep',
            {
              _id: id(expected.id),
              recordType: id(expected.recordType),
              starting: true,
              config: expected.config,
              form: expected.form ? id(expected.form) : null,
            },
            { config: { ...expected.config, form: target.name }, form: target.id }
          )
        ),
      listAll: () => referenceOperation(() => list<WorkflowDefinition>('workflowstep', {})),
      listForRecordType: (recordType, includeHidden = true) =>
        referenceOperation(() =>
          list<WorkflowDefinition>(
            'workflowstep',
            { recordType: id(recordType) },
            undefined,
            includeHidden ? undefined : { hidden: { $ne: true } }
          )
        ),
      findByName: (recordType, name) =>
        referenceOperation(() =>
          one<WorkflowDefinition>('workflowstep', { recordType: id(recordType), ...persistenceQueryFields({ name }) })
        ),
      findStarting: recordType =>
        referenceOperation(() =>
          one<WorkflowDefinition>('workflowstep', { recordType: id(recordType), starting: true })
        ),
      attachForm: (identity, form) =>
        referenceOperation(async () => {
          const row = await patch<WorkflowDefinition>('workflowstep', { _id: id(identity) }, { form });
          return row ? [row] : [];
        }),
      removeAllForBootstrap: () =>
        referenceOperation(async () => {
          // Prisma requires an explicit filter for this intentional all-workflow reset.
          await documents.delete('workflowstep', { _id: { $exists: true } }, true);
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
      reviseDefinition: (key, values, expected) =>
        referenceOperation(() => patch<ReportDefinitionRow>('report', { ...expected, ...byKey(key) }, values)),
      removeByKey: key => referenceOperation(() => remove('report', byKey(key), false)),
      createDefinition: values => referenceOperation(() => create<ReportDefinitionRow>('report', values)),
    },
    namedQueries: {
      listForBrand: branding =>
        referenceOperation(() => list<NamedQueryDefinitionRow>('namedquery', byBrand(branding))),
      findByKey: key => referenceOperation(() => one<NamedQueryDefinitionRow>('namedquery', byKey(key))),
      reviseDefinition: (key, values, expected) =>
        referenceOperation(() => patch<NamedQueryDefinitionRow>('namedquery', { ...expected, ...byKey(key) }, values)),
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
