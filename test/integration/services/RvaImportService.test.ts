const { portalFixture: fixture } = require('../../helpers/portalFixture.cjs');
import { fixtureCount } from '../../helpers/persistenceFixtures';
import { expect } from 'chai';
import { RvaImportService as RvaImportServiceModuleModule } from '@researchdatabox/redbox-core';
const { Services: RvaImportServiceModule } = RvaImportServiceModuleModule;
import axios from 'axios';

describe('RvaImportService integration', function () {
  it('imports production RVA vocabulary 316', async function () {
    if (process.env.RUN_LIVE_INTEGRATION_TESTS !== 'true') {
      this.skip();
    }

    this.timeout(60000);

    let imported!: Awaited<ReturnType<typeof fixture.services.RvaImportService.importRvaVocabulary>>;
    try {
      imported = await fixture.services.RvaImportService.importRvaVocabulary('316');
    } catch (error) {
      const status = axios.isAxiosError(error) ? error.response?.status : undefined;
      const code = axios.isAxiosError(error) ? error.code : undefined;
      const isDownstreamFailure = typeof status === 'number' || typeof code === 'string';
      if (isDownstreamFailure) {
        console.warn(
          `Skipping RVA import integration assertion due to downstream RVA API failure (status=${status ?? 'n/a'}, code=${code ?? 'n/a'}).`
        );
        this.skip();
      }
      throw error;
    }

    expect(imported).to.exist;
    expect(imported.source).to.equal('rva');
    expect(String(imported.sourceId)).to.equal('316');
    expect(imported.sourceVersionId).to.be.a('string');
    expect(String(imported.sourceVersionId)).to.not.equal('');

    const entryCount = await fixtureCount('VocabularyEntry', { vocabulary: imported.id });
    expect(entryCount).to.be.greaterThan(0);
  });
});
