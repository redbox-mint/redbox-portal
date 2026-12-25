import type { RequestHandler } from '@researchdatabox/redbox-core/extensions';
import { recordRepresentationRevision } from '@researchdatabox/redbox-core/extensions/storage';
import type { PDFDependencies } from './dependencies';
import { PDF_PREFIX_PATTERN, pdfRendition, resolveRecordPdfStatus } from './api/services/record-pdf-status';

export function pdfStatus(input: PDFDependencies): RequestHandler {
  return async (req, res) => {
    const version = input.apiVersion(req);
    const fail = (status: number, detail?: string): void => {
      res.status(status);
      if (!detail) {
        res.end();
        return;
      }
      res.json(version === '2.0' ? { errors: [{ detail }], meta: {} } : { message: detail, details: '' });
    };
    res.setHeader('Cache-Control', 'no-store');
    const oid = String(req.params.oid ?? '').trim();
    const branding = String(req.params.branding ?? '');
    const { revision, prefix } = req.query ?? {};
    if (!oid || typeof revision !== 'string' || !/^\d+$/.test(revision) ||
        !Number.isSafeInteger(Number(revision)) || typeof prefix !== 'string' || !PDF_PREFIX_PATTERN.test(prefix)) {
      return fail(400, 'Invalid record, PDF revision or prefix.');
    }
    const contextActor = input.context(req);
    if (!contextActor) return fail(401);
    const { brand, user, roles } = contextActor;
    if (!brand.id || brand.name !== branding) return fail(404);
    const brandId = String(brand.id);
    const records = input.records;
    const record = await records.getMeta(oid);
    if (!record || String(record.metaMetadata?.brandId) !== brandId) {
      return fail(404);
    }
    if (!records.hasViewAccess(brand, user, roles, record)) {
      return fail(403);
    }

    const key = { oid, brandId, rendition: pdfRendition(prefix), revision: Number(revision) };
    const current = await input.renditions.get(key);
    const context = { username: user.username || undefined };
    const datastreams = input.datastreams;
    const available = async (fileId: string | undefined) =>
      !!fileId && (await datastreams.listDatastreams(oid, fileId, context)).length > 0;

    const jobs = current ? [current] : [];
    let attachments: Record<string, unknown>[] = [];
    if (current?.status === 'ready' && current.fileId && await available(current.fileId)) {
      attachments.push({ fileId: current.fileId });
    } else if (recordRepresentationRevision(record) <= key.revision) {
      for await (const candidate of input.renditions.previous(key)) {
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
      return fail(404);
    }
    if (!records.hasViewAccess(brand, user, roles, latest)) {
      return fail(403);
    }
    const data = { pdf: resolveRecordPdfStatus(jobs, attachments, oid, prefix, key.revision, recordRepresentationRevision(latest)) };
    res.json(version === '2.0' ? { data, meta: {} } : data);
  };
}
