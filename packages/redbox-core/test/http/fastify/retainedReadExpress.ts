import * as queryExplorer from '../../../src/http/express/queryExplorer';
import * as recordGraphql from '../../../src/http/express/recordGraphql';
import { retainedModules } from './fixtures/retained-f3.cjs';
import { retainedMounts } from './retainedMounts';
import * as recordReads from '../../../src/http/express/recordReads';
import * as queryReads from '../../../src/http/express/queryReads';

export async function retainedReadExpress() {
  const reference = retainedModules();
  return {
    hashes: reference.hashes,
    close: reference.close,
    parameterSubstitution: reference.parameterSubstitution,
    install: () => retainedMounts(sandbox => {
      const explorer = reference.owner('queryExplorer');
      sandbox.replace(queryExplorer, 'explorerParser', explorer.explorerParser);
      sandbox.replace(queryExplorer, 'explorerErrors', explorer.explorerErrors);
      return [
        sandbox.stub(queryExplorer, 'mountQueryExplorer').callsFake(explorer.mountQueryExplorer),
        sandbox.stub(recordGraphql, 'mountRecordGraphqlRoutes')
          .callsFake(reference.owner('recordGraphql').mountRecordGraphqlRoutes),
        sandbox.spy(reference.schema, 'mountRecordSchemaReadRoutes'),
        sandbox
          .stub(recordReads, 'mountRecordReadRoutes')
          .callsFake(reference.mount('recordReads', 'mountRecordReadRoutes')),
        sandbox
          .stub(queryReads, 'mountQueryReadRoutes')
          .callsFake(reference.mount('queryReads', 'mountQueryReadRoutes')),
      ];
    }),
  };
}
