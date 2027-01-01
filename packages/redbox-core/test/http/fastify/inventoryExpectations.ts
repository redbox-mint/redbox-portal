import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import type { observation } from './securityFixture.js';
import { recordTypeListExpectation, withRefreshManaged } from './productionContracts.js';
import { DEFAULT_ADMIN_SIDEBAR_CONFIG } from '../../../src/configmodels/AdminSidebarConfig.js';

type InventoryWire = Awaited<ReturnType<typeof observation>>;

// The captured shell predates the local fonts, accessible navigation and the
// role-filtered admin sidebar. As in pageContracts, pin both the byte length
// and digest of each complete normalized document, including whitespace.
const notFound = {
  admin: '7635 986a9a50d67a968892301b8e990011bfd1dd6203d28a61f626491c579b13875b',
  reader: '7432 c2af6e9bd181b325479b38c7d5668573bca2900a117bbba1329c9d4a48a0e909',
};
export const pages: Record<string, { admin: string; reader: string; guest?: string }> = {
  '/admin': {
    admin: '24531 1aedc128bb038ab6dc5948439ab745d8f044712c4caeaf78dd1e8403f18e22d8',
    reader: '13648 36f9f1c72a91ee85dea6d5546dc35181962f8c81807e2e8d8c6e75bc43eb53f1',
  },
  '/admin/api-docs': {
    admin: '19518 6bec5ac1ba89ec1bd3312242634e82cedd4a1c2adc317c52e980be84e8b4be9f',
    reader: '13495 25d80ac64bb1b9bd3d4a26205d7662b17e50a11335691deccb260e1ea199ea60',
  },
  '/admin/appconfig/edit/:appConfigId': {
    admin: '7671 345e2784589a05e26252e36e1b5e8d748f7b9c44e7bc1b3a7fca4cbf3c02737c',
    reader: '7461 95c4f7c1962fe1712a23d8c5b55f3218fbe1a70d2988d4f4d732e3ee9956dc18',
  },
  '/admin/branding': {
    admin: '19953 6b4e714c8088613cce036b643c59df125058de23921ffa968ea4e85e5ba184fc',
    reader: '13935 d75da13fe7c7cb8d7270b79e07cc95055bbf6fb5d0b71539b9875a78e7c9751c',
  },
  '/admin/dashboard-config': {
    admin: '20010 791130912eb015aeea16f43f50a37682c10e64990816389951c05a1111a8e445',
    reader: '13984 fd45105a64db9109f442a0c5f8e27f170641b2c6168615bdea7d174276cc1b14',
  },
  '/admin/deletedRecords': {
    admin: '19966 eeffb5754b5d333972d595bf3f2352935c046004626fd597bf662aaf14ad89d5',
    reader: '13995 388f28ed0ee09f21f826f65657f6ee0ed17d1cb55420285cfaf6f1f926397cc5',
  },
  '/admin/export': {
    admin: '19913 d646a22020cccd60c1f5a973686170ed07f093d5eb132c778148c491376b7477',
    reader: '13943 aa242fb8531b2f03e6548a4b5f37237d4ba5e3d01b016447b5614fb94b6ab5ef',
  },
  '/admin/harvest-runs': {
    admin: '20854 2c866d4c00eb7799b4e888bd65ec0f22884e56d30b37fdbe548b204b5dfe2220',
    reader: '14883 92aca61594f01faeb195e24b18eb12696c7101056286e6d0ee989a63e589f8f8',
  },
  '/admin/integrations/figshare/vocabularies': {
    admin: '20035 97fe1239d664f72470e4c4c1cd508ba86e910bd97fcf030a120ed29bf597969e',
    reader: '14001 dc6fe36873c36f22a3fef71b840c6de0219d920a327332ed743aee8823cad50c',
  },
  '/admin/named-query': {
    admin: '20041 feb23362307cdd2c5b5b6d565a71825ad826e5aef09a968034dd5f714aaf8ae1',
    reader: '14070 d594661b7c7a2d3966a459c1ff2bec21adfa2bd0dda635b263a28b86121692e7',
  },
  '/admin/report/:name': {
    admin: '19911 cfac31eaea04d98e4d422c58d7035d3d293ee6840af0f41e9f520dd33417f99f',
    reader: '13940 24a1023b6bcec361d662bd6426bb4133c95dfe29e7a548907e818ae0dfcea846',
  },
  '/admin/reports': {
    admin: '19982 d43af7c3aa02bf53e1ee64d975a4852ce459ece7f63954fcc42c23a35d3aefbd',
    reader: '14012 87d1857a37ab8dde101e9ace7dcc1088c5e02c5c09a2a851584e651c7513d548',
  },
  '/admin/roles': {
    admin: '19918 f71acb18168ea73fea072bff364ff4927ef843fe812f392c95e8a81397bce600',
    reader: '13901 48badac8bfe0dfb7e018635bca3f0b14cc637866a65c59d47ae8982c0eb90c05',
  },
  '/admin/siem': {
    admin: '19971 25b0923ded411dd2c3d94d608d45ea90c24613ed875a7cb8b572607064da2d3d',
    reader: '13949 4d68a229f09ebf17e9a210656a88b89f545aebef9341e832ae9a050a0535bc80',
  },
  '/admin/translation': {
    admin: '19917 1a305562b67b6058158655cb516413ea579678cd17e480a1a8ed5c8e849adca1',
    reader: '13896 b2a7de02590b9666ca17d698d1689808f52d8fb37d4a9104b7b15f1d1cd77828',
  },
  '/admin/users': {
    admin: '19918 6e4d20ca09e98550728ff67243b89f2403a60bd924c8252dd8b9627ed51e1f7d',
    reader: '13901 58262c26f7a4f9444b83a80411ed17cd6fe850dae194db7be6c9b5cbef1b691d',
  },
  '/admin/vocabulary/manager': {
    admin: '19949 081d6e5b4715fc772ecba017e6d8e3cb02c73c1d301e6b6a40dfdd46bab0ae4f',
    reader: '13926 e44104a78e55b2c176268534f4a25d57a90e377640a909f9f89ddfd58203a931',
  },
  '/availableServicesList': {
    admin: '6362 ec711195b9f2ae923ec2e986494af2102a4f8cad46f0212f673c6cbfcad1fc92',
    reader: '6159 463c38a606f0cdad26f0f37c65b9825edeceaa1283b6b546ebe592ad12bf6dde',
  },
  '/dashboard/:recordType': {
    admin: '6776 1ed97fb95a698b2d5a2bacfb084e52e7c91e25d393d7c782ce180cf9b70569f4',
    reader: '6573 ee790b8c320370b5be36fd7a3f8773fe4172f909f4550eb2c03e39beca7b0bfe',
  },
  '/export': {
    admin: '19823 5eceee6aa3b0b31512dd4b99b63ad7895b0ee0cd1e4154dcf572af1d4e6f1d69',
    reader: '13860 1418d7495d7e97e2ed705f730681f0302ca6a14afc645afde62fac8e0a17f979',
  },
  '/getAdvice': {
    admin: '6330 07fdf8944f3aa74e80752240b77de061a10500b95bd4e1c00a040c15383c5df0',
    reader: '6127 316f0496c718afe867116bc63caa3b8330c2841d10842694cfa107f9560b2ea3',
  },
  '/home': {
    admin: '6425 6c932ca8f0c6c8ff851d60dd10e6805d971e1b5d81c6e234a89128d169700f30',
    reader: '6222 e83b8c81af096fbd68756a348870694979a1d72e474ff9af1e37175c164361c7',
    guest: '5301 b12636a23aaa1bc495cb78b54adb56b284cd923c705d18b168f012743082413d',
  },
  '/record/:recordType/edit': {
    admin: '6501 1a93f87385c12ab1dfe784a44b815e84d1476fe1eec37a79858ca496eeb82f0d',
    reader: '6298 6ea16b5d666659d586f9a71b8c165d20efb1df17900d87cc9d5ae96932a4e2c1',
  },
  '/record/search': {
    admin: '6429 5dcce7b9258d588b70391315b9830eb1c27b85b9b9fd99ca2a7fab28a0633d4b',
    reader: '6226 39fb9408f84c94591198343b27a989b96ca82bcdca80d2f1385cdfbe7a88e77e',
  },
  '/researcher/home': {
    admin: '8728 d7f31911d65f37b8ba8e3a611200d9987ea2447b42ca8e2c8beb0215f4c4854f',
    reader: '8525 7fd36d947f33b1af463ae78df3f6193cf704527bc56efa78a9c99d7d577a5afb',
  },
  '/user/login': {
    admin: '7320 2ab8adeecfb70db51acdd898c5fc085fdc27ee3779b45d1d3d30e061cf4e5b78',
    reader: '7117 41109b2203a904724fd03dc3cbe1da44b56f811f211289c6b9c35b9bfcf32137',
    guest: '6189 88bac9f95235b9ab7225546eb02ea00b65b5e794b363fd41d9e134dc4d63f926',
  },
  '/user/profile': {
    admin: '6778 43a67dc40308276d90751af9f0e45820892b4e102d232c2e3f8318b52595e360',
    reader: '6575 887dcf2087e7d81ac39fc80107b401cd916383dfe6b3e48d56827c40d493790b',
  },
  '/dashboard-view/:dashboardView': notFound,
  '/record/edit/:oid': notFound,
  '/record/finalise/:recordType/edit/:oid': notFound,
  '/record/view-orig/:oid': notFound,
  '/record/view/:oid': notFound,
  '/record/viewAudit/:oid': notFound,
};

export function pageSignature(
  route: string,
  credential: string | undefined,
  text: string,
  status: number,
  root = '/portal'
) {
  const admin = credential === 'pilot-api-token';
  const role = admin ? 'admin' : credential === 'reader-token' ? 'reader' : 'guest';
  assert.match(text, /<meta name="rb-csrf-token" content="<csrf>">/);
  assert.match(text, /aria-label="menu-navigation-label"/);
  assert.match(text, /\/styles\/default-fonts\.css/);
  assert.equal(text.includes('menu-welcome-text'), role !== 'guest');
  if (status === 403) {
    assert.match(text, /error-403-heading/);
    assert.doesNotMatch(text, /<redbox-form/);
  }
  const links = Array.from(text.matchAll(/<a class="rb-admin-sidebar-item[^>]+href="([^"]+)"/g), match => match[1]);
  if (status === 200 && (route.startsWith('/admin') || route === '/export')) {
    assert.match(text, /admin-skip-main/);
    assert.match(text, /id="rb-admin-main"/);
    assert.match(text, /admin-setting-filter/);
    const base = root + '/default/rdmp/admin';
    const readerLinks = ['', '/named-query', '/reports', '/harvest-runs', '/export', '/deletedRecords'];
    if (!admin)
      assert.deepEqual(
        links,
        readerLinks.map(suffix => base + suffix)
      );
    for (const item of ['users', 'roles', 'branding', 'email-templates', 'form-config', 'api-docs']) {
      assert.equal(links.includes(base + '/' + item), admin, route + ' sidebar: ' + item);
    }
    assert(!links.includes(base + '/mcp'));
    if (['/export', '/admin/export', '/admin/reports'].includes(route))
      assert(text.includes('is-admin="' + String(admin) + '"'));
    if (route === '/admin/api-docs') assert(text.includes('src="' + base + '/api-docs/reference"'));
  } else assert.deepEqual(links, []);
  return documentSignature(text);
}

export function normalizeFooterYear(text: string) {
  // Check the real footer year before comparing against the 2026 captures.
  const copyright = '&copy; ' + new Date().getFullYear() + ' Queensland Cyber Infrastructure Foundation';
  assert(text.includes(copyright), 'Expected current footer: ' + copyright);
  return text.replace(copyright, '&copy; 2026 Queensland Cyber Infrastructure Foundation');
}

export function documentSignature(text: string) {
  const normalized = normalizeFooterYear(text);
  return Buffer.byteLength(text) + ' ' + createHash('sha256').update(normalized).digest('hex');
}

export function assertPage(route: string, credential: string | undefined, text: string, status: number) {
  const role = credential === 'pilot-api-token' ? 'admin' : credential === 'reader-token' ? 'reader' : 'guest';
  assert.equal(pageSignature(route, credential, text, status), pages[route][role], route + ' ' + role);
}

export function publicConfig({
  dashboardConfigLegacySnapshot,
  ...config
}: {
  dashboardConfigLegacySnapshot: unknown;
  systemMessage: object;
  figsharePublishing: { enabled: boolean };
}) {
  const { enabled, ...figshare } = config.figsharePublishing;
  // The inventory uses the default sidebar. Pin it independently of the
  // rendering checks so a new default cannot update both sides silently.
  assert.equal(
    createHash('sha256').update(JSON.stringify(DEFAULT_ADMIN_SIDEBAR_CONFIG)).digest('hex'),
    '7e5e8f18ea99fdf84654ea46ce7288e5c7492d479571662c90246bd34b1f52f7'
  );
  return {
    ...config,
    systemMessage: { ...config.systemMessage, style: 'info' },
    adminSidebar: DEFAULT_ADMIN_SIDEBAR_CONFIG,
    figsharePublishing: { enabled, administrationEnabled: false, ...figshare },
    mcp: { enabled: false },
    mcpSetup: { clients: {} },
    dashboardConfigLegacySnapshot,
  };
}

export function missingReportName(route: string, status: number, reducedPolicy = false) {
  return (
    (status === 404 || status === 200 || (reducedPolicy && status === 403)) &&
    ['/admin/getReport', '/admin/getReportResults', '/admin/downloadReportCSV'].includes(route)
  );
}

export function expectedResponse(
  method: string,
  route: string,
  wire: InventoryWire,
  reducedPolicy = false
): InventoryWire {
  const { status, text } = wire;
  // These inventory probes send no query or request body. Route validation
  // now rejects them before dispatch. Only the reduced policy removes the
  // admission guard, allowing validation ahead of the old action-level 403.
  if (method === 'get' && missingReportName(route, status, reducedPolicy))
    return {
      ...wire,
      status: 400,
      text: JSON.stringify({ message: 'query.name', details: 'Invalid input: expected string, received undefined' }),
    };
  if (
    status === 400 &&
    ((method === 'post' && route === '/api/named-query') || (method === 'put' && route === '/api/named-query/:name'))
  )
    return { ...wire, text: JSON.stringify({ message: 'Body is required | Invalid input', details: '' }) };
  if (status === 400 && method === 'post' && route === '/admin/roles/user')
    return {
      ...wire,
      text: JSON.stringify({
        message:
          'Body is required | Invalid input: expected string, received undefined | Invalid input: expected array, received undefined',
        details: '',
      }),
    };
  if (route === '/images/logo' && status === 404 && wire.headers['content-type'] === 'image/png')
    return { ...wire, headers: { ...wire.headers, 'content-type': 'image/svg+xml' } };
  if (status !== 200) return wire;
  const images = { logo: null, favicon: null };
  if (method === 'post' && route === '/preview')
    return { ...wire, text: JSON.stringify({ ...JSON.parse(text), images }) };
  if (method !== 'get') return wire;
  switch (route) {
    case '/api/recordtypes':
      return { ...wire, text: recordTypeListExpectation(text) };
    case '/api/forms':
      return withRefreshManaged(wire, 'form');
    case '/admin/roles/get': {
      // Role summaries intentionally exclude membership and account details.
      const roles = JSON.parse(text) as { id: string; name: string }[];
      return {
        ...wire,
        text: JSON.stringify(
          roles.map(({ id, name }) => ({
            id,
            name,
            description: '',
            descriptionKey: 'admin-roles-description-' + name.toLowerCase(),
            isDefault: false,
          }))
        ),
      };
    }
    case '/api/admin/config':
      return { ...wire, text: JSON.stringify(publicConfig(JSON.parse(text))) };
    case '/api/branding/config':
    case '/app/branding/config': {
      const original = JSON.parse(text);
      const { dirty, ...draft } = original.draft;
      return {
        ...wire,
        text: JSON.stringify({
          ...original,
          active: { ...original.active, images },
          draft: { ...draft, images, dirty: { logo: false, favicon: false, ...dirty } },
        }),
      };
    }
    default:
      return wire;
  }
}
