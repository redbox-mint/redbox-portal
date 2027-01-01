const { createHash } = require('node:crypto');

// ReDoc 3.4.1 inlines DOMPurify even in its library build. Replace that entire
// module with our installed dependency, rather than shipping a second sanitizer.
// Fail closed when the pinned upstream artifact changes; review the new module
// boundaries and repeat the emitted-bundle security test before updating them.
module.exports = function redocLibraryLoader(source) {
  const digest = createHash('sha256').update(source).digest('hex');
  if (digest !== '45582df8cd3e5e28210873dc80dc93cf4d1aeb7037e1ac4936a0b12942c5c21d') {
    throw new Error('Unexpected ReDoc library artifact: review the DOMPurify replacement before building');
  }
  const start = source.indexOf('/*! @license DOMPurify 3.5.1');
  const end = source.indexOf('ny,Yse=o(', start);
  const sanitizer = source.slice(start, end);
  if (
    createHash('sha256').update(sanitizer).digest('hex') !==
    'f9d4d7af516c7935016d967346b31513fa9ae240226453a14bc099be693b60ae'
  ) {
    throw new Error('Unexpected embedded DOMPurify module');
  }
  // FlexSearch's worker capability probe compiles a string before falling back
  // under CSP. Select that same synchronous index directly: search stays enabled,
  // and no unsafe-eval or blob worker permission is needed.
  const workerProbe =
    'function W5e(){if(typeof window>`u`||typeof Worker>`u`)return!1;let e=globalThis;try{return e._factory??=Function(U5e),!0}catch{return!1}}';
  if (source.split(workerProbe).length !== 2) {
    throw new Error('Unexpected ReDoc search worker probe');
  }
  source = source.replace(workerProbe, 'function W5e(){return!1}');
  source =
    "import portalDOMPurify from 'dompurify';\n" +
    source.slice(0, start) +
    'var ty=portalDOMPurify,Jse=()=>{},' +
    source.slice(end);
  return localizeRedocAttribution(source);
};

// Redoc hard-codes both attribution images. Keep the badge and link while serving its images locally.
function localizeRedocAttribution(source) {
  for (const logo of ['logo-mini.svg', 'logo-mini-full.svg']) {
    const original = '`https://cdn.redoc.ly/redoc/' + logo + '`';
    if (source.split(original).length !== 2) {
      throw new Error(`Review Redoc's attribution image: expected exactly one ${logo} URL in the bundle.`);
    }
    source = source.replace(original, `new URL('../../../images/redoc/${logo}', import.meta.url).href`);
  }
  return source;
}
