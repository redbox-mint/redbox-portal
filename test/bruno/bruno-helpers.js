const idp = 'http://keycloak:8080';
const storage = 'http://s3mock:9090';
function requireSafe(ok) {
  if (!ok) throw new Error('Fixture session policy rejected input');
}
function url(value, origin) {
  try {
    requireSafe(typeof value === 'string' && !/[\s\\]/.test(value));
    const u = new URL(value);
    requireSafe(/^https?:\/\//.test(value));
    const root = new URL(origin);
    requireSafe(u.origin === root.origin && (root.pathname === '/' || u.pathname === root.pathname || u.pathname.startsWith(root.pathname + '/')));
    requireSafe(!u.username && !u.password && !u.hash);
    return u;
  } catch { throw new Error('Invalid fixture destination'); }
}
function portal(bru) {
  const value = bru.interpolate('{{host}}');
  // Native pilot fixtures bind an OS-selected port. Only their child CLI
  // receives the exact base URL independently of collection variables.
  const expected = typeof bru.getProcessEnv === 'function' && bru.getProcessEnv('REDBOX_NATIVE_BRUNO_BASE');
  if (expected) {
    requireSafe(/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}(?:\/portal)?$/.test(value) && value === expected && Number(new URL(value).port) >= 1024);
    return value;
  }
  requireSafe(['http://redboxportal:1500', 'http://localhost:1500'].includes(value));
  return value;
}
function destination(bru, value, kc) {
  if (Array.isArray(value)) {
    requireSafe(value.length === 1);
    value = value[0];
  }
  return url(value, kc ? idp : portal(bru)).href;
}
function clear(bru, key) {
  bru.setVar('jar_' + key, '[]');
  bru.setVar(key, '');
}
function resetOidc(bru) {
  clear(bru, 'kc_cookie');
  clear(bru, 'cookie');
  for (const k of ['kc_login_url','kc_redir_url','rb_login_url']) bru.setVar(k, '');
}
function jar(bru, key) {
  return JSON.parse(bru.getVar('jar_' + key) || '[]').filter(c => c.until > Date.now());
}
function receive(bru, key, u, issued) {
  const items = jar(bru, key);
  try {
    for (const line of [].concat(issued || [])) {
      requireSafe(typeof line === 'string' && !/[\r\n]/.test(line));
      const [pair, ...attrs] = line.split(';');
      const i = pair.indexOf('=');
      const name = pair.slice(0, i);
      requireSafe(i > 0 && !/[\s,]/.test(name) && !pair.includes(','));
      let path = u.pathname.slice(0, u.pathname.lastIndexOf('/')) || '/';
      let secure = false, age, expires;
      for (const attr of attrs) {
        const [k, ...rest] = attr.trim().split('=');
        const value = rest.join('=');
        switch (k.toLowerCase()) {
          case 'domain': requireSafe(value.toLowerCase().replace(/^\./,'') === u.hostname); break;
          case 'path': if (value.startsWith('/')) path = value; break;
          case 'secure': secure = true; break;
          case 'max-age': requireSafe(/^-?\d+$/.test(value)); age = Number(value); break;
          case 'expires': expires = Date.parse(value); requireSafe(Number.isFinite(expires)); break;
        }
      }
      const until = age === undefined ? (expires ?? Number.MAX_SAFE_INTEGER) : Date.now() + age * 1000;
      const at = items.findIndex(c => c.origin === u.origin && c.name === name && c.path === path);
      if (at >= 0) items.splice(at, 1);
      if (until > Date.now() && pair.length > i + 1 && (!secure || u.protocol === 'https:')) {
        items.push({origin:u.origin, name, path, pair, until});
      }
    }
    bru.setVar('jar_' + key, JSON.stringify(items));
  } catch {
    clear(bru, key);
    throw new Error('Invalid fixture cookie');
  }
}
function select(bru, key, u, only) {
  return jar(bru, key).filter(c => c.origin === u.origin && (!only || only === c.name) &&
    (u.pathname === c.path || u.pathname.startsWith(c.path.endsWith('/') ? c.path : c.path + '/')))
    .sort((a,b) => b.path.length - a.path.length).map(c => c.pair).join('; ');
}
function header(req, name, value) {
  for (const k of Object.keys(req.headers || {})) {
    if (k.toLowerCase() === name.toLowerCase()) req.setHeader(k, '');
  }
  req.setHeader(name, value);
}
function guard(bru, req, kc = false) {
  req.setMaxRedirects(0);
  const target = url(bru.interpolate(req.getUrl()), kc ? idp : portal(bru));
  header(req, 'Cookie', '');
  if (kc) {
    for (const k of ['Authorization','Proxy-Authorization','X-CSRF-Token','Referer']) header(req,k,'');
  }
  return target;
}
function setCookies({bru, req, bruCookieVar = 'cookie', useOnlyCookieMatching}) {
  const u = guard(bru, req, bruCookieVar === 'kc_cookie');
  header(req, 'Cookie', select(bru, bruCookieVar, u, useOnlyCookieMatching));
}
async function get(u, cookie, binary = false, poll = false) {
  try {
    return await require('axios').get(u.href, {
      headers: {...(cookie ? {Cookie: cookie} : {}), ...(poll ? {"X-ReDBox-Api-Version":"2.0","X-Source":"jsclient"} : {})}, maxRedirects: 0, withCredentials: false,
      proxy: false, timeout: 10000, ...(binary ? {responseType:'arraybuffer'} : {})
    });
  } catch { throw new Error('Fixture GET failed'); }
}
async function csrf({bru, req, session}) {
  const key = session || 'anonymousSeed';
  if (!session) clear(bru,key);
  req.setMaxRedirects(0);
  const target = url(bru.interpolate(req.getUrl()), portal(bru));
  const token = new URL(portal(bru) + '/csrfToken');
  try {
    const previous = select(bru,key,token);
    const result = await get(token, previous);
    const value = result.data?._csrf;
    requireSafe(result.status === 200 && typeof value === 'string' && value.trim() && !/[\r\n]/.test(value));
    receive(bru,key,token,result.headers['set-cookie']);
    const cookie = select(bru,key,target);
    header(req,'Cookie',cookie);
    const shared = select(bru,key,token).split('; ').filter(pair => pair && cookie.split('; ').includes(pair));
    requireSafe(shared.length);
    if (previous.split('; ').some(pair => pair.startsWith('redbox.sid='))) {
      requireSafe(shared.some(pair => pair.startsWith('redbox.sid=')));
    }
    header(req,'X-CSRF-Token',value);
  } catch {
    clear(bru,key);
    header(req,'Cookie','');
    header(req,'X-CSRF-Token','');
    throw new Error('Fixture CSRF failed');
  }
}
function capture(bru, req, res, key, mode) {
  const u = url(bru.interpolate(req.getUrl()), key === 'kc_cookie' ? idp : portal(bru));
  if (mode === 'logout' || (mode === 'login' && (res.getStatus() !== 200 || !res.getBody()?.user))) return clear(bru,key);
  receive(bru,key,u,res.headers['set-cookie']);
}
async function finalResponse(bru, req, res, kind) {
  const status = res.getStatus();
  if (![301,302,303,307,308].includes(status)) return {status, body:res.getBody()};
  if (kind === 'logout') requireSafe([302,303].includes(status));
  const base = url(bru.interpolate(req.getUrl()),portal(bru));
  let next;
  try {
    const location = res.headers.location;
    requireSafe(typeof location === 'string' && location.trim());
    next = new URL(location,base);
  } catch { throw new Error('Invalid fixture redirect'); }
  const allowed = kind === 's3' && next.origin === storage ? storage : portal(bru);
  const result = await get(url(next.href,allowed),'',kind !== 'logout');
  if (kind !== 'logout') requireSafe(result.data?.byteLength > 0);
  return {status:result.status, body:result.data};
}
module.exports = {guard, destination, setCookies, csrf, clear, resetOidc, capture, finalResponse, receive, select, get};
