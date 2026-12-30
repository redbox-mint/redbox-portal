import type { Wire } from './AssetDifferentialMongo.test.js';
import { apiDocumentExpectations } from './apiDocumentExpectations.js';
import { expectedResponse, missingReportName, pages, pageSignature } from './inventoryExpectations.js';
import { systemMessageExpectation, withRefreshManaged } from './productionContracts.js';
import { fixtureText, golden } from './goldenContracts.js';

type Collision = { native: Wire; baseline: Wire };
const documentFor = apiDocumentExpectations('default');

// Portal pages share security-inventory signatures except where the seeded
// data differs. The root mount renders different URLs throughout the document.
// Raw header counts include IDs, nonces and CSRF tokens before normalization.
const signatures = JSON.parse(fixtureText('asset-page-signatures.json')) as Record<
  string,
  {
    rootBytes: number;
    portalBytes: number;
    rootSignature: string;
    portalSignature?: string;
  }
>;

export function collisionWire(wire: Wire, route: string, auth: string | undefined, root: string) {
  if (wire.status !== 200 || !wire.body || !Object.hasOwn(signatures, route)) return wire;
  const text = Buffer.from(wire.body, 'base64').toString();
  return { ...wire, body: pageSignature(route, auth, text, wire.status, root) };
}

// The fixture's editable record has no workflow stage authorizing the
// alternate finalisation form. Other actors still get their original denial.
export function finaliseConflict(route: string, auth: string | undefined) {
  return route === '/record/finalise/:recordType/edit/:oid' && auth === 'pilot-api-token';
}

// Preserve the original collision and no-file responses independently. Update only
// the changed contracts, without duplicating every HTML page and API document.
export function assetCollisionExpectations(
  key: string,
  root: string,
  target: string,
  method: string,
  route: string,
  auth: string | undefined
) {
  const snapshot = golden('asset-collisions', key) as Collision;
  const isHead = method === 'HEAD';
  const reducedPolicy = key.startsWith('reduced:');
  const expected = (side: keyof Collision) => {
    const wire = snapshot[side];
    const headers = { ...wire.headers };
    if (finaliseConflict(route, auth)) {
      const body = Buffer.from('{"message":"form-definition-changed"}');
      delete headers['transfer-encoding'];
      headers['content-length'] = String(body.length);
      return { status: 409, headers, body: isHead ? '' : body.toString('base64') };
    }
    if (/^\/(?:default\/rdmp\/(?:images\/(?:logo|favicon)|styles\/theme\.css)|fonts\/branding\/)/.test(target)) {
      if (wire.status === 404) {
        if (route === '/images/logo' && headers['content-type'] === 'image/png')
          headers['content-type'] = 'image/svg+xml';
        headers['cache-control'] = 'no-cache, no-store, must-revalidate';
        headers.expires = '0';
      } else if (headers['cache-control'] === 'max-age=31536000, private') headers['cache-control'] = 'no-cache';
      return { ...wire, headers };
    }
    if (wire.status !== 200 && !missingReportName(route, wire.status, reducedPolicy)) return wire;
    if (Object.hasOwn(signatures, route)) {
      const page = signatures[route];
      headers['content-length'] = String(root ? page.portalBytes : page.rootBytes);
      if (route === '/admin/api-docs') {
        // The documentation now lives in an iframe under the standard admin CSP.
        const admin = golden(
          'asset-collisions',
          key.replace(
            'core-http-get-06d9953508bcc7f1 get /:branding/:portal/admin/api-docs ',
            'core-http-all-60b9bb6b4e99c3da all /:branding/:portal/admin '
          )
        ) as Collision;
        headers['content-security-policy'] = admin[side].headers['content-security-policy'];
      }
      const body = root ? (page.portalSignature ?? pages[route].admin) : page.rootSignature;
      return { ...wire, headers, body: isHead ? '' : body };
    }
    const document = documentFor(target);
    if (document) {
      headers['content-length'] = String(document.length);
      return { ...wire, headers, body: isHead ? '' : document.toString('base64') };
    }
    const config = target === '/default/rdmp/api/admin/config';
    const audit = target === '/default/rdmp/record/viewAudit/reference-record/audit';
    if (!String(headers['content-type']).includes('application/json')) return wire;

    // HEAD has no body. Use its archived GET counterpart to determine the byte
    // delta. The original length already accounts for normalized nonces and IDs.
    const get = isHead ? (golden('asset-collisions', key.replace(' HEAD ', ' GET ')) as Collision)[side] : wire;
    const original = Buffer.from(get.body, 'base64').toString();
    let text = original;
    if (config) {
      // The auth fixture differs, but both inventories expose the same sidebar
      // and ONI file selection and funder mapping defaults.
      const records = golden(
        'securityInventory',
        'Admin path rule core-http-get-fd908404cdf69ec8 GET /:branding/:portal/api/admin/config'
      ) as { wire: { status: number; text: string } }[];
      const { adminSidebar, oniPublishing } = JSON.parse(records.find(r => r.wire.status === 200)!.wire.text);
      text = JSON.stringify({ ...JSON.parse(original), adminSidebar, oniPublishing });
    } else if (audit) {
      text = original.replace('"rawAuditUrl":"/default/', '"rawAuditUrl":"' + root + '/default/');
    } else if (route === '/api/appconfig/:appConfigId' || route === '/appconfig/form/:appConfigId') {
      text = systemMessageExpectation(original);
    } else if (route === '/record/wfSteps/:recordType') {
      const updated = withRefreshManaged({ status: wire.status, headers, text }, 'workflowStep');
      return { ...wire, headers: updated.headers, body: isHead ? '' : Buffer.from(updated.text).toString('base64') };
    }
    const updated = expectedResponse('get', route, { status: wire.status, text, headers: {} }, reducedPolicy);
    if (updated.text === original && updated.status === wire.status) return wire;
    // Role summaries remove member details. Count the retained Mongo IDs at
    // their on-wire length, since the archived response normalized them.
    headers['content-length'] = String(
      route === '/admin/roles/get'
        ? Buffer.byteLength(updated.text.replaceAll('"<id>"', '"000000000000000000000000"'))
        : Number(headers['content-length']) + Buffer.byteLength(updated.text) - Buffer.byteLength(original)
    );
    return { status: updated.status, headers, body: isHead ? '' : Buffer.from(updated.text).toString('base64') };
  };
  return { native: expected('native'), baseline: expected('baseline') };
}
