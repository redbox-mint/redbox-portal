import assert from 'node:assert/strict';
import { nothingLogger, type FormConfigFrame } from '@researchdatabox/sails-ng-common';
import { ConstructFormConfigVisitor } from '../../src/visitor/construct.visitor.js';
import { ClientFormConfigVisitor } from '../../src/visitor/client.visitor.js';

describe('Versioned PDF form settings', () => {
  it('delivers the download configuration and create tab alongside the save action', async () => {
    const versionedPdf = { prefix: 'plan-pdf', saveButton: 'save', supportField: 'support' };
    const data: FormConfigFrame = {
      name: 'plan',
      componentDefinitions: [
        { name: 'pdf', component: { class: 'IntegrationStatusComponent', config: { versionedPdf } } },
        { name: 'save', component: { class: 'SaveButtonComponent', config: { keepTabOnCreate: 'tabs' } } },
      ],
    };
    const form = await new ConstructFormConfigVisitor(nothingLogger).start({ data, formMode: 'edit' });
    await new ClientFormConfigVisitor(nothingLogger).start({ form, formMode: 'edit', userRoles: ['Researcher'] });
    const [pdf, save] = form.componentDefinitions;
    assert.deepEqual(Reflect.get(pdf.component.config!, 'versionedPdf'), versionedPdf);
    assert.equal(Reflect.get(save.component.config!, 'keepTabOnCreate'), 'tabs');
  });
});
