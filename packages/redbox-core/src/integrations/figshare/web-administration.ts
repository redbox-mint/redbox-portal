import { figshareAdminPreviewInput, figshareAdminPreviewIdInput } from '../../api-routes/groups/figshare-admin';
import { createAdminCommit, webCorrections } from '../../services/figshare-v2/owned-commit';
import { createAdminPreviews, type PreviewPorts } from '../../services/figshare-v2/owned-preview';
import { outcomeSchema } from '../../services/figshare-v2/admin-panel';
import type { createAdminRecords } from './admin-record';
import type { BrandingModel } from '../../model/storage/BrandingModel';
import type { UserModel } from '../../model/storage/UserModel';
import { FigshareAdminError, type FigshareAdminPrincipal } from '../../services/figshare-v2/admin-decision';
import { createAdminQueue, type QueuePorts } from '../../services/figshare-v2/owned-admin-queue';
import { configurationUnavailable, createInspection, queueSummary, contextBlock, ownerIdRequiredForLink,
  resolveAdminReceipt, type InspectionInput } from '../../services/figshare-v2/owned-inspection';
import { queueRecordAllowed, type QueueAccess } from '../../services/figshare-v2/owned-queue-mongo';
import type { FigshareAdminInput } from './worker-input';

export interface WebIdentity {
  userById(id: string): Promise<UserModel | null | undefined>;
  enabled(brand: BrandingModel): boolean;
  adminId(brand: BrandingModel): string | undefined;
}

/** Trusted session identifiers only. Re-read roles and permissions for each operation. */
export interface WebActor {
  readonly userId: string;
  readonly username: string;
  readonly brandId: string;
  readonly brandName: string;
}

interface WebInput extends Omit<InspectionInput, 'refresh'>,
  Pick<QueuePorts, 'brandById' | 'storage' | 'requireFigshareAdmin' | 'hasFigshareBrandAdmin'> {
  identity?: WebIdentity;
  corrections?: Pick<PreviewPorts, 'previewStore' | 'reviewCorrection'> &
    Pick<ReturnType<typeof createAdminRecords>, 'commitCorrection' | 'providerFailure'>;
  access: QueueAccess;
  work: FigshareAdminInput['work'];
}

export function createWebAdministration(input: WebInput) {
  async function current(actor: WebActor): Promise<FigshareAdminPrincipal> {
    const { identity } = input;
    if (!identity || !actor?.userId || !actor.username || !actor.brandId || !actor.brandName)
      throw new FigshareAdminError('forbidden_role');
    const brand = input.brandById(actor.brandId);
    if (!brand || brand.id !== actor.brandId || brand.name !== actor.brandName || !identity.enabled(brand))
      throw new FigshareAdminError('forbidden_role');
    const user = input.requireFigshareAdmin(await identity.userById(actor.userId));
    const admin = identity.adminId(brand);
    if (user.id !== actor.userId || user.username !== actor.username || user.linkedPrimaryUserId ||
        !admin || !input.hasFigshareBrandAdmin(user, brand) ||
        !user.roles.some(role => role.id === admin && (role.branding?.id ?? role.branding) === brand.id))
      throw new FigshareAdminError('forbidden_role');
    return { user, brandId: brand.id };
  }

  const list = createAdminQueue({
    ...input, configurationUnavailable, queueSummary,
    allowed: (request, record) => queueRecordAllowed(request, record, input.access),
  });
  const inspection = (actor: WebActor) => createInspection({ ...input, refresh: () => current(actor) });
  function corrections(actor: WebActor) {
    const ports = input.corrections;
    if (!ports) throw new FigshareAdminError('service_unavailable');
    const views = { ...inspection(actor), contextBlock, ownerIdRequiredForLink, resolveAdminReceipt };
    const shared = { ...ports, inspection: views, loadFigshareAdminRecord: input.loadFigshareAdminRecord };
    return createAdminCommit({
      ...shared, refresh: () => current(actor), store: input.store, adminPreviews: createAdminPreviews(shared),
    });
  }

  function accepted<T>(actor: WebActor, operation: (principal: FigshareAdminPrincipal,
    commands: ReturnType<typeof createAdminCommit>) => Promise<T>) {
    const expected = { ...actor };
    return input.work(async () => {
      try {
        return await operation(await current(expected), corrections(expected));
      } catch (error) {
        if (error instanceof FigshareAdminError) throw error;
        throw new FigshareAdminError('service_unavailable');
      }
    });
  }

  function resolve(actor: WebActor, oid: string, body: unknown, apply: boolean) {
    const parsed = figshareAdminPreviewIdInput.safeParse(body);
    return accepted(actor, async (principal, commands) => {
      if (!parsed.success) throw new FigshareAdminError('invalid_input');
      const { previewId } = parsed.data;
      const result = apply ? await commands.applyAccepted(principal, oid, previewId, webCorrections)
        : await commands.figshareAdminOutcome(principal, oid, previewId);
      return outcomeSchema.parse(result.state === 'applied' ? { ...result, refresh: true } : result);
    });
  }

  return {
    preview(actor: WebActor, oid: string, body: unknown) {
      const parsed = figshareAdminPreviewInput.safeParse(body);
      return accepted(actor, async (principal, commands) => {
        if (!parsed.success) throw new FigshareAdminError('invalid_input');
        return commands.reviewFigshareAdmin(principal, oid, parsed.data);
      });
    },
    apply(actor: WebActor, oid: string, body: unknown) {
      return resolve(actor, oid, body, true);
    },
    outcome(actor: WebActor, oid: string, body: unknown) {
      return resolve(actor, oid, body, false);
    },
    queue(actor: WebActor, filters: unknown) {
      return input.work(async () => list(await current(actor), filters));
    },
    inspect(actor: WebActor, oid: string) {
      return input.work(async () => inspection(actor).inspectFigshareAdmin(await current(actor), oid));
    },
    reconcile(actor: WebActor, oid: string, snapshot: string) {
      const expected = { ...actor };
      return input.work(async () => inspection(expected).reconcileFigshareDraft(await current(expected), oid, snapshot));
    },
  };
}
