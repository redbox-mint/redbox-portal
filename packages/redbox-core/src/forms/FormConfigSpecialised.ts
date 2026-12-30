import { configText } from './config-text.js';
import {
  FormOverride,
  formArrangementPath,
  pdfVersionAccess,
  pdfVersionSourceKind,
  type PdfVersionAccess,
  type AvailableFormComponentDefinitionFrames,
  type ILogger,
  type LookupProviders,
  type LookupProvider,
  type ReusableFormDefinitions,
  type SharedField,
} from '@researchdatabox/sails-ng-common';
import type { VocabConfig } from '../config/vocab.config.js';
import type { NamedQueryRepository } from '../persistence/reference/ReferenceRepositories.js';
import { formObject } from './FormConfigLint.js';

const providerNames: Record<string, string> = {
  ror: 'Research Organization Registry',
  funding: 'Funding grants',
  listParties: 'Party records',
  listRDMPRecords: 'Research data management plans',
  listUsers: 'User accounts',
  listDRRecords: 'Data records',
  listDPRecords: 'Data publications',
  listEmbargoedDPRecords: 'Embargoed data publications',
  listDraftInactiveRDMPRecords: 'Inactive draft plans',
  listWorkspaceRecords: 'Workspace records',
};

const knownSolrFields: Record<string, Record<string, string>> = {
  ror: { display_name: 'Organisation name' },
  funding: { title: 'Grant title' },
};

const fieldNames: Record<string, string> = {
  display_name: 'Organisation name',
  fullName: 'Full name',
  l_fullName: 'Lowercase full name',
  givenName: 'Given name',
  surname: 'Surname',
  orcid: 'ORCID',
  oid: 'ReDBox record identifier',
  contributor_ci: 'Chief investigator name',
  contributor_data_manager: 'Data manager name',
  email: 'Email address',
  type: 'Account type',
};

const words = (key: string) => key.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/[_-]/g, ' ');
const humanize = (key: string) => {
  const label = words(key);
  return label.charAt(0).toUpperCase() + label.slice(1);
};

export async function lookupProviderCatalog(
  brand: string,
  config: Pick<VocabConfig, 'external' | 'queries' | 'services'> | undefined,
  namedQueries: Pick<NamedQueryRepository, 'findByKey'> | undefined,
  vocabularies: readonly {
    id: string;
    name: string;
    slug: string;
    vocabularySearch?: LookupProvider['vocabularySearch'];
  }[]
): Promise<LookupProviders> {
  const vocabulary = Object.fromEntries(
    vocabularies.flatMap(({ id, name, slug, vocabularySearch }) =>
      [id, slug].map(key => [key, { name, fields: { label: 'Entry label', value: 'Entry code' }, vocabularySearch }])
    )
  );
  const external = Object.fromEntries<LookupProvider>(
    Object.keys(config?.external ?? {}).map<[string, LookupProvider]>(id => [
      id,
      id === 'geonames'
        ? { name: 'GeoNames Places', fields: { utf8_name: 'Place name' }, resultPath: 'response.docs' }
        : id === 'geonamesCountries'
          ? { name: 'GeoNames Countries', fields: { utf8_name: 'Country name' }, resultPath: 'response.docs' }
          : { name: humanize(id), fields: Object.create(null) as Record<string, string> },
    ])
  );
  const service = Object.fromEntries(
    Object.entries(config?.services ?? {}).map(([id, provider]) => {
      const datacite = provider.serviceName === 'DoiService' && provider.methodName === 'lookupDataciteDois';
      const options = provider.options;
      const value = datacite
        ? options?.valueField === 'url'
          ? 'URL'
          : options?.valueField === 'id'
            ? 'DataCite record identifier'
            : 'DOI'
        : 'Provider value';
      const rawFields: Record<string, [string, string]> = {
        titles: ['attributes.titles[0].title', 'First title'],
        publisher: ['attributes.publisher', 'Publisher'],
        publicationYear: ['attributes.publicationYear', 'Publication year'],
        types: ['attributes.types.resourceType', 'Resource type'],
        url: ['attributes.url', 'URL'],
        doi: ['attributes.doi', 'DOI'],
      };
      const raw =
        datacite && options?.includeRaw !== false
          ? Object.fromEntries(
              Object.entries(rawFields)
                .filter(([key]) => !Array.isArray(options?.fields) || options.fields.includes(key))
                .map(([, field]) => field)
            )
          : {};
      return [
        id,
        {
          name: datacite ? 'DataCite DOI search' : humanize(id),
          fields: { label: datacite ? 'Citation' : 'Provider label', value, ...raw },
        },
      ];
    })
  );
  const mappedFields = (mapping: object, prefix = '') =>
    Object.fromEntries(
      Object.keys(mapping).map(key => [
        prefix + key,
        prefix && key === 'oid'
          ? 'Metadata record identifier'
          : Object.hasOwn(fieldNames, key)
            ? fieldNames[key]
            : humanize(key),
      ])
    );
  const namedQuery: LookupProviders['namedQuery'] = Object.fromEntries(
    (
      await Promise.all(
        Object.entries(config?.queries ?? {}).map(async ([id, query]) => {
          const target = query.databaseQuery?.queryName?.trim();
          const row =
            query.querySource === 'database' && target
              ? await namedQueries?.findByKey(brand + '_' + target)
              : undefined;
          if (
            query.querySource === 'database'
              ? !row
              : query.querySource !== 'solr' || !query.searchQuery?.searchCore?.trim()
          )
            return [];
          const name =
            (Object.hasOwn(providerNames, id) && providerNames[id]) ||
            (target && Object.hasOwn(providerNames, target) && providerNames[target]) ||
            humanize(id);
          if (query.resultObjectMapping)
            return [[id, { name, fields: mappedFields(query.resultObjectMapping) }]] as const;
          if (!row) {
            const fields = Object.hasOwn(knownSolrFields, id) ? knownSolrFields[id] : {};
            return [[id, { name, fields }]] as const;
          }
          let projection: unknown;
          try {
            projection =
              typeof row.resultObjectMapping === 'string'
                ? JSON.parse(row.resultObjectMapping || '{}')
                : row.resultObjectMapping;
          } catch {
            return [];
          }
          const metadata = formObject(projection) ? projection : {};
          const users = row.collectionName === 'user';
          const fields = users
            ? {}
            : {
                oid: 'ReDBox record identifier',
                title: target === 'listRDMPRecords' ? 'Project name' : 'Record title',
              };
          return [
            [
              id,
              {
                name,
                fields: {
                  ...fields,
                  lastSaveDate: 'Last saved',
                  dateCreated: 'Date created',
                  ...mappedFields(
                    users && !Object.keys(metadata).length
                      ? { type: '', name: '', username: '', email: '', lastLogin: '' }
                      : metadata,
                    'metadata.'
                  ),
                },
              },
            ],
          ] as const;
        })
      )
    ).flat()
  );
  for (const [id, fields] of Object.entries(knownSolrFields)) {
    if (!Object.hasOwn(namedQuery, id)) namedQuery[id] = { name: providerNames[id], fields, available: false };
  }
  return { vocabulary, external, service, namedQuery };
}

export function inspectSharedFields(
  definitions: ReusableFormDefinitions,
  name: string,
  log: ILogger,
  overrides?: AvailableFormComponentDefinitionFrames
): SharedField[] {
  const expander = new FormOverride(log);
  const fields = (
    items: AvailableFormComponentDefinitionFrames[],
    parent: (string | null)[],
    repeatable = false,
    depth = 0,
    parentAccess?: PdfVersionAccess
  ): SharedField[] => {
    if (depth > 100) throw new Error('Shared fields are nested too deeply to inspect.');
    return expander.applyOverridesReusable(items, definitions).flatMap(item => {
      if (item.component.class === 'ReusableComponent')
        throw new Error('A nested shared definition could not be expanded.');
      const component = item.component;
      const config = formObject(component.config) ? component.config : {};
      const layout = formObject(item.layout?.config) ? item.layout.config : {};
      const label = configText(layout.label || config.label || item.name || '');
      const kind = pdfVersionSourceKind(item);
      const access = pdfVersionAccess(item, parentAccess);
      const path = formArrangementPath(
        parent,
        { ...item, model: item.model ?? kind, name: item.overrides?.replaceName ?? item.name },
        repeatable
      );
      const children = ['componentDefinitions', 'tabs', 'panels'].flatMap(key =>
        Array.isArray(config[key]) ? fields(config[key], path, false, depth + 1, access) : []
      );
      if (formObject(config.elementTemplate))
        children.push(
          ...fields(
            [config.elementTemplate as unknown as AvailableFormComponentDefinitionFrames],
            path,
            true,
            depth + 1,
            access
          )
        );
      return item.model || path.length > parent.length || children.length
        ? [
            {
              label,
              path,
              children,
              ...(item.name && { name: item.name, componentClass: component.class }),
              ...(kind && { pdfVersionSource: { kind, access } }),
              ...(item.layout?.class && { layoutClass: item.layout.class }),
            },
          ]
        : [];
    });
  };
  if (!Object.hasOwn(definitions, name)) return [];
  return fields(overrides ? [overrides] : definitions[name], []);
}
