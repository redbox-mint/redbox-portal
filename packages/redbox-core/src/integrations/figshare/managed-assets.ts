import { createHash } from 'node:crypto';
import type { FigshareSyncModel } from '../../model/storage/FigshareSyncModel.js';
import type { FigsharePublishingConfigData } from '../../configmodels/FigsharePublishing.js';
import type { FigshareClient } from '../../services/figshare-v2/http.js';
import type { RecordModel, DataLocationEntry, FigshareArticle } from '../../services/figshare-v2/types.js';
import { getRecordField } from '../../services/figshare-v2/types.js';
import { canonicalArticleId } from '../../services/figshare-v2/binding-identity.js';
import { selectDataLocations } from '../../services/figshare-v2/plan.js';
import type { createFigshareAssets } from './assets.js';
import { listArticleFiles } from './runtime.js';
import { FigshareRepairRequired, FigshareWaiting } from '../../services/figshare-v2/execution.js';
import { observedPublished } from '../../services/figshare-v2/identity.js';

export type AssetCheckpoint = (change: (state: FigshareSyncModel) => void) => Promise<FigshareSyncModel>;
export function createFigshareManagedAssets(
  input: Pick<
    ReturnType<typeof createFigshareAssets>,
    | 'getAttachmentStream'
    | 'getAttachmentFingerprint'
    | 'getStagingDisk'
    | 'buildStagingKey'
    | 'stageAttachmentToDisk'
    | 'readPartsSequentially'
  >
) {
  const {
    getAttachmentStream,
    getAttachmentFingerprint,
    getStagingDisk,
    buildStagingKey,
    stageAttachmentToDisk,
    readPartsSequentially,
  } = input;
  const available = (status: unknown): boolean =>
    ['available', 'completed'].includes(String(status ?? '').toLowerCase());

  /** Only receipts confer deletion authority; a filename never does. */
  async function mirrorManagedAssets(
    client: FigshareClient,
    config: FigsharePublishingConfigData,
    record: RecordModel,
    articleId: string,
    state: FigshareSyncModel,
    checkpoint: AssetCheckpoint
  ): Promise<void> {
    // A receipt only grants authority within its original article, even if file IDs coincide.
    if (state.receipts.some(r => r.state !== 'removed' && r.articleId !== articleId)) {
      throw new FigshareRepairRequired('Reconcile managed files from the previous article before synchronising');
    }
    // Form serializers can drop the receipt key from a cleanup projection.
    // Recover its identity before selection, which uses different rules for links.
    const entries = (getRecordField(record, config.record.dataLocationsPath) ?? []) as DataLocationEntry[];
    const selected = selectDataLocations(
      config,
      entries.map((entry): DataLocationEntry | null => {
        if (
          entry?.type !== 'url' ||
          typeof entry.figshareReceipt === 'string' ||
          (!entry.ignore && entry.localBytesRetained !== true)
        )
          return entry;
        // A recovered key would make selection apply attachment rules. A row those rules deselect
        // needs no recovery: its receipt may already be removed, and the projected URL must not
        // fall back to being a link.
        if (config.selection.attachmentMode !== 'all' && entry[config.selection.selectedFlagPath] !== true) return null;
        const matches = state.receipts.filter(
          r =>
            r.kind === 'hosted' &&
            r.state !== 'removed' &&
            r.articleId === articleId &&
            ((entry.fileId && r.localId === entry.fileId) || (entry.location && r.downloadUrl === entry.location))
        );
        if (!matches.length && entry.localBytesRetained !== true && !entry.fileId) return entry;
        if (
          matches.length !== 1 ||
          matches[0].state !== 'available' ||
          (entry.fileId && matches[0].localId !== entry.fileId)
        )
          throw new FigshareRepairRequired('Cannot uniquely reconcile a projected Figshare URL');
        return { ...entry, figshareReceipt: matches[0].key };
      }) as DataLocationEntry[]
    );
    const hosted = selected.filter(e => e.type === 'attachment' || typeof e.figshareReceipt === 'string');
    const links =
      config.assets.enableHostedFiles && hosted.length
        ? []
        : selected.filter(e => e.type === 'url' && !e.ignore && !e.figshareReceipt);
    const desired = new Set<string>();
    let files = await listArticleFiles(client, articleId);
    for (const entry of hosted) {
      if (!config.assets.enableHostedFiles) continue;
      if (typeof entry.figshareReceipt === 'string') {
        const receipt = state.receipts.find(
          r => r.key === entry.figshareReceipt && r.articleId === articleId && r.state === 'available'
        );
        if (!receipt || !files.some(f => String(f.id) === receipt.fileId && available(f.status)))
          throw new FigshareRepairRequired('Hosted file reference has no verified receipt');
        desired.add(receipt.key);
        continue;
      }
      const localId = String(entry.fileId ?? '');
      const name = String(entry.name ?? '');
      if (!localId || !name) throw new Error('Selected attachment is missing its ID or name');
      // Read before staging, so a concurrent rewrite can only make the recorded fingerprint stale (forcing a re-hash),
      // never pair a new fingerprint with old content.
      const fingerprint = await getAttachmentFingerprint(record.redboxOid, localId);
      const unchanged =
        fingerprint &&
        state.receipts.find(
          r =>
            r.kind === 'hosted' &&
            r.localId === localId &&
            r.fingerprint === fingerprint &&
            r.articleId === articleId &&
            r.state === 'available'
        );
      if (
        unchanged &&
        files.some(f => String(f.id) === unchanged.fileId && available(f.status) && Number(f.size) === unchanged.size)
      ) {
        desired.add(unchanged.key);
        continue;
      }
      const disk = getStagingDisk(config);
      const stagingKey = buildStagingKey(config, articleId, record.redboxOid, localId, name);
      try {
        const size = await stageAttachmentToDisk(
          disk,
          stagingKey,
          await getAttachmentStream(record.redboxOid, localId)
        );
        const hash = createHash('sha256');
        const md5Hash = createHash('md5');
        for await (const chunk of await disk.getStream(stagingKey)) {
          hash.update(chunk);
          md5Hash.update(chunk);
        }
        const md5 = md5Hash.digest('hex');
        const digest = hash.digest('hex');
        const key = createHash('sha256').update(`${localId}:${digest}:${size}`).digest('hex');
        desired.add(key);
        let receipt = state.receipts.find(r => r.key === key);
        // A previous DELETE may still land after this listing. Never readopt
        // its target. Once absent, replacement gets a different Figshare ID.
        if (receipt?.state === 'deleting' && files.some(f => String(f.id) === receipt!.fileId))
          throw new FigshareRepairRequired('Reselected file has an unresolved deletion');
        if (receipt?.state === 'removed' || receipt?.state === 'deleting') receipt = undefined;
        let resumeFileId: string | undefined;
        if (receipt) {
          const remote = files.find(f => String(f.id) === receipt!.fileId);
          if (remote && available(remote.status) && Number(remote.size) === size) {
            const verified = receipt;
            state = await checkpoint(s => {
              const target = s.receipts.find(r => r.key === verified.key)!;
              target.state = 'available';
              target.completedAt = new Date().toISOString();
              if (remote.download_url !== undefined) target.downloadUrl = remote.download_url;
              else delete target.downloadUrl;
              target.desired = true;
              if (fingerprint) target.fingerprint = fingerprint;
            });
            continue;
          }
          // Only an explicit operator decision, made after stopping the old uploader,
          // permits resuming an interrupted multipart upload.
          if (receipt.resumeApproved && receipt.fileId && receipt.state === 'uploading' && remote)
            resumeFileId = receipt.fileId;
          else {
            if (['initialising', 'uploading'].includes(receipt.state))
              throw new FigshareRepairRequired(
                'Interrupted upload requires reconciliation before another initialisation'
              );
            if (receipt.state === 'completing' && remote) throw new FigshareWaiting('uploads');
            throw new FigshareRepairRequired('Managed remote file is missing or no longer matches its receipt');
          }
        }
        let location: string;
        let fileId: string | undefined;
        if (resumeFileId) {
          location = `${config.connection.baseUrl.replace(/\/+$/, '')}/account/articles/${articleId}/files/${resumeFileId}`;
          fileId = resumeFileId;
          state = await checkpoint(s => {
            s.receipts.find(r => r.key === key)!.resumeApproved = false;
          });
        } else {
          receipt = {
            key,
            localId,
            digest,
            md5,
            size,
            name,
            articleId,
            kind: 'hosted',
            state: 'initialising',
            desired: true,
          };
          const created = receipt;
          state = await checkpoint(s => {
            s.receipts = s.receipts.filter(r => r.key !== key);
            s.receipts.push(created);
          });
          const init = await client.createArticleFile(articleId, { name, size, md5 });
          const remoteId = String(init.entity_id ?? init.id ?? /\/files\/(\d+)(?:$|\?)/.exec(init.location)?.[1] ?? '');
          if (remoteId) {
            fileId = remoteId;
            state = await checkpoint(s => {
              s.receipts.find(r => r.key === key)!.fileId = remoteId;
            });
          }
          location = init.location;
        }
        try {
          const descriptor = await client.getLocation(location);
          const uploadFileId = String(descriptor.id);
          if (
            resumeFileId &&
            (uploadFileId !== resumeFileId ||
              (typeof descriptor.id !== 'string' && !Number.isSafeInteger(descriptor.id)) ||
              ('article_id' in descriptor && canonicalArticleId(descriptor.article_id) !== articleId))
          ) {
            // Consume the approval without transferring it to a replacement descriptor.
            fileId = undefined;
            throw new FigshareRepairRequired('The approved upload returned a different file or article ID');
          }
          fileId = uploadFileId;
          state = await checkpoint(s => {
            Object.assign(
              s.receipts.find(r => r.key === key)!,
              { fileId: uploadFileId, state: 'uploading' }
            );
          });
          const parts = (await client.getLocation(descriptor.upload_url)).parts ?? [];
          const source = await disk.getStream(stagingKey);
          try {
            for await (const part of readPartsSequentially(source, parts)) {
              if (
                resumeFileId &&
                ['COMPLETE', 'COMPLETED'].includes(
                  String(parts.find(p => p.partNo === part.partNo)?.status).toUpperCase()
                )
              ) {
                for await (const _chunk of part.stream) {
                  /* advance through the confirmed part */
                }
              } else await client.uploadFilePart(descriptor.upload_url, part.partNo, part.stream);
            }
          } finally {
            source.destroy();
          }
          state = await checkpoint(s => {
            s.receipts.find(r => r.key === key)!.state = 'completing';
          });
          await client.completeFileUpload(articleId, uploadFileId);
        } catch (error) {
          // This worker has stopped uploading and, if its lease-checked checkpoint succeeds, no successor can have
          // started, so its own interrupted upload may resume on retry. A lost lease leaves the decision to an operator.
          const interrupted = fileId;
          if (interrupted)
            state = await checkpoint(s => {
              Object.assign(
                s.receipts.find(r => r.key === key)!,
                {
                  fileId: interrupted,
                  state: 'uploading',
                  resumeApproved: true,
                }
              );
            });
          throw error;
        }
        files = await listArticleFiles(client, articleId);
        const remote = files.find(f => String(f.id) === fileId);
        if (!remote || !available(remote.status)) throw new FigshareWaiting('uploads');
        if (Number(remote.size) !== size)
          throw new FigshareRepairRequired('Uploaded file size does not match staged content');
        state = await checkpoint(s => {
          Object.assign(
            s.receipts.find(r => r.key === key)!,
            {
              state: 'available',
              completedAt: new Date().toISOString(),
              ...(remote.download_url !== undefined ? { downloadUrl: remote.download_url } : {}),
              ...(fingerprint ? { fingerprint } : {}),
            }
          );
        });
      } finally {
        // Only temporary staging objects are removed. Source attachment bytes remain.
        await disk.delete(stagingKey);
      }
    }
    for (const entry of links) {
      if (!config.assets.enableLinkFiles) continue;
      const link = String(entry.location ?? '');
      if (!/^https?:\/\//i.test(link)) throw new Error('Selected Figshare link must use HTTP or HTTPS');
      const key = createHash('sha256').update(`link:${link}`).digest('hex');
      // The file list predates any links created in this pass. Verify the first occurrence only.
      if (desired.has(key)) continue;
      desired.add(key);
      const receipt = state.receipts.find(r => r.key === key && r.state !== 'removed');
      if (receipt?.state === 'deleting' && files.some(f => String(f.id) === receipt.fileId))
        throw new FigshareRepairRequired('Reselected link has an unresolved deletion');
      if (receipt && receipt.state !== 'deleting') {
        if (!receipt.fileId || !files.some(f => String(f.id) === receipt.fileId))
          throw new FigshareRepairRequired('Uncertain linked file initialisation requires repair');
        continue;
      }
      // A legacy-created link has no receipt, so it is reused but never adopted for deletion.
      if (files.some(f => f.is_link_only === true && f.download_url === link)) continue;
      state = await checkpoint(s => {
        s.receipts = s.receipts.filter(r => r.key !== key);
        s.receipts.push({
          key,
          localId: link,
          digest: key,
          size: 0,
          name: link,
          articleId,
          link,
          kind: 'link',
          state: 'initialising',
          desired: true,
        });
      });
      const init = await client.createArticleFile(articleId, { link });
      const fileId = String(init.entity_id ?? init.id ?? /\/files\/(\d+)(?:$|\?)/.exec(init.location)?.[1] ?? '');
      if (!fileId) throw new FigshareRepairRequired('Linked file response did not identify the created file');
      state = await checkpoint(s => {
        Object.assign(
          s.receipts.find(r => r.key === key)!,
          {
            fileId,
            state: 'available',
            completedAt: new Date().toISOString(),
          }
        );
      });
    }
    for (const receipt of state.receipts) {
      if (desired.has(receipt.key) || receipt.state === 'removed') continue;
      if (!receipt.fileId || !['available', 'deleting'].includes(receipt.state))
        throw new FigshareRepairRequired('Unresolved managed upload cannot be deleted');
      state = await checkpoint(s => {
        Object.assign(
          s.receipts.find(r => r.key === receipt.key)!,
          { desired: false, state: 'deleting' }
        );
      });
      if (files.some(f => String(f.id) === receipt.fileId)) await client.deleteArticleFile(articleId, receipt.fileId);
      state = await checkpoint(s => {
        s.receipts.find(r => r.key === receipt.key)!.state = 'removed';
      });
    }
    state = await checkpoint(s => {
      for (const receipt of s.receipts) receipt.desired = desired.has(receipt.key);
      s.checkpoints.assets = createHash('sha256')
        .update([...desired].sort().join(':'))
        .digest('hex');
    });
  }

  async function cleanupProjection(
    client: FigshareClient,
    config: FigsharePublishingConfigData,
    record: RecordModel,
    article: FigshareArticle,
    state: FigshareSyncModel
  ): Promise<DataLocationEntry[]> {
    if (!observedPublished(article) || article.is_embargoed === true || !client.getPublicArticle)
      throw new FigshareWaiting('replacement_access');
    const publicArticle = await client.getPublicArticle(String(article.id));
    if (String(publicArticle.id) !== String(article.id) || publicArticle.is_embargoed === true)
      throw new FigshareWaiting('replacement_access');
    const publicFiles = Array.isArray(publicArticle.files)
      ? (publicArticle.files as Array<Record<string, unknown>>)
      : [];
    const entries = (getRecordField(record, config.record.dataLocationsPath) ?? []) as DataLocationEntry[];
    let pending = false;
    const replacements: DataLocationEntry[] = [];
    for (const entry of entries) {
      if (entry.type !== 'attachment') {
        replacements.push(entry);
        continue;
      }
      const receipt = state.receipts.find(
        r => r.localId === entry.fileId && r.articleId === String(article.id) && r.desired && r.state === 'available'
      );
      if (!receipt) {
        replacements.push(entry);
        continue;
      } // Unmanaged/unselected local attachments are retained.
      const remote = publicFiles.find(
        f =>
          String(f.id) === receipt.fileId &&
          Number(f.size) === receipt.size &&
          f.is_link_only !== true &&
          !!receipt.md5 &&
          String(f.computed_md5 ?? '').toLowerCase() === receipt.md5.toLowerCase()
      );
      if (!remote || typeof remote.download_url !== 'string' || !/^https?:\/\//.test(remote.download_url)) {
        pending = true;
        replacements.push(entry);
        continue;
      }
      const source = await getAttachmentStream(record.redboxOid, String(entry.fileId));
      const digest = createHash('sha256');
      for await (const chunk of source.readstream as import('node:stream').Readable) digest.update(chunk);
      if (digest.digest('hex') !== receipt.digest) throw new FigshareWaiting('newer_sync');
      replacements.push({
        ...entry,
        type: 'url',
        location: remote.download_url,
        originalFileName: receipt.name,
        ignore: true,
        figshareReceipt: receipt.key,
        localBytesRetained: true,
      });
    }
    if (pending) throw new FigshareWaiting('replacement_access');
    return replacements;
  }

  return { mirrorManagedAssets, cleanupProjection };
}
