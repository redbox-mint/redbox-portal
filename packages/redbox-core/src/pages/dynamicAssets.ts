import { brandRoleNames } from '../BrandRoleAuthorization.js';
import type { TemplateCompileInput } from '@researchdatabox/sails-ng-common';
import { buildKeyString } from '@researchdatabox/sails-ng-common';
import { referenceValue as singleHttpResult } from '../http/actions/reference.js';
import type { PageArtifacts } from './Artifacts.js';
import type { Services as Templates } from './Templates.js';
import { clientConfiguration, type ClientConfigurationInput } from './clientConfiguration.js';
import { BrandingModel } from '../model/storage/BrandingModel.js';
import { hasEditAccess, hasViewAccess } from '../records/access.js';
import type { Forms } from '../forms/Forms.js';
import type { Services as Dashboards } from '../dashboards/DashboardTypes.js';
import type { Services as Reports } from '../queries/Reports.js';
import type { BrowserPageInput } from './browser.js';
import type { FastifyRequest, FastifyReply } from 'fastify';
import { userFromActor } from '../http/actors.js';
import { requestContext } from '../http/context.js';
import { sendAssetBytes, assetMediaType } from '../http/fastify/assets.js';
export interface DynamicPageAssetsInput extends Pick<BrowserPageInput, 'loadRecord' | 'canCreate'> {
  artifacts: PageArtifacts;
  config: ClientConfigurationInput & { reusableFormDefinitions?: Parameters<Forms['extractRawTemplates']>[4] };
  defaultBrand: string;
  defaultPortal: string;
  forms: Pick<Forms, 'getFormByStartingWorkflowStep' | 'getForm' | 'extractRawTemplates'>;
  dashboards: Pick<Dashboards.DashboardTypes, 'extractDashboardTemplates' | 'extractDashboardViewTemplates'>;
  reports: Pick<Reports.Reports, 'extractReportTemplates'>;
  templates: Templates.Template;
}

export function renderCompiledItems(
  input: Pick<DynamicPageAssetsInput, 'artifacts' | 'templates'>,
  brand: string,
  portal: string,
  entries: TemplateCompileInput[]
): string {
  const file = input.artifacts.view('dynamicScriptAsset', brand, portal);
  if (!file) throw new Error('Required script artifact missing.');
  return input.artifacts.render(file, {
    entries: input.templates
      .buildClientMapping(entries)
      .map(entry => ({ key: buildKeyString(entry.key), value: entry.value })),
  });
}
export async function deliverDynamicAsset(
  req: FastifyRequest,
  res: FastifyReply,
  input: DynamicPageAssetsInput,
  action: string
) {
  const context = requestContext(req),
    { brand, portal, actor } = context;
  const params = req.params as Record<string, unknown>;
  const query = req.query as Record<string, unknown>;
  req.session.branding = brand.name;
  req.session.portal = portal;
  if (action === 'get') {
    if (params.asset !== 'apiClientConfig' && params.asset !== 'apiClientConfig.json') {
      res.code(404).send();
      return;
    }
    sendAssetBytes(
      req,
      res.type('application/json'),
      JSON.stringify(
        clientConfiguration(input.config, brand.name!, portal, String(Reflect.get(req.session, 'langCode') ?? 'en'))
      )
    );
    return;
  }
  const modelBrand = Object.assign(new BrandingModel(), brand);
  if (Object.values(query).some(value => typeof value !== 'string')) {
    res.code(400).send();
    return;
  }
  const p = (name: string) => String(params[name] ?? query[name] ?? '');
  let entries: TemplateCompileInput[] = [];
  if (action === 'getFormCompiledItems') {
    const oid = p('oid'),
      edit = p('edit') === 'true';
    const record = oid ? await input.loadRecord(oid) : null;
    const roles = actor!.roles.map(role => ({ ...role, branding: { id: role.brandId } }));
    if (oid && (!record || record.metaMetadata.brandId !== brand.id)) {
      res.code(404).send();
      return;
    }
    if (
      record
        ? !(edit ? hasEditAccess : hasViewAccess)(modelBrand, { ...actor, roles }, roles, record)
        : !(await input.canCreate(context, p('recordType')))
    ) {
      res.code(403).send();
      return;
    }
    const form = record
      ? await input.forms.getForm(modelBrand, '', edit, '', record)
      : await singleHttpResult(input.forms.getFormByStartingWorkflowStep(modelBrand, p('recordType'), edit));
    if (!form?.configuration) {
      res.code(404).send();
      return;
    }
    entries = await input.forms.extractRawTemplates(
      form.configuration,
      edit ? 'edit' : 'view',
      brandRoleNames(brand, { roles }),
      record?.metadata ?? null,
      input.config.reusableFormDefinitions,
      {brand:modelBrand,user:userFromActor(actor!),record:record ?? undefined}
    );
  } else if (action === 'getAdminReportTemplates') {
    entries = await input.reports.extractReportTemplates(modelBrand, p('reportName'));
  } else {
    try {
      entries =
        action === 'getRecordDashboardTemplates'
          ? await input.dashboards.extractDashboardTemplates(
              modelBrand,
              p('recordType'),
              p('workflowStage'),
              p('settingsFingerprint') || undefined
            )
          : await input.dashboards.extractDashboardViewTemplates(
              modelBrand,
              p('dashboardView'),
              p('stepName'),
              p('settingsFingerprint') || undefined
            );
    } catch (error) {
      const status = (error as { status?: number }).status;
      if (status === 409 || status === 503) {
        sendAssetBytes(req, res.code(status), (error as Error).message);
        return;
      }
      throw error;
    }
  }
  sendAssetBytes(
    req,
    assetMediaType(res, 'text/javascript'),
    renderCompiledItems(input, brand.name!, portal, entries)
  );
}
