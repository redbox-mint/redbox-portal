import type { mountDatastreamWriteRoutes } from '../../../src/http/express/datastreamWrites';
import type { ProgressSockets } from '../../../src/http/express/progressSockets';
import type { StreamingMultipart } from '../../../src/http/express/multipart';
import type { mountProgressOperationRoutes } from '../../../src/http/express/progressOperations';

/** Keep the refreshed F2 parser and its MultipartError identity with the original upload dispatcher. */
export async function retainedRawExpress() {
  const reference = require('./fixtures/retained-f2.cjs').retainedModules();
  const uploads: typeof mountDatastreamWriteRoutes = reference.load('http/express/datastreamWrites').mountDatastreamWriteRoutes;
  const Multipart: typeof StreamingMultipart = reference.load('http/express/multipart').StreamingMultipart;
  const Sockets: typeof ProgressSockets = reference.load('http/express/progressSockets').ProgressSockets;
  const grants: typeof mountProgressOperationRoutes = reference.load('http/express/progressOperations').mountProgressOperationRoutes;
  return { uploads, Multipart, Sockets, grants, hashes: reference.hashes as Record<string, string>, close: reference.close };
}
