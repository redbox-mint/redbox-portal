import { fileURLToPath } from 'node:url';

// Export the path to the shared tsconfig for easy reference.
export const tsConfigPath = fileURLToPath(new URL('./config/tsconfig.base.json', import.meta.url));

const api = { tsConfigPath };
export default api;
export { api as 'module.exports' };
