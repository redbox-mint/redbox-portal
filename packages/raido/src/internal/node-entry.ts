// Expose the same API object that Node returns to CommonJS callers.
import * as api from '../index.js';

export * from '../index.js';
export default api;
