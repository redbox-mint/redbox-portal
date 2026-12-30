import type { Wire } from './AssetDifferentialMongo.test.js';
import { apiDocumentExpectations } from './apiDocumentExpectations.js';
import { golden } from './goldenContracts.js';

type Collision = { native: Wire; baseline: Wire };
const documentFor = apiDocumentExpectations('default');

// Preserve the original collision and no-file responses independently. Update only
// the changed contracts, without duplicating every HTML page and API document.
export function assetCollisionExpectations(key: string, root: string, target: string, method: string) {
  const snapshot = golden('asset-collisions', key) as Collision;
  const isHead = method === 'HEAD';
  const expected = (side: keyof Collision) => {
    const wire = snapshot[side];
    const headers = { ...wire.headers };
    if (/^\/(?:default\/rdmp\/(?:images\/(?:logo|favicon)|styles\/theme\.css)|fonts\/branding\/)/.test(target)) {
      if (wire.status === 404) {
        headers['cache-control'] = 'no-cache, no-store, must-revalidate';
        headers.expires = '0';
      } else if (headers['cache-control'] === 'max-age=31536000, private') headers['cache-control'] = 'no-cache';
      return { ...wire, headers };
    }
    if (wire.status !== 200) return wire;
    const document = documentFor(target);
    if (document) {
      headers['content-length'] = String(document.length);
      return { ...wire, headers, body: isHead ? '' : document.toString('base64') };
    }
    const config = target === '/default/rdmp/api/admin/config';
    const audit = target === '/default/rdmp/record/viewAudit/reference-record/audit';
    if (!config && !audit && !String(headers['content-type']).includes('text/html')) return wire;

    // HEAD has no body. Use its archived GET counterpart to determine the byte
    // delta. The original length already accounts for normalized nonces and IDs.
    const get = isHead ? (golden('asset-collisions', key.replace(' HEAD ', ' GET ')) as Collision)[side] : wire;
    const original = Buffer.from(get.body, 'base64').toString();
    let text: string;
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
    } else if (target === '/default/rdmp/researcher/home') {
      text = original
        .replace('<div class="default-page">', '\n<div class="default-page">')
        .replace('<div class="row equal">', '\n<div class="row equal">')
        .replace('<!-- simple jquery script', '\n\n<!-- simple jquery script');
    } else {
      const link = '<a href="' + root + '/default/rdmp/admin/named-query">menu-named-query</a>';
      const forms = link.replaceAll('named-query', 'form-config');
      text = original
        .replace(
          link,
          forms + '\n        </div>\n        \n        <div class="admin-sidebar-link">\n          ' + link
        )
        .replace('<export ngCspNonce=', '<export is-admin="true" ngCspNonce=');
    }
    if (text === original) return wire;
    headers['content-length'] = String(
      Number(headers['content-length']) + Buffer.byteLength(text) - Buffer.byteLength(original)
    );
    return { ...wire, headers, body: isHead ? '' : Buffer.from(text).toString('base64') };
  };
  return { native: expected('native'), baseline: expected('baseline') };
}
