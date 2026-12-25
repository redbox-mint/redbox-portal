import { randomUUID } from 'node:crypto';
import { RequestChronicleHelper } from '../../utilities/RequestChronicle';
import { Controllers } from '../../CoreController';
import { ApiVersion } from '../../model/api/APIVersions';

import { failures } from '../../services/figshare-v2/admin-failures';
export { isAdminFailure } from '../../services/figshare-v2/admin-failures';

/** The reference an administrator quotes to support. Reuse the request's chronicle ID when one exists. */
export function figshareAdminCorrelationId(req: Sails.Req): string {
  return RequestChronicleHelper.existing(req)?.requestId ?? randomUUID();
}

/** Policies and actions share the portal envelope. Never serialize Zod issues or upstream exceptions. */
class FigshareAdminErrors extends Controllers.Core.Controller {
  // This new surface always uses the translated v2 error envelope, including for unversioned clients.
  protected override getApiVersion() { return ApiVersion.VERSION_2_0; }

  send(req: Sails.Req, res: Sails.Res, code: keyof typeof failures, correlationId = figshareAdminCorrelationId(req)) {
    const [status, title] = failures[code];
    return this.sendResp(req, res, {
      status, displayErrors: [{ code, title }], meta: { correlationId },
      headers: { 'Cache-Control': 'private, no-store', 'X-Correlation-ID': correlationId },
    });
  }
}

export const figshareAdminErrors = new FigshareAdminErrors();
