import { randomUUID } from 'node:crypto';
import { RequestChronicleHelper } from '../../utilities/RequestChronicle';
import { Controllers } from '../../CoreController';
import { ApiVersion } from '../../model/api/APIVersions';

const failures = {
  invalid_input: [400, 'figshare-admin-error-invalid-input'],
  unauthenticated: [401, 'figshare-admin-error-session-expired'],
  csrf_invalid: [403, 'figshare-admin-error-csrf'],
  forbidden_role: [403, 'figshare-admin-error-forbidden'],
  record_not_found: [404, 'figshare-admin-error-not-found'],
  service_unavailable: [503, 'figshare-admin-error-unavailable'],
} as const;

/** Policies and actions share the portal envelope. Never serialize Zod issues or upstream exceptions. */
class FigshareAdminErrors extends Controllers.Core.Controller {
  // This new surface always uses the translated v2 error envelope, including for unversioned clients.
  protected override getApiVersion() { return ApiVersion.VERSION_2_0; }

  send(req: Sails.Req, res: Sails.Res, code: keyof typeof failures) {
    const [status, title] = failures[code];
    const correlationId = RequestChronicleHelper.existing(req)?.requestId ?? randomUUID();
    return this.sendResp(req, res, {
      status, displayErrors: [{ code, title }], meta: { correlationId },
      headers: { 'Cache-Control': 'private, no-store', 'X-Correlation-ID': correlationId },
    });
  }
}

export const figshareAdminErrors = new FigshareAdminErrors();
