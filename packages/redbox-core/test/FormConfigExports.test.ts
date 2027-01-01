import { buildKeyString, handlebarsTemplate, type DynamicScriptResponse } from '@researchdatabox/sails-ng-common';
import { readFile } from 'node:fs/promises';
import { sourcePath } from './support/source-paths.js';
import ejs from 'ejs';
import * as sinon from 'sinon';
import { createSinonStubLogger } from './logger.test.js';
import { ConstructFormConfigVisitor } from '../src/visitor/construct.visitor.js';
import { TemplateFormConfigVisitor } from '../src/visitor/template.visitor.js';
import { Services as TemplateServices } from '../src/pages/Templates.js';
import generatedViewOnly from '../src/form-config/generated-view-only.js';
import { reusableFormDefinitions } from '../src/config/reusableFormDefinitions.config.js';
let expect: Chai.ExpectStatic;
import('chai').then(mod => (expect = mod.expect));
import { FormConfigExports } from '../src/index.js';

describe('FormConfigExports', function () {
  it('should expose default form config', function () {
    expect(FormConfigExports).to.be.an('object');
    expect(FormConfigExports).to.have.property('generated-view-only');
    expect(FormConfigExports).not.to.have.property('default-1.0-draft');
  });
});

describe('Generated related-record heading', () => {
  for (const type of ['party', 'dataset', 'rdmp']) {
    it(`translates details for the authoritative ${type} record type`, async () => {
      const logger = createSinonStubLogger(sinon);
      const form = await new ConstructFormConfigVisitor(logger).start({
        data: generatedViewOnly,
        formMode: 'view',
        reusableFormDefs: reusableFormDefinitions,
      });
      const inputs = await new TemplateFormConfigVisitor(logger).start({ form });
      const headingIndex = generatedViewOnly.componentDefinitions.findIndex(
        definition => definition.name === 'generated_view_only_details_heading'
      );
      const key = ['componentDefinitions', headingIndex, 'component', 'config', 'template'];
      expect(inputs.some(input => buildKeyString(input.key) === buildKeyString(key))).to.equal(true);
      const service = new TemplateServices.Template(logger);
      const entries = service
        .buildClientMapping(inputs)
        .map(entry => ({ key: buildKeyString(entry.key), value: entry.value }));
      const template = await readFile(sourcePath(import.meta.dirname, '../../../views/dynamicScriptAsset.ejs'), 'utf8');
      const source = ejs.render(template, { entries });
      const module: DynamicScriptResponse = await import(
        `data:text/javascript;base64,${Buffer.from(source).toString('base64')}`
      );
      const rendered = module.evaluate(
        key,
        {
          runtimeContext: { record: { type } },
          requestParams: { recordType: 'spoofed' },
          translationService: { t: (key: string) => `Translated ${key}` },
        },
        { libraries: { handlebars: handlebarsTemplate } }
      );
      expect(rendered).to.equal(`<h2>Translated @lookup-record-details-${type}</h2>`);
    });
  }
});
