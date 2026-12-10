const { createHash } = require('node:crypto');

// ReDoc 3.3.0 inlines DOMPurify even in its library build. Replace that entire
// module with our installed dependency, rather than shipping a second sanitizer.
// Fail closed when the pinned upstream artifact changes; review the new module
// boundaries and repeat the emitted-bundle security test before updating them.
module.exports = function redocLibraryLoader(source) {
  const digest = createHash('sha256').update(source).digest('hex');
  if (digest !== 'd0236bebed1feb502500ed6212a2f56346223958a748063a918d04b857efdf05') {
    throw new Error('Unexpected ReDoc library artifact: review the DOMPurify replacement before building');
  }
  const start = source.indexOf('/*! @license DOMPurify 3.4.17');
  const end = source.indexOf('Mv,Nv=o(', start);
  const sanitizer = source.slice(start, end);
  if (createHash('sha256').update(sanitizer).digest('hex') !== 'b7602a10a0ab4d3d005e7a3ca11ad2feea072721a69f197169b6d1e1011e720a') {
    throw new Error('Unexpected embedded DOMPurify module');
  }
  // FlexSearch's worker capability probe compiles a string before falling back
  // under CSP. Select that same synchronous index directly: search stays enabled,
  // and no unsafe-eval or blob worker permission is needed.
  const workerProbe = 'function T4e(){if(typeof window>`u`||typeof Worker>`u`)return!1;let e=globalThis;try{return e._factory??=Function(w4e),!0}catch{return!1}}';
  if (source.split(workerProbe).length !== 2) {
    throw new Error('Unexpected ReDoc search worker probe');
  }
  source = source.replace(workerProbe, 'function T4e(){return!1}');
  return "import portalDOMPurify from 'dompurify';\n" + source.slice(0, start) +
    'var jv=portalDOMPurify,dce=()=>{},' + source.slice(end);
};
