import { Controllers, listRecordRenditionJobs, recordRepresentationRevision, type RecordsService } from '@researchdatabox/redbox-core';
import { PDF_RENDITION, resolveRecordPdfStatus } from '../services/record-pdf-status';

export class PdfStatusController extends Controllers.Core.Controller {
  protected override _exportedMethods = ['status'];

  public async status(req: Sails.Req, res: Sails.Res): Promise<unknown> {
    res.setHeader('Cache-Control', 'no-store');
    const oid = String(req.param('oid') ?? '').trim();
    const branding = String(req.param('branding') ?? '');
    const { revision, prefix } = req.query ?? {};
    if (!oid || typeof revision !== 'string' || !/^\d+$/.test(revision) ||
        !Number.isSafeInteger(Number(revision)) || typeof prefix !== 'string' || !/^[a-zA-Z0-9_-]{1,64}$/.test(prefix)) {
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

    const [jobs, attachments] = await Promise.all([
      listRecordRenditionJobs({ oid, brandId, rendition: PDF_RENDITION }),
      records.getAttachments(oid, undefined, { username: String(req.user?.['username'] ?? '') || undefined }),
    ]);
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
