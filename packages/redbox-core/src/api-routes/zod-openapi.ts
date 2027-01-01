import { extendZodWithOpenApi } from '@asteasolutions/zod-to-openapi';
import zod = require('zod');
import z = zod.z;

extendZodWithOpenApi(z);

export { z };
