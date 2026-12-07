import { Controllers, getRecordRenditionJob, listPreviousRecordRenditions, recordRepresentationRevision, type DatastreamService, type RecordsService } from '@researchdatabox/redbox-core';
import { PDF_PREFIX_PATTERN, pdfRendition, resolveRecordPdfStatus } from '../services/record-pdf-status';

export class PdfStatusController extends Controllers.Core.Controller {
  protected override _exportedMethods = ['status'];

  public async status(req: Sails.Req, res: Sails.Res): Promise<unknown> {
    res.setHeader('Cache-Control', 'no-store');
    const oid = String(req.param('oid') ?? '').trim();
    const branding = String(req.param('branding') ?? '');
    const { revision, prefix } = req.query ?? {};
    if (!oid || typeof revision !== 'string' || !/^\d+$/.test(revision) ||
        !Number.isSafeInteger(Number(revision)) || typeof prefix !== 'string' || !PDF_PREFIX_PATTERN.test(prefix)) {
      return this.sendResp(req, res, { status: 400, displayErrors: [{ detail: 'Invalid record, PDF revision or prefix.' }] });
    }

    const brand = BrandingService.getBrand(branding);
    if (!brand?.id || brand.name !== branding) return this.sendResp(req, res, { status: 404 });
    const brandId = String(brand.id);
    const records = sails.services.recordsservice as unknown as RecordsService;
    const user = req.user ?? {};
    const roles = (req.user?.roles ?? []) as object[];
    const record = await records.getMeta(oid);
    if (!record || String(record.metaMetadata?.brandId) !== brandId) {
      return this.sendResp(req, res, { status: 404 });
    }
    if (!records.hasViewAccess(brand, user, roles, record)) {
      return this.sendResp(req, res, { status: 403 });
    }

    const key = { oid, brandId, rendition: pdfRendition(prefix), revision: Number(revision) };
    const current = await getRecordRenditionJob(key);
    const context = { username: String(req.user?.['username'] ?? '') || undefined };
    const datastreams = sails.services[sails.config.record.datastreamService ?? 'standarddatastreamservice'] as unknown as DatastreamService;
    const available = async (fileId: string | undefined) =>
      !!fileId && (await datastreams.listDatastreams(oid, fileId, context)).length > 0;

    const jobs = current ? [current] : [];
    let attachments: Record<string, unknown>[] = [];
    if (current?.status === 'ready' && current.fileId && await available(current.fileId)) {
      attachments.push({ fileId: current.fileId });
    } else if (recordRepresentationRevision(record) <= key.revision) {
      for await (const candidate of listPreviousRecordRenditions(key)) {
        if (candidate.fileId && await available(candidate.fileId)) {
          jobs.push(candidate);
          attachments.push({ fileId: candidate.fileId });
          break;
        }
      }
      // Timestamp-only legacy files have no rendition rows. Query the full
      // attachment listing only when there is no available tracked PDF.
      if (!attachments.length) attachments = await records.getAttachments(oid, undefined, context);
    }
    // Recheck after storage I/O to catch concurrent record and access changes.
    const latest = await records.getMeta(oid);
    if (!latest || String(latest.metaMetadata?.brandId) !== brandId) {
      return this.sendResp(req, res, { status: 404 });
    }
    if (!records.hasViewAccess(brand, user, roles, latest)) {
      return this.sendResp(req, res, { status: 403 });
    }
    return this.sendResp(req, res, {
      data: { pdf: resolveRecordPdfStatus(jobs, attachments, oid, prefix, Number(revision), recordRepresentationRevision(latest)) },
    });
  }
}
