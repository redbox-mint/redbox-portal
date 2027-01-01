import { apiRoute } from '../route-factory.js';
import {
  anyField,
  arrayField,
  objectField,
  responseField,
  stringField,
  validationOperationQueryField,
} from '../schemas/common.js';

const path = '/:branding/:portal/api/form-config';
const controller = 'webservice/FormConfigController';
const tags = ['FormConfig'];
const params = objectField({ name: stringField('Logical form name') }, ['name']);
const query = objectField({ locale: stringField('Locale for resolving translation keys') });
const configuration = anyField('Complete draft FormConfig definition');
const expectedRevision = stringField('Revision from the latest form read');
const additionalRoles = arrayField(stringField(), 'Other roles held by the simulated user');
const response = (description: string) => ({
  tags,
  summary: description,
  responses: { 200: responseField(anyField(description), description) },
});
const body = (properties: Parameters<typeof objectField>[0], required: string[]) => ({
  required: true,
  content: { 'application/json': { schema: objectField(properties, required) } },
});

export const formConfigApiRoutes = [
  apiRoute('get', path + '/forms', controller, 'list', {}, response('List installed forms and the component catalog')),
  apiRoute(
    'get',
    path + '/forms/:name',
    controller,
    'get',
    { params, query },
    response('Read a stored form and its registered default')
  ),
  apiRoute(
    'post',
    path + '/forms/:name/validate',
    controller,
    'validate',
    {
      params,
      query,
      body: body(
        { configuration, arrangement: anyField('Optional draft arrangement and affected definition pointers') },
        ['configuration']
      ),
    },
    response('Lint a draft form definition')
  ),
  apiRoute(
    'post',
    path + '/forms/:name/test',
    controller,
    'test',
    {
      params,
      query,
      body: body(
        {
          configuration,
          metadata: anyField('Sample record metadata'),
          recordType: stringField(),
          role: stringField(),
          additionalRoles,
          stage: stringField(),
          targetStep: stringField(),
          operation: validationOperationQueryField,
        },
        ['configuration', 'metadata', 'recordType', 'role']
      ),
    },
    response('Run authoritative validation of a sample record against a draft form')
  ),
  apiRoute(
    'put',
    path + '/forms/:name/save',
    controller,
    'save',
    { params, query, body: body({ configuration, expectedRevision }, ['configuration', 'expectedRevision']) },
    response('Replace a stored form definition with a revision check')
  ),
  apiRoute(
    'post',
    path + '/forms/:name/reset',
    controller,
    'reset',
    { params, query, body: body({ expectedRevision }, ['expectedRevision']) },
    response('Restore the registered form definition with a revision check')
  ),
];

/** Session-authenticated aliases for the Angular admin page. */
const browserPath = '/:branding/:portal/admin/form-config';
const draftToken = objectField({ token: stringField('Session-bound draft token') }, ['token']);
export const browserFormConfigRoutes = [
  ...formConfigApiRoutes.map(route => ({
    ...route,
    path: route.path.replace('/api/', '/admin/'),
    controller: 'FormConfigController',
  })),
  apiRoute(
    'post',
    browserPath + '/forms/:name/draft-preview',
    'FormConfigController',
    'prepareDraftPreview',
    {
      params,
      body: body({ configuration, mode: stringField(), role: stringField(), additionalRoles, sample: anyField() }, [
        'configuration',
        'mode',
        'role',
      ]),
    },
    response('Prepare an unsaved preview snapshot')
  ),
  apiRoute(
    'get',
    browserPath + '/draft-preview/:token/config',
    'FormConfigController',
    'draftPreviewConfig',
    { params: draftToken },
    response('Read the projected preview configuration')
  ),
  apiRoute(
    'get',
    browserPath + '/draft-preview/:token/sample',
    'FormConfigController',
    'draftPreviewSample',
    { params: draftToken },
    response('Read the preview sample answers')
  ),
  apiRoute(
    'get',
    browserPath + '/draft-preview/:token/compiled',
    'FormConfigController',
    'draftPreviewCompiled',
    { params: draftToken },
    {
      tags,
      summary: 'Read the compiled preview items',
      responses: {
        200: { description: 'Compiled JavaScript module', content: { 'text/javascript': { schema: stringField() } } },
      },
    }
  ),
];
