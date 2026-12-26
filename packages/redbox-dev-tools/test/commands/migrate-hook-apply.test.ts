import { summaryFields } from '../../src/hook-migration/legacy-fields';
import { recordEvidence } from '../../src/hook-migration/records';
import { strict as assert } from 'node:assert';
import * as fs from 'node:fs';
import { spawnSync } from 'node:child_process';
import * as os from 'node:os';
import * as path from 'node:path';
import * as sinon from 'sinon';
import { verifyBootstrap } from '../../src/hook-migration/bootstrap';
import { verifyPackage } from '../../src/hook-migration/verify';
import { convert, verifyConfig } from '../../src/hook-migration/convert';
import { apply, reviewed } from '../../src/hook-migration/apply';
import { hash, inventory, json, publish, readJson } from '../../src/hook-migration/files';
import { planMigration } from '../../src/hook-migration/plan';
import { commitChanges, lockPath } from '../../src/hook-migration/transaction';
import { generateHookArchetype } from '../../src/templates/hook-archetype';

describe('migrate-hook publication', function () {
  this.timeout(60000);
  let root: string;
  const file = (name: string) => path.join(root, name);
  const planFile = () => file('review/plan.json');
  const options = () => ({ from: file('old'), to: file('new'), out: file('review'), v4Base: file('base') });
  function plan() {
    const result = planMigration(options());
    publish(result.plan.out, result.reports);
    return result.plan;
  }
  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'apply-'));
    fs.cpSync(path.join(__dirname, '../resources/hook-migration/two-step'), root, { recursive: true });
    // The workspace core has a release placeholder. Model an installed release.
    sinon.stub(require('../../src/hook-migration/discovery'), 'registryVersion').value('5.1.2');
    generateHookArchetype({
      cwd: file('new'),
      packageName: '@org/client',
      hookName: 'client',
      coreVersion: '5.1.2',
      recordStarter: true,
    });
  });
  afterEach(() => {
    sinon.restore();
    fs.rmSync(root, { recursive: true, force: true });
  });

  it('publishes only fingerprint-bound context upgrades and preserves edited migrations', async () => {
    plan();
    fs.writeFileSync(
      file('review/decisions.json'),
      json({
        version: 1,
        decisions: [],
        readOnlyFields: ['draft', 'review'].map(form => ({ form, field: 'reserved' })),
      })
    );
    const first = plan();
    await apply(planFile(), false, false);
    const { review } = reviewed(planFile());
    const core = require('@researchdatabox/redbox-core');
    const { summary, emitted, config } = await convert(review);
    assert.deepEqual(emitted.draft.metadataWritePolicy, { reserved: { readOnly: true } });
    const result = await recordEvidence(core, first, summary, emitted, verifyConfig(core, review, config));
    const decisions = readJson(file('review/decisions.json'));
    decisions.records = readJson(file('review/' + result.name)).contexts.flatMap((c: any) =>
      c.rows.map((r: any) => ({ evidence: r.evidence, action: 'validate' }))
    );
    decisions.upgrade = {
      fingerprint: first.fingerprint,
      contexts: [
        { from: ['legacy', 'start', 'oldDraft'], to: ['rdmp', 'draft', 'draft'] },
        { from: ['legacy', 'end', 'oldReview'], to: ['rdmp', 'review', 'review'] },
      ],
      consumers: [],
    };
    fs.writeFileSync(file('review/decisions.json'), json(decisions));
    const reviewedPlan = plan();
    assert(reviewedPlan.operations.some(o => o.file === 'src/migrations/records.ts' && o.action === 'create'));
    await apply(planFile(), false, false);
    assert(reviewedPlan.operations.some(o => o.file === 'src/config/appmode.ts' && o.action === 'replace'));
    const mode = fs.readFileSync(file('new/src/config/appmode.ts'), 'utf8');
    assert.match(mode, /"bootstrapAlways": false/);
    assert.match(mode, /"refreshConfiguredDefinitions": true/);
    assert.match(mode, /"portalUpgrade": true/);
    const migration = file('new/src/migrations/records.ts');
    const source = fs.readFileSync(migration, 'utf8');
    assert(source.includes('transform0') && !source.includes('transform1'));
    assert.equal(readJson(file('new/package.json')).sails.hasMigrations, true);
    assert.deepEqual(await apply(planFile(), false, false), []);
    fs.mkdirSync(file('private'));
    fs.writeFileSync(
      file('private/deleted.json'),
      json({
        deletedRecordMetadata: {
          metaMetadata: { type: 'legacy', form: 'oldDraft' },
          workflow: { stage: 'start' },
          metadata: { title: 'private', '@context': {title:'dc:title'} },
        },
      })
    );
    const evidence = await recordEvidence(
      core,
      reviewedPlan,
      summary,
      emitted,
      verifyConfig(core, review, config),
      file('private')
    );
    assert.equal(evidence.blocked, false);
    decisions.upgrade.fingerprint = '0'.repeat(64);
    fs.writeFileSync(file('review/decisions.json'), json(decisions));
    plan();
    await assert.rejects(apply(planFile(), false, false), /STALE_UPGRADE/);
    fs.appendFileSync(migration, '// manual');
    assert(plan().findings.some(f => f.code === 'EDITED_OUTPUT'));
    assert(fs.readFileSync(migration, 'utf8').endsWith('// manual'));
  });

  it('keeps optional standalone links unresolved even without a stored value', async () => {
    const layout = readJson(path.join(__dirname, '../resources/hook-migration/v4.6.1-layout.json'));
    fs.writeFileSync(
      file('old/config/form.js'),
      `const title=require('../legacy-form-config/title');
      exports.form={forms:{draft:{fields:[title,...${json(layout)},{class:'LinkValueComponent',definition:{name:'license_other_url',type:'text'}}]},review:{fields:[title]}}};`
    );
    plan();
    await apply(planFile(), false, false);
    const { review } = reviewed(planFile());
    const core = require('@researchdatabox/redbox-core');
    const converted = await convert(review);
    fs.mkdirSync(file('private'));
    fs.writeFileSync(
      file('private/sample.json'),
      json({ metaMetadata: { type: 'rdmp' }, workflow: { stage: 'draft' }, metadata: { title: 'sample' } })
    );
    const result = await recordEvidence(
      core,
      review.plan,
      converted.summary,
      converted.emitted,
      verifyConfig(core, review, converted.config),
      file('private')
    );
    const rows = readJson(file('review/' + result.name)).contexts.find((c: any) => c.id === 'draft').rows;
    assert.deepEqual(
      rows.map((row: any) => row.source),
      [['title'], ['license_other_url']]
    );
    assert.equal(rows.find((r: any) => r.source[0] === 'license_other_url').change, 'unresolved');
    assert(result.blocked);
  });

  it('accepts an omitted defaulted radio and a label-only lookup with default edit behaviour', async () => {
    const title = { class: 'TextField', definition: { name: 'title' } };
    const radio = {
      class: 'SelectionField',
      compClass: 'SelectionFieldComponent',
      definition: {
        name: 'visibility',
        controlType: 'radio',
        defaultValue: 'private',
        options: [
          { value: 'private', label: 'Private' },
          { value: 'public', label: 'Public' },
        ],
      },
    };
    const lookup = {
      class: 'VocabField',
      definition: {
        name: 'subject',
        sourceType: 'vocab',
        vocabId: 'anzsrc-2020-for',
        fieldNames: ['label', 'notation'],
        titleFieldArr: ['label'],
        searchFields: 'label',
        storeLabelOnly: true,
      },
    };
    fs.unlinkSync(file('old/legacy-form-config/title.js'));
    fs.writeFileSync(
      file('old/config/form.js'),
      'exports.form=' +
        json({ forms: { draft: { fields: [title, radio, lookup] }, review: { fields: [title] } } }) +
        ';'
    );
    plan();
    await apply(planFile(), false, false);
    const { review } = reviewed(planFile());
    const core = require('@researchdatabox/redbox-core');
    const converted = await convert(review);
    fs.mkdirSync(file('private'));
    const states = [
      {},
      { visibility: 'private', subject: '' },
      { visibility: 'public', subject: 'Example' },
      { visibility: 'public', subject: null },
    ];
    for (const [index, state] of states.entries()) {
      fs.writeFileSync(
        file('private/' + index + '.json'),
        json({ metaMetadata: { type: 'rdmp' }, workflow: { stage: 'draft' }, metadata: { title: 'sample', ...state } })
      );
    }
    const result = await recordEvidence(
      core,
      review.plan,
      converted.summary,
      converted.emitted,
      verifyConfig(core, review, converted.config),
      file('private')
    );
    const rows = readJson(file('review/' + result.name)).contexts.find((c: any) => c.id === 'draft').rows;
    assert.deepEqual(
      rows.map((row: any) => row.change),
      ['unchanged', 'unchanged', 'unchanged']
    );
    assert.equal(result.structural.passed, states.length);
    assert.equal(result.business.passed, states.length);
    assert.equal(result.blocked, false);
  });

  it('probes omitted controls with the v4 initial, cleared, translated and location values', async () => {
    const planned = plan();
    const core = require('@researchdatabox/redbox-core');
    const visitor = new core.MigrationV4ToV5FormConfigVisitor(
      require('@researchdatabox/sails-ng-common').nothingLogger
    );
    const controls = [
      {
        class: 'Toggle',
        compClass: 'ToggleComponent',
        definition: { name: 'share', controlType: 'checkbox', defaultValue: false, label: 'Share' },
      },
      {
        class: 'SelectionField',
        compClass: 'SelectionFieldComponent',
        definition: {
          name: 'category',
          controlType: 'radio',
          options: [
            { value: 'a', label: 'A' },
            { value: 'b', label: 'B' },
          ],
        },
      },
      {
        class: 'SelectionField',
        compClass: 'SelectionFieldComponent',
        definition: { name: 'choice', controlType: 'radio', options: [{ value: '@choice', label: 'Choice' }] },
      },
      {
        class: 'VocabField',
        definition: {
          name: 'subject',
          sourceType: 'vocab',
          vocabId: 'anzsrc-2020-for',
          fieldNames: ['label', 'notation'],
          titleFieldArr: ['label'],
          searchFields: 'label',
          storeLabelOnly: true,
          disableEditAfterSelect: false,
        },
      },
      {
        class: 'DataLocation',
        compClass: 'DataLocationComponent',
        definition: {
          name: 'dataLocations',
          dataTypes: [
            { label: 'URL', value: 'url' },
            { label: 'Repository', value: 'repository' },
          ],
          dataTypeLookup: { url: 'URL', repository: 'Repository' },
        },
      },
    ];
    const form = await visitor.start({ data: { name: 'draft', fields: controls } });
    const files = new Map([['language-defaults/en/translation.json', json({ '@choice': 'PRIVATE_TRANSLATION' })]]);
    const fields = summaryFields(visitor.graph, files);
    const result = await recordEvidence(
      core,
      planned,
      [{ id: 'draft', hash: hash(json(form)), fields, rules: [], warnings: [] }],
      { draft: JSON.parse(json(form)) },
      {
        reusableFormDefinitions: core.Config.reusableFormDefinitions,
        workflow: { rdmp: { draft: { config: { form: 'draft' } } } },
      }
    );
    const report = readJson(file('review/' + result.name));
    assert(!json(report).includes('PRIVATE_TRANSLATION'));
    for (const [key, kind] of Object.entries({
      share: 'initial',
      category: 'initial',
      choice: 'translated',
      subject: 'cleared',
      dataLocations: 'option:1',
    })) {
      const row = report.contexts[0].rows.find((r: any) => r.source?.[0] === key);
      assert.equal(row?.change, 'unresolved', key);
      assert(row.rejectedSamples.includes(kind), key + ' ' + json(row.rejectedSamples));
      assert.equal(row.reviewed, false);
    }
    assert(result.blocked);
  });

  it('plans all eight unmodified v4.6.1 forms and checks their record evidence independently of publication blockers', async function () {
    this.timeout(90000);
    const archive = spawnSync(
      'git',
      [
        'archive',
        '575b56ce3faeb1ec8c7c67b6173a712ec36b4b95',
        'config/form.js',
        'form-config',
        'angular-legacy/shared/form/field-vocab.component.ts',
        'angular-legacy/shared/form/field-map.component.ts',
      ],
      { cwd: path.resolve(__dirname, '../../../..'), maxBuffer: 8 * 1024 * 1024 }
    );
    if (archive.status !== 0) return this.skip();
    fs.mkdirSync(file('stock'));
    assert.equal(spawnSync('tar', ['-x', '-C', file('stock')], { input: archive.stdout }).status, 0);
    fs.mkdirSync(file('stock/node_modules'));
    fs.symlinkSync(path.dirname(require.resolve('lodash/package.json')), file('stock/node_modules/lodash'), 'dir');
    // Execute only these methods from the pinned release, without loading Angular or a client hook.
    function componentMethods(fileName: string, className: string, names: string[]) {
      const ts = require('typescript') as typeof import('typescript');
      const source = ts.createSourceFile(
        fileName,
        fs.readFileSync(file('stock/angular-legacy/shared/form/' + fileName), 'utf8'),
        ts.ScriptTarget.Latest,
        true
      );
      const component = source.statements.filter(ts.isClassDeclaration).find(node => node.name?.text === className)!;
      const methods = component.members.filter(member => member.name && names.includes(member.name.getText(source)));
      assert.equal(methods.length, names.length);
      const code = ts.transpile('class Writer {' + methods.map(method => method.getText(source)).join('\n') + '}', {
        target: ts.ScriptTarget.ES2022,
      });
      return Function('_', code + ';return new Writer()')(require('lodash'));
    }
    const vocab = componentMethods('field-vocab.component.ts', 'VocabField', ['getValue', 'getFieldValuePair']);
    const map = componentMethods('field-map.component.ts', 'MapField', ['setValue']);
    let storedMap: unknown;
    map.drawLayers = () => {};
    map.formModel = {
      patchValue(value: unknown) {
        storedMap = value;
      },
      markAsDirty() {},
      markAsTouched() {},
    };
    map.setValue({
      type: 'FeatureCollection',
      features: [{ type: 'Feature', properties: {}, geometry: { type: 'Point', coordinates: [135, -25] } }],
    });
    const forms = require(file('stock/config/form.js')).form.forms;
    assert.equal(Object.keys(forms).length, 8);
    fs.writeFileSync(file('old/config/form.js'), 'exports.form=' + json({ forms }) + ';');
    const planned = plan();
    assert.equal(new Set(planned.fields.map(f => f.form)).size, 8);
    const draft = planned.fields.filter(f => f.form === 'dataPublication-1.0-draft');
    for (const prefix of [
      'related_publications',
      'related_websites',
      'related_metadata',
      'related_data',
      'related_services',
    ])
      assert(
        draft.some(f => f.path === prefix + '.0.related_url' && f.mapping === 'pending'),
        prefix
      );
    assert(planned.fields.some(f => f.path === 'agls:protectiveMarking_dc:type' && f.shape === 'array'));
    const core = require('@researchdatabox/redbox-core');
    const { nothingLogger } = require('@researchdatabox/sails-ng-common');
    fs.mkdirSync(file('private'));
    for (const [id, raw] of Object.entries<any>(forms)) {
      const visitor = new core.MigrationV4ToV5FormConfigVisitor(nothingLogger);
      const form = await visitor.start({ data: raw });
      const fields = summaryFields(visitor.graph);
      const type = raw.type;
      const stage = id.split('-').at(-1);
      const metadata: Record<string, unknown> = {
        title: 'Sample',
        description: 'Example',
        ...(id.startsWith('existing') ? { storage_type: '@workspace-type-shared' } : { finalKeywords: ['test'] }),
      };
      // Build the sample from the legacy controls, independently of the compiled contract.
      for (const { raw: control } of visitor.graph.fields.values()) {
        const d = control.definition;
        if (!d?.name) continue;
        if (d.required && control.class === 'SelectionField')
          metadata[d.name] = d.options.find((option: any) => option.value)?.value;
        if (d.required && control.class === 'ContributorField')
          metadata[d.name] = { name: 'Example', email: 'example@example.org' };
        if (d.required && ['TextField', 'TextArea'].includes(control.class)) metadata[d.name] = 'Example';
        if (control.class === 'DataLocation' || control.class === 'PublishDataLocationSelector')
          metadata[d.name] = [{ type: 'url', location: 'https://example.org', notes: '' }];
        if (control.class === 'MapField')
          metadata[d.name] = id.endsWith('draft') ? storedMap : { type: 'FeatureCollection', features: [] };
        if (control.class === 'ANDSVocab')
          metadata[d.name] = [{ notation: '30', name: '30 - Example', label: 'Example' }];
        if (control.class === 'RelatedFileUpload')
          metadata[d.name] = [
            {
              type: 'attachment',
              pending: true,
              location: 'example',
              notes: '',
              mimeType: 'text/plain',
              name: 'example.txt',
              fileId: 'example',
              uploadUrl: 'https://example.org',
            },
          ];
      }
      fs.writeFileSync(file('private/sample.json'), json({ metaMetadata: { type }, workflow: { stage }, metadata }));
      const verifySample = () =>
        recordEvidence(
          core,
          planned,
          [{ id, fields, hash: hash(json(form)), rules: [], warnings: [] }],
          { [id]: JSON.parse(json(form)) },
          {
            reusableFormDefinitions: core.Config.reusableFormDefinitions,
            workflow: { [type]: { [stage!]: { config: { form: id } } } },
          },
          file('private')
        );
      const result = await verifySample();
      const context = readJson(file('review/' + result.name)).contexts[0];
      assert.equal(context.id, id);
      const rows = context.rows;
      for (const f of fields) {
        const original = visitor.graph.fields.get(f.path);
        if (original.raw.definition?.id === 'form-render-complete' || original.raw.definition?.id === 'welcome')
          assert(!rows.some((row: any) => row.path === f.path), id + ' ' + f.path);
      }
      assert.equal(context.rule, undefined, id);
      for (const lookup of fields.filter(f => f.component === 'VocabField')) {
        const row = rows.find((r: any) => r.path === lookup.path);
        assert.equal(row.shape, 'object');
        assert.equal(row.change, 'unresolved');
        assert.equal(row.reviewed, false);
        assert(!rows.some((r: any) => r.source.join('.') === row.source[0] && r.change === 'unchanged'));
      }
      if (id.startsWith('default')) {
        const populated = { ...metadata };
        for (const name of [
          'foaf:fundedBy_foaf:Agent',
          'foaf:fundedBy_vivo:Grant',
          'people-lookup-in-index-based-of-record-title',
        ]) {
          const lookup = fields.find(f => f.component === 'VocabField' && f.source[0] === name)!;
          const definition = visitor.graph.fields.get(lookup.path).raw.definition;
          const item = Object.assign(Object.create(vocab), definition).getValue({
            dc_title: 'PRIVATE_LOOKUP',
            grant_number: 'PRIVATE_LOOKUP',
            fullName: 'PRIVATE_LOOKUP',
          });
          assert(Object.values(item).includes('PRIVATE_LOOKUP'));
          populated[name] = [item];
          const row = rows.find((r: any) => r.path === lookup.path);
          assert(Object.keys(item).every(key => row.vocabKeys.includes(key)));
        }
        fs.writeFileSync(
          file('private/sample.json'),
          json({ metaMetadata: { type }, workflow: { stage }, metadata: populated })
        );
        const full = await verifySample();
        assert.equal(full.structural.failed, 1);
        assert(full.blocked);
        assert(!fs.readFileSync(file('review/' + full.name), 'utf8').includes('PRIVATE_LOOKUP'));
      }
      if (!id.startsWith('existing')) {
        for (const key of ['dc:subject_anzsrc:for', 'dc:subject_anzsrc:seo']) {
          const vocab = rows.find((row: any) => row.source.join('.') === key);
          assert.equal(vocab.shape, 'array');
          assert.equal(vocab.change, 'unresolved'); // v4 geneaology vs v5 genealogy
        }
      }
      if (id.startsWith('dataPublication')) {
        const geo = rows.find((row: any) => row.source[0] === 'geospatial');
        assert.equal(geo.change, 'unresolved');
        assert.equal(geo.reviewed, false);
        assert.equal(geo.uncheckedPath, 'features.0.geometry.coordinates');
        assert.equal(result.business.unresolved, 1);
        assert(result.blocked);
      } else assert.equal(result.business.passed, 1, id);
      assert.equal(result.structural.passed, 1, id);
      assert.equal(result.business.failed, 0, id);
      // A missing sampler must not make this guard pass vacuously.
      const covered = id.startsWith('dataPublication')
        ? [
            'accessRights_url',
            ...[
              'related_publications',
              'related_websites',
              'related_metadata',
              'related_data',
              'related_services',
            ].flatMap(group => ['related_url', 'related_title', 'related_notes'].map(key => group + '.0.' + key)),
          ]
        : id.startsWith('dataRecord')
          ? ['dataLocations']
          : id.startsWith('existing')
            ? ['description']
            : ['dc:relation_bibo:Website'];
      for (const path of covered) {
        assert(
          rows.some((r: any) => r.source.join('.') === path && r.change === 'unchanged'),
          id + ' ' + path
        );
      }
      for (const row of rows.filter((r: any) => r.change === 'unchanged')) {
        assert(row.sampleCount > 0);
        assert.deepEqual(row.rejectedSamples, []);
      }
      if (id.startsWith('dataPublication')) {
        const rights = rows.find((r: any) => r.source[0] === 'dc:accessRights');
        assert.equal(rights.change, 'unresolved');
        assert(rights.rejectedSamples.includes('translated'));
      }
      assert.deepEqual(
        rows.filter((r: any) => ['moved', 'reshaped'].includes(r.change)).map((r: any) => r.source),
        [],
        id
      );
      if (id.startsWith('dataPublication'))
        assert(
          rows.some((r: any) => r.source?.join('.') === 'license_other_url' && r.change === 'unresolved'),
          id
        );
    }
  });

  it('compares stock v4.6.1 draft and dataRecord controls against their compiled metadata', async () => {
    const fields = readJson(path.join(__dirname, '../resources/hook-migration/v4.6.1-record-fields.json'));
    fields.push(...readJson(path.join(__dirname, '../resources/hook-migration/v4.6.1-location-toolbar.json')));
    const title = { class: 'TextField', definition: { name: 'title' } };
    fs.unlinkSync(file('old/legacy-form-config/title.js'));
    fs.writeFileSync(
      file('old/config/form.js'),
      'exports.form=' +
        json({
          forms: {
            draft: { fields: [title, ...fields] },
            review: { fields: [title] },
          },
        })
    );
    plan();
    await apply(planFile(), false, false);
    const { review } = reviewed(planFile());
    const core = require('@researchdatabox/redbox-core');
    const converted = await convert(review);
    const merged = verifyConfig(core, review, converted.config);
    const summary = converted.summary;
    fs.mkdirSync(file('private'));
    fs.writeFileSync(
      file('private/draft.json'),
      json({
        metaMetadata: { type: 'rdmp' },
        workflow: { stage: 'draft' },
        metadata: {
          title: 'test',
          dataLocations: [{ type: 'url', location: 'https://example.org', notes: '' }],
          finalKeywords: ['example'],
          'dc:relation_bibo:Website': 'example',
          related_publications: [{ related_url: 'example', related_title: 'test' }],
          'agls:protectiveMarking_dc:type': [fields[2].definition.options[0].value],
        },
      })
    );
    const result = await recordEvidence(core, review.plan, summary, converted.emitted, merged, file('private'));
    const rows = readJson(file('review/' + result.name)).contexts.find((c: any) => c.id === 'draft').rows;
    assert.equal(result.structural.passed, 1);
    assert.equal(result.business.passed, 1);
    assert.equal(rows.find((row: any) => row.source[0] === 'dataLocations').change, 'unchanged');
    for (const row of rows) {
      if (row.change === 'unresolved') assert(row.rejectedSamples.length > 0);
      else assert(['unchanged', 'narrowed'].includes(row.change));
    }
    assert.deepEqual(
      rows.map((r: any) => r.source.join('.')).sort(),
      [
        'title',
        'dataLocations',
        'dc:relation_bibo:Website',
        'finalKeywords',
        'finalKeywords.0',
        'agls:protectiveMarking_dc:type',
        'related_publications',
        'related_publications.0',
        'related_publications.0.related_url',
        'related_publications.0.related_title',
        'related_publications.0.related_notes',
      ].sort()
    );
  });

  it('checks private records with the compiled contract and real validators without copying payloads', async () => {
    plan();
    await apply(planFile(), false, false);
    const original = fs.readFileSync(planFile(), 'utf8');
    let { review } = reviewed(planFile());
    const core = require('@researchdatabox/redbox-core');
    const converted = await convert(review);
    const merged = verifyConfig(core, review, converted.config);
    const summary = converted.summary;
    fs.mkdirSync(file('private'));
    const sentinel = 'PRIVATE_SENTINEL';
    function write(metadata: unknown) {
      fs.writeFileSync(
        file('private/' + sentinel + '.json'),
        json({ metaMetadata: { type: 'rdmp' }, workflow: { stage: 'draft' }, metadata })
      );
    }
    const check = () => recordEvidence(core, review.plan, summary, converted.emitted, merged, file('private'));
    write({ title: sentinel });
    const valid = await check();
    assert.equal(valid.structural.passed, 1, json(valid));
    assert.equal(valid.business.passed, 1, json(readJson(file('review/' + valid.name))));
    const report = readJson(file('review/' + valid.name));
    assert(valid.blocked);
    assert.equal(fs.readFileSync(planFile(), 'utf8'), original);
    const records = report.contexts.flatMap((c: any) =>
      c.rows.map((r: any) => ({ evidence: r.evidence, action: 'validate' }))
    );
    fs.writeFileSync(file('review/decisions.json'), json({ version: 1, decisions: [], records }));
    plan();
    await apply(planFile(), false, false);
    review = reviewed(planFile()).review;
    const approved = fs.readFileSync(planFile(), 'utf8');
    assert.equal((await check()).blocked, false);
    write({ title: sentinel, [sentinel]: sentinel });
    assert((await check()).unresolved > 0);
    write({ title: '' });
    const invalid = await check();
    assert.equal(invalid.structural.passed, 1);
    assert.equal(invalid.business.failed, 1, json(invalid));
    assert(invalid.blocked);
    write({ title: { [sentinel]: sentinel } });
    const wrong = await check();
    assert.equal(wrong.structural.failed, 1);
    const partialForms = JSON.parse(json(converted.emitted));
    partialForms.draft.componentDefinitions[0].component.class = 'UnregisteredFixtureComponent';
    const partial = await recordEvidence(core, review.plan, summary, partialForms, merged);
    const partialContext = readJson(file('review/' + partial.name)).contexts.find((c: any) => c.id === 'draft');
    assert.equal(partialContext.completeness, 'partial');
    assert.equal(partialContext.rows[0].change, 'unresolved');
    assert(partial.blocked);
    (summary[0].fields as any[]).push({ path: '/fields/99', name: 'lost', bindings: [], shape: 'string' });
    assert((await check()).unresolved > 0);
    fs.writeFileSync(file('private/' + sentinel + '.json'), sentinel);
    assert.equal((await check()).malformed, 1);
    assert.equal(fs.readFileSync(planFile(), 'utf8'), approved);
    for (const name of fs.readdirSync(file('review')).filter(n => n.endsWith('.json')))
      assert(!fs.readFileSync(file('review/' + name), 'utf8').includes(sentinel));
  });

  function inheritWorkflow() {
    for (const name of ['rdmp-recordtype', 'rdmp-workflow', 'form'])
      fs.renameSync(file('old/config/' + name + '.js'), file('base/config/' + name + '.js'));
    fs.renameSync(file('old/legacy-form-config'), file('base/form-config'));
    const forms = file('base/config/form.js');
    fs.writeFileSync(
      forms,
      fs
        .readFileSync(forms, 'utf8')
        .replace('legacy-form-config', 'form-config')
        .replace('review: { fields', "review: { messages:{saveSuccess:['Saved']}, fields")
    );
  }

  it('blocks replaced worker schedules and options refilled by v5 core defaults', async () => {
    const source = fs.readFileSync(path.join(__dirname, '../resources/hook-migration/v4.6.1-jobs.js'), 'utf8');
    fs.writeFileSync(file('base/config/jobs.js'), source);
    for (const [key, pattern] of [
      ['MoveCompletedJobsToHistory', /schedule:\s*\{[^}]+\}/],
      ['SolrSearchService-CreateOrUpdateIndex', /lockLimit: 1,/],
    ] as const) {
      fs.writeFileSync(file('old/config/jobs.js'), source.replace(pattern, ''));
      plan();
      await assert.rejects(apply(planFile(), false, false), new RegExp('CONFIG_PARITY agendaQueue.jobs.' + key));
      assert(!fs.existsSync(file('review/manifest.json')));
    }
  });

  it('rejects a worker removed by a whole-list replacement when core would restore it', async () => {
    fs.copyFileSync(path.join(__dirname, '../resources/hook-migration/v4.6.1-jobs.js'), file('base/config/jobs.js'));
    fs.writeFileSync(file('old/config/jobs.js'), "exports.agendaQueue={_dontMerge:['jobs'],jobs:[]};");
    plan();
    await assert.rejects(apply(planFile(), false, false), /CORE_DEFAULT_REVIEW agendaQueue.jobs/);
  });

  it('blocks required query parameters supplied by a nullable user field', async () => {
    fs.writeFileSync(file('old/config/query.js'), `exports.namedQuery={byOwner:{
      collectionName:'record',brandIdFieldPath:'metaMetadata.brandId',mongoQuery:{},resultObjectMapping:{},
      queryParams:{search:{path:'redboxOid',type:'string',whenUndefined:'ignore'},owner:{path:'harvestId',type:'string',required:true}}
    }};
    exports.vocab={queries:{ownerLookup:{querySource:'database',databaseQuery:{queryName:'byOwner'},
      queryField:{type:'text',property:'search'},userQueryFields:[{property:'owner',userValueProperty:'email'}]}}};`);
    plan();
    await assert.rejects(apply(planFile(), false, false), /NAMED_QUERY_PARAMETER_REVIEW Required user field/);
  });

  it('preserves top-level deployment strings through rc without generating hook modules', async () => {
    const settings = { appUrl: 'https://campus.example.org', environment: 'production', port: '8080', explicitHost: '127.0.0.1', host: '127.0.0.1' };
    for (const [key, value] of Object.entries(settings))
      fs.appendFileSync(file('old/Dockerfile'), 'ENV sails_' + key + '=' + value + '\n');
    plan();
    await apply(planFile(), false, false);
    const { review } = reviewed(planFile());
    const { config } = await convert(review);
    const merged = verifyConfig(require('@researchdatabox/redbox-core'), review, config);
    const image = fs.readFileSync(file('new/Dockerfile'), 'utf8');
    for (const [key, value] of Object.entries(settings)) {
      assert.equal(merged[key], value);
      assert(!Object.hasOwn(config, key));
      assert(image.includes('ENV sails_' + key + '=' + value));
    }
  });

  it('projects static asset and SMTP companions for deployment settings without duplicating image values', async () => {
    fs.writeFileSync(file('base/config/static_assets.js'), "exports.static_assets={logoName:'stock.png',imageType:'image/png'};");
    fs.writeFileSync(file('base/config/emailnotification.js'),
      "exports.emailnotification={settings:{serverOptions:{host:'old.example.org',port:465,auth:{user:'xxxxxxx',pass:'xxxxxxx'}}}};");
    fs.appendFileSync(file('old/Dockerfile'), 'ENV sails_static_assets__logoName=campus.png\n' +
      'ENV sails_emailnotification__settings__serverOptions__host=smtp.campus.example\n');
    const result = plan();
    for (const key of ['static_assets', 'emailnotification'])
      assert(result.operations.some(op => op.file === 'src/config/' + key + '.ts'));
    await apply(planFile(), false, false);
    const { review } = reviewed(planFile());
    const { config } = await convert(review);
    assert.deepEqual(Object.assign({}, config.static_assets), { imageType: 'image/png' });
    assert.deepEqual(JSON.parse(JSON.stringify(config.emailnotification)), {
      settings: { serverOptions: { port: 465, secure: true, tls: { rejectUnauthorized: true } } },
    });
    const image = fs.readFileSync(file('new/Dockerfile'), 'utf8');
    assert(image.includes('ENV sails_static_assets__logoName=campus.png'));
    assert(image.includes('ENV sails_emailnotification__settings__serverOptions__host=smtp.campus.example'));
    assert.deepEqual(await apply(planFile(), false, false), []);
  });

  it('preserves mapped and unchanged image settings in the final Dockerfile stage', async () => {
    const source = file('old/Dockerfile');
    const starter = fs.readFileSync(file('new/Dockerfile'), 'utf8');
    const base = fs.readFileSync(source, 'utf8');
    fs.appendFileSync(source, 'ENV sails_record__baseUrl__redbox=https://example.org\nENV sails_views__engine=ejs\n');
    const result = plan();
    assert.equal(result.imageSettings.length, 2);
    assert(!JSON.stringify(result).includes('https://example.org'));
    await apply(planFile(), false, false);
    const image = fs.readFileSync(file('new/Dockerfile'), 'utf8');
    assert(image.startsWith(starter.trimEnd()));
    assert(image.includes('ENV sails_record__baseUrl__redbox=https://example.org'));
    assert(image.includes('ENV sails_views__extension=ejs'));
    assert.deepEqual(await apply(planFile(), false, false), []);
    fs.writeFileSync(source, base);
    plan();
    await apply(planFile(), false, false);
    assert.equal(fs.readFileSync(file('new/Dockerfile'), 'utf8'), starter);
  });

  it('rejects indirect Compose settings even alongside literal environment entries', async () => {
    for (const source of [
      'x-env: &defaults\n  sails_appUrl: https://old.example\nservices:\n  portal:\n    environment:\n      <<: *defaults\n      sails_port: 8080',
      'services:\n  portal:\n    build:\n      args:\n        sails_port: 8080\n    environment:\n      sails_appUrl: https://example.org',
      'services:\n  portal:\n    environment:\n      - sails_appUrl=${URL}',
      'services:\n  portal:\n    environment:\n      sails_port: ${PORT}',
    ]) {
      fs.writeFileSync(file('old/compose.yml'), source);
      assert(plan().findings.some(f => f.code === 'ENV_REVIEW' && f.subject));
      await assert.rejects(apply(planFile(), false, false), /ENV_REVIEW/);
    }
    fs.writeFileSync(file('old/compose.yml'), 'services:\n  portal:\n    environment: [sails_port=8080]');
    fs.writeFileSync(file('old/compose.override.yml'), 'services:\n  portal:\n    environment: [sails_port=9000]');
    plan();
    await assert.rejects(apply(planFile(), false, false), /Multiple Compose files/);
  });

  it('blocks ARG-backed Dockerfile settings and unreferenced env files', async () => {
    const source = file('old/Dockerfile');
    const base = fs.readFileSync(source, 'utf8');
    fs.appendFileSync(source, 'ARG sails_port=8080\nENV sails_port=$sails_port\n');
    plan();
    await assert.rejects(apply(planFile(), false, false), /ENV_REVIEW/);
    fs.writeFileSync(source, base);
    fs.writeFileSync(file('old/production.env'), 'sails_port=8080\n');
    plan();
    await assert.rejects(apply(planFile(), false, false), /must be referenced/);
  });

  it('classifies Compose env files and skips deployment-only vocab modules', async () => {
    fs.writeFileSync(file('old/compose.yml'),
      'services:\n  portal:\n    env_file: [production.env, runtime.vars]\n    environment:\n      - sails_port=8080\n');
    fs.writeFileSync(file('old/production.env'), 'sails_vocab__clientUri=lookup\n');
    fs.writeFileSync(file('old/runtime.vars'), 'sails_vocab__userRootUri=campus/find\n');
    const result = plan();
    assert(!result.findings.some(f => f.code === 'UNCLASSIFIED_FILE'));
    assert(!result.operations.some(op => op.file === 'src/config/vocab.ts'));
    await apply(planFile(), false, false);
    const image = fs.readFileSync(file('new/Dockerfile'), 'utf8');
    for (const setting of ['sails_vocab__clientUri=lookup', 'sails_vocab__userRootUri=campus/find', 'sails_port=8080'])
      assert(image.includes('ENV ' + setting));
    assert(!fs.existsSync(file('new/src/config/vocab.ts')));
  });

  it('inventories Compose and private env image settings and rejects drift', async () => {
    fs.writeFileSync(file('old/docker-compose.yml'), 'services:\n  portal:\n    env_file: .env\n    environment:\n      sails_record__baseUrl__redbox: https://example.org\n');
    fs.writeFileSync(file('old/.env'), 'sails_record__attachments__path=/uploads/3456789\n');
    plan();
    fs.writeFileSync(file('old/.env'), 'sails_record__attachments__path=/uploads/3456790\n');
    await assert.rejects(apply(planFile(), false, false), /Stale/);
    const result = plan();
    assert(!JSON.stringify(result).includes('3456790'));
    await apply(planFile(), false, false);
    const image = fs.readFileSync(file('new/Dockerfile'), 'utf8');
    assert(image.includes('ENV sails_record__attachments__path=/uploads/3456790'));
    assert(image.includes('ENV sails_record__baseUrl__redbox=https://example.org'));
  });

  it('validates deployment strings with TUS and provider checks', async () => {
    const source = file('old/Dockerfile');
    const base = fs.readFileSync(source, 'utf8');
    for (const [setting, reason] of [
      ['maxUploadSize=2097152', /TUS_LIMIT_REVIEW/],
      ['attachments__maxChunkSize=4096', /TUS_LIMIT_REVIEW/],
      ['datastreamService=datastreamservice', /MISSING_SERVICE record.datastreamService/],
      ['diskSpaceThreshold=123', /ENV_REVIEW/],
    ] as const) {
      fs.writeFileSync(source, base + 'ENV sails_record__' + setting + '\n');
      plan();
      await assert.rejects(apply(planFile(), false, false), reason);
    }
  });

  it('runs Sails HTTP middleware validation on deployment overrides', async () => {
    fs.appendFileSync(file('old/Dockerfile'), 'ENV sails_http__middleware__order__1=unknownMiddleware\n');
    plan();
    await assert.rejects(apply(planFile(), false, false), /HTTP_CONFIG_REVIEW/);
  });

  it('flags deployment overrides that change precedence after hook migration', async () => {
    fs.writeFileSync(file('old/config/record.js'), 'exports.record={maxUploadSize:10485760};');
    fs.appendFileSync(file('old/Dockerfile'), 'ENV sails_record__maxUploadSize=2097152\n');
    assert(plan().findings.some(f => f.code === 'OVERRIDE_FLIPPED' && f.file === 'Dockerfile'));
    await assert.rejects(apply(planFile(), false, false), /OVERRIDE_FLIPPED/);
  });

  it('covers development deployment files with or without Sails comments in config-only scope', async () => {
    const dir = 'support/development/';
    fs.mkdirSync(file('old/' + dir), { recursive: true });
    for (const comment of ['', '# sails_port\n']) {
      const files = {
        [dir + 'docker-compose.yml']: 'services:\n  portal:\n    env_file: [dev.env, ../../local.vars]\n    environment:\n      NODE_ENV: development\n',
        [dir + 'dev.env']: 'NODE_ENV=development\n',
        [dir + 'Dockerfile']: 'FROM node:24\n',
        'local.vars': 'NODE_ENV=development\n',
        'compose.test.yml': 'services:\n  portal:\n    environment:\n      NODE_ENV: test\n',
      };
      for (const [name, content] of Object.entries(files)) fs.writeFileSync(file('old/' + name), content + comment);
      const result = plan();
      const reported = result.findings.filter(f => f.code === 'NON_PRODUCTION_ENV' && f.informational);
      assert.deepEqual(reported.map(f => f.file).sort(), Object.keys(files).sort());
      assert.deepEqual(result.imageSettings, []);
      assert((await apply(planFile(), true, true)).length > 0);
    }
    await apply(planFile(), true, false);
    assert(!fs.readFileSync(file('new/Dockerfile'), 'utf8').includes('sails_port'));
  });

  it('covers production deployment files without any Sails assignments', async () => {
    fs.writeFileSync(file('old/compose.yml'), 'services:\n  portal:\n    environment:\n      NODE_ENV: production\n');
    fs.writeFileSync(file('old/production.env'), 'NODE_ENV=production\n');
    fs.writeFileSync(file('old/Dockerfile.worker'), 'FROM node:24\n');
    assert.deepEqual(plan().imageSettings, []);
    await apply(planFile(), true, false);
  });

  it('keeps stock v4.6.1 development and integration deployment diagnostics informational and redacted', async () => {
    const sources = ['development', 'integration-testing'].map(scope => {
      const dir = 'support/' + scope;
      fs.mkdirSync(file('old/' + dir), { recursive: true });
      const name = dir + '/docker-compose.yml';
      fs.copyFileSync(path.join(__dirname, '../resources/hook-migration/v4.6.1-' + scope + '-compose.yml'), file('old/' + name));
      return name;
    });
    const docker = 'support/development/Dockerfile';
    fs.writeFileSync(file('old/' + docker), 'FROM node:24\nRUN npm install sails-hook-redbox-pdfgen\n');
    const result = plan();
    assert.deepEqual(result.imageSettings, []);
    const markdown = fs.readFileSync(file('review/plan.md'), 'utf8');
    for (const source of [...sources, docker]) {
      const code = source === docker ? 'COMPANION_REVIEW' : 'SECRET_REVIEW';
      const diagnostics = result.findings.filter(f => f.file === source);
      assert(diagnostics.some(f => f.code === code));
      assert(diagnostics.every(f => f.informational));
      assert(markdown.includes('[development] ' + code + ' ' + source));
      const contents = fs.readFileSync(file('old/' + source), 'utf8');
      for (const [, secret] of contents.matchAll(/__(?:apiKey|token)=([^\s]+)/g))
        assert(!(markdown + JSON.stringify(result)).includes(secret));
    }
    await apply(planFile(), true, false);
  });

  it('keeps production deployment secrets and companion installs blocking in config-only scope', async () => {
    fs.writeFileSync(file('old/compose.yml'), 'services:\n  portal:\n    environment:\n      SMTP_PASSWORD: privateValue\n');
    fs.appendFileSync(file('old/Dockerfile'), 'RUN npm install sails-hook-redbox-pdfgen\n');
    const result = plan();
    for (const code of ['SECRET_REVIEW', 'COMPANION_REVIEW'])
      assert(result.findings.some(f => f.code === code && !f.informational));
    assert(!JSON.stringify(result).includes('privateValue'));
    await assert.rejects(apply(planFile(), true, false), /SECRET_REVIEW|COMPANION_REVIEW/);
  });

  it('reports development and test deployment inputs without baking them into the image', async () => {
    fs.mkdirSync(file('old/support/development'), { recursive: true });
    fs.writeFileSync(file('old/support/development/docker-compose.yml'),
      'services:\n  portal:\n    environment:\n      sails_record__maxUploadSize: 2097152\n');
    fs.writeFileSync(file('old/.env.test'), 'sails_record__datastreamService=datastreamservice\n');
    const result = plan();
    assert.equal(result.findings.filter(f => f.code === 'NON_PRODUCTION_ENV' && f.informational).length, 2);
    assert.deepEqual(result.imageSettings, []);
    await apply(planFile(), false, false);
    assert(!fs.readFileSync(file('new/Dockerfile'), 'utf8').includes('sails_record__'));
  });

  it('blocks unknown, removed, unresolved and secret image settings', async () => {
    const source = file('old/Dockerfile');
    const base = fs.readFileSync(source, 'utf8');
    for (const [line, issue] of [
      ['ENV sails_unknown=123', /ENV_REVIEW/],
      ['ENV sails_port=65536', /ENV_REVIEW/],
      ['ENV sails_record__unknown=123', /ENV_REVIEW/],
      ['ENV sails_record__helpEmail=abc', /NO_V5_READER/],
      ['ARG sails_record__maxUploadSize', /ENV_REVIEW/],
      ['ENV sails_record__maxUploadSize=$LIMIT', /ENV_REVIEW/],
      ['ENV sails_redboxSession__secret=privateValue', /SECRET_REVIEW/],
    ] as const) {
      fs.writeFileSync(source, base + line + '\n');
      assert(!JSON.stringify(plan()).includes('privateValue'));
      await assert.rejects(apply(planFile(), true, false), issue);
    }
  });

  it('blocks legacy brand filters that the v5 collection scope replaces', async () => {
    const source = file('old/config/query.js');
    for (const [collectionName, brandIdFieldPath] of [
      ['record', 'metadata.institutionId'], ['record', ''], ['record', undefined],
      ['role', 'metaMetadata.brandId'], ['users', ''],
    ]) {
      const query = { collectionName, brandIdFieldPath, mongoQuery: {}, queryParams: {}, resultObjectMapping: {} };
      fs.writeFileSync(source, 'exports.namedQuery=' + JSON.stringify({ scoped: query }) + ';');
      plan();
      await assert.rejects(apply(planFile(), false, false), /NAMED_QUERY_PARAMETER_REVIEW Legacy brand filter/);
      assert(!fs.existsSync(file('review/manifest.json')));
    }
  });

  it('checks literal and resolved record operands against v4 Waterline attribute types', async () => {
    const write = (mongoQuery: object, queryParams = {}) => {
      const query = { collectionName: 'record', brandIdFieldPath: 'metaMetadata.brandId', mongoQuery, queryParams, resultObjectMapping: {} };
      fs.writeFileSync(file('old/config/query.js'), 'exports.namedQuery=' + JSON.stringify({ harvested: query }) + ';');
      plan();
    };
    for (const [filter, params] of [
      [{ harvestId: 12345 }, {}],
      [{}, { harvest: { path: 'harvestId', required: true, type: 'number' } }],
      [{ $or: [{ redboxOid: { $in: ['a', 42] } }] }, {}],
      [{ lastSaveDate: { $gte: 12345 } }, {}],
      [{ 'harvestId.part': 'a' }, {}],
      [{ revision: '2' }, {}],
    ]) {
      write(filter, params);
      await assert.rejects(apply(planFile(), false, false), /NAMED_QUERY_PARAMETER_REVIEW .*Waterline|NAMED_QUERY_PARAMETER_REVIEW Unknown v4/);
    }
    write({ harvestId: '12345', 'metadata.institutionId': 12345, 'metadata.year': null },
      { year: { path: 'metadata.year', type: 'number', required: true } });
    await apply(planFile(), false, false);
  });

  it('restricts the named query subset to explicit omissions and native result fields', async () => {
    const source = file('old/config/query.js');
    for (const patch of [
      { queryParams: { oid: { type: 'string', path: 'redboxOid' } } },
      { queryParams: { oid: { type: 'string', path: 'id', required: true } } },
      { resultObjectMapping: { oid: '<%= record.id %>' } },
      { resultObjectMapping: { oid: 'record.id' } },
      { resultObjectMapping: { oid: 'record[id]' } },
      { resultObjectMapping: { oid: 'record.unknown' } },
      { mongoQuery: { $or: [{ id: 'legacy' }] } },
      { sort: ['id DESC'] },
      { sort: ['lastSaveDate sideways'] },
      { mongoQuery: { title: { unsupported: 'value' } } },
    ]) {
      const query = { collectionName: 'record', brandIdFieldPath: 'metaMetadata.brandId', mongoQuery: {}, queryParams: {}, resultObjectMapping: {}, ...patch };
      fs.writeFileSync(source, 'exports.namedQuery=' + JSON.stringify({ client: query }) + ';');
      plan();
      await assert.rejects(apply(planFile(), false, false), /NAMED_QUERY_PARAMETER_REVIEW .+/);
      assert(!fs.existsSync(file('review/manifest.json')));
    }
  });

  it('blocks non-array sorts ignored by v4.6.1 and preserves an empty sort array', async () => {
    const query = { collectionName: 'record', brandIdFieldPath: 'metaMetadata.brandId',
      mongoQuery: {}, queryParams: {}, resultObjectMapping: {} };
    function writeSort(sort: unknown) {
      fs.writeFileSync(file('old/config/query.js'), 'exports.namedQuery=' + JSON.stringify({ client: { ...query, sort } }) + ';');
      plan();
    }
    for (const sort of ['lastSaveDate DESC', { lastSaveDate: 'DESC' }, null, false]) {
      writeSort(sort);
      await assert.rejects(apply(planFile(), false, false), /NAMED_QUERY_PARAMETER_REVIEW v4\.6\.1 ignored non-array sorts/);
      assert(!fs.existsSync(file('review/manifest.json')));
    }
    writeSort([]);
    const { config } = await convert(reviewed(planFile()).review);
    assert.deepEqual((config.namedQuery as any).queries.client.sort, []);
    await apply(planFile(), false, false);
  });

  it('normalizes Waterline sort strings and verifies the native Mongo sort', async () => {
    fs.writeFileSync(file('old/config/query.js'), `exports.namedQuery={client:{collectionName:'record',brandIdFieldPath:'metaMetadata.brandId',
      mongoQuery:{},queryParams:{oid:{type:'string',path:'redboxOid',whenUndefined:'ignore'}},
      resultObjectMapping:{oid:'<%= record.redboxOid %>'},sort:['lastSaveDate DESC',{redboxOid:1}]}};`);
    plan();
    const { review } = reviewed(planFile());
    const { config } = await convert(review);
    const sort = (config.namedQuery as any).queries.client.sort;
    assert.deepEqual(sort, [{ lastSaveDate: 'DESC' }, { redboxOid: 'ASC' }]);
    const service = new (require('@researchdatabox/redbox-core').NamedQueryService.Services.NamedQueryService)();
    assert.deepEqual(service.toNativeMongoSort(sort), { lastSaveDate: -1, redboxOid: 1 });
    await apply(planFile(), false, false);
  });

  it('leaves untouched stock v4.6.1 named queries outside the query subset checks', function () {
    const stock = spawnSync('git', ['show', 'v4.6.1:config/namedQuery.js'], { encoding: 'utf8' });
    if (stock.status !== 0) return this.skip();
    fs.writeFileSync(file('base/config/namedQuery.js'), stock.stdout);
    plan();
    return apply(planFile(), false, false).then(() => assert(!fs.existsSync(file('new/src/config/namedQuery.ts'))));
  });

  for (const [name, mongoQuery, queryParams] of [
    ['startsWith', {}, { title: { path: 'title', type: 'string', required: true, queryType: 'startsWith' } }],
    ['or', { or: [{ status: 'draft' }, { status: 'review' }] }, {}],
    ['array shorthand', { status: ['draft', 'review'] }, {}],
  ] as const) {
    it('blocks Waterline ' + name + ' when the v5 native record filter differs', async () => {
      inheritWorkflow();
      const queries = { byStatus: { collectionName: 'record', brandIdFieldPath: 'metaMetadata.brandId', mongoQuery, queryParams, resultObjectMapping: {} } };
      fs.writeFileSync(file('old/config/query.js'), 'exports.namedQuery=' + JSON.stringify(queries) + ';');
      plan();
      const { review } = reviewed(planFile());
      const core = require('@researchdatabox/redbox-core');

      assert.throws(() => verifyConfig(core, review, { namedQuery: { queries: structuredClone(queries) } } as any),
        /NAMED_QUERY_PARAMETER_REVIEW/);

      await assert.rejects(apply(planFile(), false, false), /NAMED_QUERY_PARAMETER_REVIEW/);
      assert(!fs.existsSync(file('review/manifest.json')));
    });
  }

  it('accepts explicit native Mongo membership, logical and comparison operators', async () => {
    fs.writeFileSync(file('old/config/query.js'), `exports.namedQuery={byStatus:{collectionName:'record',brandIdFieldPath:'metaMetadata.brandId',
      mongoQuery:{$and:[{$or:[{'workflow.stage':{$in:['draft','review']}},{'metadata.year':{$gte:2025}}]},{'metadata.title':{$regex:'^Plan'}}]},queryParams:{},resultObjectMapping:{}}};`);
    plan();
    await apply(planFile(), false, false);
  });

  it('blocks an untemplated operator that changes v4 numeric equality', async () => {
    const source = file('old/config/query.js');
    const write = (options: object) => fs.writeFileSync(source, 'exports.namedQuery=' + JSON.stringify({
      byYear: { collectionName: 'record', brandIdFieldPath: 'metaMetadata.brandId', mongoQuery: { 'metadata.year': null }, resultObjectMapping: {},
        queryParams: { year: { path: 'metadata.year', type: 'number', required: true, ...options } } },
    }) + ';');
    write({ queryType: '>=' });
    plan();
    await assert.rejects(apply(planFile(), false, false), /NAMED_QUERY_PARAMETER_REVIEW/);
    assert(!fs.existsSync(file('review/manifest.json')));
    write({});
    plan();
    await apply(planFile(), false, false);
    const { review } = reviewed(planFile());
    const { config } = await convert(review);
    const registered = (config.namedQuery as any).queries.byYear;
    registered.queryParams.year.queryType = '>=';
    assert.throws(() => verifyConfig(require('@researchdatabox/redbox-core'), review, config), /NAMED_QUERY_PARAMETER_REVIEW/);
  });

  it('resolves required relative dates and templated parameters against one fixed clock', async () => {
    const core = require('@researchdatabox/redbox-core');
    const { Settings } = require(require.resolve('luxon', { paths: [path.dirname(require.resolve('@researchdatabox/redbox-core'))] }));
    const { now, defaultZone } = Settings;
    const resolve = sinon.spy(core.NamedQueryService.Services.NamedQueryService.prototype, 'setParamsInQuery');
    fs.writeFileSync(file('old/config/query.js'), `exports.namedQuery={inactive:{
      collectionName:'record',brandIdFieldPath:'metaMetadata.brandId',resultObjectMapping:{},
      mongoQuery:{'metaMetadata.type':'rdmp','workflow.stage':'draft'},
      queryParams:{
        lastSaveDateToCheck:{type:'date',path:'lastSaveDate',queryType:'$lte',format:'days',required:true},
        title:{type:'string',path:'redboxOid',required:true,template:'<%= value %>'}
      }
    }};`);
    plan();
    const { review } = reviewed(planFile());
    const { config } = await convert(review);
    verifyConfig(core, review, config);
    await apply(planFile(), false, false);
    const samples = resolve.getCalls().filter(c => c.args[2].lastSaveDateToCheck === '2025');
    assert(samples.length >= 3);
    for (const call of samples) assert.equal(call.returnValue.lastSaveDate.$lte, new Date(Date.UTC(2025, 0, 15 + 2025, 12)).toISOString());
    assert.equal(Settings.now, now);
    assert.equal(Settings.defaultZone, defaultZone);
  });

  it('checks named query parameter rendering before missing-value handling', async () => {
    const source = file('old/config/query.js');
    const write = (end: object) => fs.writeFileSync(source, 'exports.namedQuery=' + JSON.stringify({
      yearRange: { collectionName: 'record', brandIdFieldPath: 'metaMetadata.brandId', mongoQuery: { dateCreated: null }, resultObjectMapping: {},
        queryParams: {
          year: { type: 'string', path: 'dateCreated', queryType: '$gte', required: true },
          yearEnd: { type: 'string', path: 'dateCreated', queryType: '$lte', template: '<%= paramMap.year %>', ...end },
        } },
    }) + ';');
    write({ whenUndefined: 'ignore' });
    plan();
    await assert.rejects(apply(planFile(), false, false), /NAMED_QUERY_PARAMETER_REVIEW/);
    assert(!fs.existsSync(file('review/manifest.json')));
    write({ whenUndefined: 'defaultValue', defaultValue: '2020', template: '<%= value %>' });
    plan();
    await assert.rejects(apply(planFile(), false, false), /NAMED_QUERY_PARAMETER_REVIEW/);
    write({ required: true });
    plan();
    const service = require('@researchdatabox/redbox-core').NamedQueryService.Services.NamedQueryService;
    const resolve = sinon.spy(service.prototype, 'setParamsInQuery');
    await convert(reviewed(planFile()).review);
    const call = resolve.getCalls().find(c => c.args[2].year === '2025' && c.args[2].yearEnd === '2025');
    assert.deepEqual(call?.returnValue, { dateCreated: { $gte: '2025', $lte: '2025' } });
    await apply(planFile(), false, false);
  });

  it('preserves the record type search core and form attachment fields', async () => {
    fs.appendFileSync(file('old/config/rdmp-recordtype.js'), "exports.recordtype.rdmp.searchCore='default';");
    fs.appendFileSync(file('old/config/form.js'), "exports.form.forms.draft.attachmentFields=['title'];");
    plan();
    await apply(planFile(), false, false);
    assert.match(fs.readFileSync(file('new/src/config/recordtype.ts'), 'utf8'), /"searchCore": "default"/);
    assert.match(fs.readFileSync(file('new/src/form-config/draft.ts'), 'utf8'), /attachmentFields/);
  });

  it('blocks unsupported legacy form presentation properties', async () => {
    const source = file('old/config/form.js');
    const original = fs.readFileSync(source, 'utf8');
    for (const key of ['customAngularApp', 'requiredFieldIndicator', 'messages']) {
      fs.writeFileSync(source, original.replace('draft: {', 'draft: {' + key + ":'site',"));
      plan();
      await assert.rejects(apply(planFile(), false, false), /NO_V5_READER form.draft/);
    }
  });

  it('checks the persisted file-first query and protects the destination seed', async () => {
    const query = (type: string) => ({
      collectionName: 'record', brandIdFieldPath: 'metaMetadata.brandId',
      mongoQuery: { 'metaMetadata.type': type },
      queryParams: {},
      resultObjectMapping: { title: 'record.metadata.title' },
    });
    fs.writeFileSync(
      file('old/config/query.js'),
      'exports.namedQuery=' + JSON.stringify({ campusRecords: query('rdmp') }) + ';'
    );
    plan();
    const { review } = reviewed(planFile());
    const { config, emitted } = await convert(review);
    const core = require('@researchdatabox/redbox-core');
    const merged = verifyConfig(core, review, config);
    const seed = 'bootstrap-data/namedqueries/campusRecords.json';
    const target = file('new/' + seed);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    const human = JSON.stringify(query('dataRecord'));
    fs.writeFileSync(target, human);
    const result = plan();
    assert(result.findings.some(f => f.code === 'BOOTSTRAP_SEED_COLLISION' && f.subject === seed));
    assert.equal(result.operations.find(op => op.file === seed)?.action, 'conflict');
    await assert.rejects(apply(planFile(), true, false), /BOOTSTRAP_SEED_COLLISION/);
    assert.equal(fs.readFileSync(target, 'utf8'), human);
    const conflict = planMigration(options());
    await assert.rejects(
      verifyBootstrap(core, conflict, config, merged, emitted),
      /BOOTSTRAP_REVIEW namedQuery.campusRecords/
    );
    conflict.bootstrapSeeds.namedQueries['campusRecords.json'] = query('rdmp');
    await verifyBootstrap(core, conflict, config, merged, emitted);
  });

  it('flags destination report names, vocabulary slugs and manifests that collide with portal seeds', async () => {
    const files = [
      'reports/rdmpRecords.json',
      'vocabularies/client.json',
      'vocabularies/rva-imports.json',
      'vocabularies/figshare-imports.json',
    ];
    for (const name of files) {
      const dest = file('new/bootstrap-data/' + name);
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.writeFileSync(dest, JSON.stringify({ name: 'Client', slug: 'anzsrc-toa' }));
    }
    const result = plan();
    for (const name of files)
      assert.equal(result.operations.find(op => op.file === 'bootstrap-data/' + name)?.action, 'conflict');
    await assert.rejects(apply(planFile(), false, false), /BOOTSTRAP_SEED_COLLISION/);
  });

  it('blocks deletion of the v4 worker registry when the v5 loader restores core jobs', async () => {
    fs.copyFileSync(path.join(__dirname, '../resources/hook-migration/v4.6.1-jobs.js'), file('base/config/jobs.js'));
    fs.writeFileSync(file('old/config/jobs.js'), "exports.agendaQueue={_delete:['jobs']};");
    plan();
    const { review } = reviewed(planFile());
    assert(!Object.hasOwn(review.effective.agendaQueue as object, 'jobs'));
    const core = require('@researchdatabox/redbox-core');
    assert(Object.keys(core.Config.agendaQueue.jobs).length);
    assert.throws(() => verifyConfig(core, review, { agendaQueue: {} }), /CORE_DEFAULT_REVIEW agendaQueue.jobs/);
    await assert.rejects(apply(planFile(), true, false), /CORE_DEFAULT_REVIEW agendaQueue.jobs/);
    assert(!fs.existsSync(file('review/manifest.json')));
  });

  it('blocks deleted defaults even when the hook omits the entire namespace', async () => {
    fs.writeFileSync(file('base/config/storage.js'), "exports.storage={disks:{primary:{driver:'fs'}}};");
    fs.writeFileSync(file('old/config/storage.js'), "exports.storage={_delete:['disks.primary']};");
    plan();
    const { review } = reviewed(planFile());
    assert.throws(
      () => verifyConfig(require('@researchdatabox/redbox-core'), review, {}),
      /CORE_DEFAULT_REVIEW storage.disks.primary/
    );
    fs.unlinkSync(file('old/config/storage.js'));
    fs.writeFileSync(file('base/config/core.js'), "exports.form={forms:{'generated-view-only':{fields:[]}}};");
    fs.writeFileSync(file('old/config/core.js'), "exports.form={_delete:['forms.generated-view-only']};");
    assert(plan().findings.some(f => f.code === 'CORE_DEFAULT_REVIEW' && f.subject === 'generated-view-only'));
    await assert.rejects(apply(planFile(), false, false), /CORE_DEFAULT_REVIEW/);
  });

  it('keeps empty markers in the inventory without classifying them as contributions', async () => {
    const markers = ['api/controllers/.gitkeep', 'bootstrap-data/.gitkeep', 'legacy-form-config/.gitkeep',
      'data/.keep', 'bootstrap-data/namedqueries/empty.json', 'api/services/empty.js'];
    for (const name of markers) {
      const marker = file('old/' + name);
      fs.mkdirSync(path.dirname(marker), { recursive: true });
      fs.writeFileSync(marker, name === 'data/.keep' ? '\n' : '');
    }
    const result = plan();
    for (const name of markers) {
      assert(result.inputs.some(input => input.file === name && input.hash));
      assert(!result.contributions.some(item => item.file === name));
    }
    await apply(planFile(), false, false);
    fs.writeFileSync(file('old/api/controllers/.gitkeep'), 'runSideEffect();');
    assert.notEqual(plan().fingerprint, result.fingerprint);
    await assert.rejects(apply(planFile(), false, false), /UNSUPPORTED_CODE/);
  });

  it('expands the stock v4.6.1 policy lists for inherited controller rules', async () => {
    fs.copyFileSync(path.join(__dirname, '../resources/hook-migration/v4.6.1-policies.js'), file('base/config/policies.js'));
    fs.writeFileSync(file('old/config/policies.js'), `exports.policies={
      UserController:{'*':false}, RenderViewController:{render:false}, DynamicAssetController:{'*':false}
    };`);
    const result = plan();
    assert(!result.findings.some(f => f.file === 'base/config/policies.js' && f.code.startsWith('DYNAMIC_')));
    const { review } = reviewed(planFile());
    assert.deepEqual((review.effective.policies as any)['webservice/RecordController']['*'],
      ['noCache', 'brandingAndPortal', 'checkBrandingValid', 'setLang', 'prepWs', 'isWebServiceAuthenticated', 'checkAuth']);
    await apply(planFile(), false, false);
  });

  it('tracks destructured CommonJS policies and nested JSON upload limits through publication', async () => {
    inheritWorkflow();
    fs.unlinkSync(file('old/config/settings.js'));
    fs.mkdirSync(file('old/data'));
    fs.writeFileSync(file('old/data/policies.js'), "exports.defaultPolicies=['noCache','checkAuth'];");
    fs.writeFileSync(file('old/data/limits.json'), '{"uploads":{"sizes":[1,209715200],"enabled":false}}');
    fs.writeFileSync(file('old/config/site.js'), `
      const { defaultPolicies } = require('../data/policies');
      const { uploads: { sizes: [, limit, fallback = 60], enabled: active = true },
        session: { age = 7200 } = {} } = require('../data/limits.json');
      exports.policies={RecordController:{delete:[...defaultPolicies,'isAuthenticated']}};
      exports.record={maxUploadSize:limit};
      exports.redboxSession={cookie:{maxAge:age}};
      exports.appmode={active,fallback};
    `);
    const result = plan();
    assert.deepEqual(result.configDependencies.sort(), ['data/limits.json', 'data/policies.js']);
    assert(!result.findings.some(f => ['DYNAMIC_VALUE', 'UNCLASSIFIED_FILE'].includes(f.code)));
    await apply(planFile(), false, false);
    const { config } = await convert(reviewed(planFile()).review);
    assert.deepEqual(config.record, { maxUploadSize: 209715200 });
    assert.deepEqual(config.redboxSession, { cookie: { maxAge: 7200 } });
    assert.deepEqual(config.appmode, { active: false, fallback: 60 });
    assert.deepEqual(config.policies, { RecordController: { delete: ['noCache', 'checkAuth', 'isAuthenticated'] } });
  });

  it('tracks only the written path in local containers with imported children', async () => {
    inheritWorkflow();
    fs.writeFileSync(file('old/mail.json'), '{"host":"smtp.example.org","port":25}');
    fs.writeFileSync(file('old/list.json'), '[{"size":20},30]');
    const source = file('old/config/site.js');
    const setup = `
      const settings={serverOptions:require('../mail.json'),local:{size:1}};
      const chain=[...require('../list.json')];
      settings.from='info@example.edu';
      settings.local.size=42;
      chain[2]='isAuthenticated';
    `;
    fs.writeFileSync(source, setup + `
      exports.emailnotification={settings:{serverOptions:settings.serverOptions,from:settings.from}};
      exports.record={maxUploadSize:settings.local.size};
    `);
    assert(!plan().findings.some(f => f.code === 'DYNAMIC_WRITE'));
    await apply(planFile(), false, false);
    for (const edit of ['settings.serverOptions.port=587;', 'chain[0].size=42;',
      'settings.local.mail=settings.serverOptions;settings.local.mail.port=587;']) {
      fs.writeFileSync(source, setup + edit + 'exports.record={maxUploadSize:42};');
      assert(plan().findings.some(f => f.code === 'DYNAMIC_WRITE'), edit);
    }
  });

  it('publishes decoded local form assignments and rejects shared or dynamic targets', async () => {
    const source = file('old/config/form.js');
    const original = fs.readFileSync(source, 'utf8');
    const local = original.replace(/draft: (.*),/, 'draft,').replace('exports.form', `
      const draft={};
      draft.fields=[title,{class:'SaveButton',definition:{name:'submit',targetStep:'review'}}];
      exports.form`);
    fs.writeFileSync(source, local);
    assert(!plan().findings.some(f => ['FORM_TARGET_UNKNOWN', 'FORM_REGISTRY_CONFLICT'].includes(f.code)));
    await apply(planFile(), false, false);
    for (const target of ['title', 'getDraft()']) {
      fs.writeFileSync(source, local.replace('draft={}', 'draft=' + target));
      assert(plan().findings.some(f => f.code === 'FORM_TARGET_UNKNOWN'), target);
    }
  });

  it('keeps writes to rest bindings local while tracking shared nested objects', async () => {
    inheritWorkflow();
    fs.writeFileSync(file('old/mail.json'), JSON.stringify({
      from: 'info@example.edu', host: 'smtp.example.org', port: 25, tls: { rejectUnauthorized: true },
    }));
    fs.writeFileSync(file('old/list.json'), '[0,{"size":20},30]');
    const source = file('old/config/site.js');
    const imports = "const {from,...serverOptions}=require('../mail.json');const [, ...tail]=require('../list.json');";
    fs.writeFileSync(source, imports + `
      serverOptions.port=587;
      const copy=tail;
      copy[0]={size:42};
      exports.emailnotification={settings:{serverOptions,from}};
      exports.record={maxUploadSize:tail[0].size};
    `);
    assert(!plan().findings.some(f => f.code === 'DYNAMIC_WRITE'));
    await apply(planFile(), false, false);
    const { config } = await convert(reviewed(planFile()).review);
    assert.deepEqual(config.record, { maxUploadSize: 42 });
    assert.match(fs.readFileSync(file('new/src/config/emailnotification.ts'), 'utf8'), /587/);
    for (const edit of ['serverOptions.tls.rejectUnauthorized=false;', 'tail[0].size=42;', 'const nested=tail[0];nested.size=42;']) {
      fs.writeFileSync(source, imports + edit + 'exports.record={maxUploadSize:42};');
      assert(plan().findings.some(f => f.code === 'DYNAMIC_WRITE'), edit);
      await assert.rejects(apply(planFile(), true, false), /DYNAMIC_WRITE/);
    }
  });

  it('checks Node requirements against both the scaffold and portal and keeps the target metadata', async () => {
    const pkg = readJson(file('old/package.json'));
    const target = readJson(file('new/package.json'));
    const pin = fs.readFileSync(file('new/.nvmrc'), 'utf8');
    const write = (node: unknown, nvmrc = pin) => {
      fs.writeFileSync(file('old/package.json'), json({ ...pkg, engines: { node } }));
      fs.writeFileSync(file('old/.nvmrc'), nvmrc);
      return plan().findings.filter(f => f.code === 'NODE_VERSION_REVIEW');
    };
    assert.deepEqual(write('>=18.0.0'), []);
    await apply(planFile(), false, false);
    assert.equal(fs.readFileSync(file('new/.nvmrc'), 'utf8'), pin);
    assert.deepEqual(readJson(file('new/package.json')).engines, target.engines);
    assert.deepEqual(write('^24 || ^26', '>=18'), []);
    for (const requirement of ['<20', '>=26', '<26', 'invalid', '', null, 24]) {
      assert.deepEqual(write(requirement).map(f => f.file), ['package.json']);
      await assert.rejects(apply(planFile(), false, false), /NODE_VERSION_REVIEW/);
    }
    for (const requirement of ['<26', '>=26', 'not-a-version', ''])
      assert.deepEqual(write('>=18', requirement).map(f => f.file), ['.nvmrc']);
  });

  it('publishes object rest from a JSON mail dependency in full and scoped migrations', async () => {
    inheritWorkflow();
    fs.writeFileSync(file('old/mail.json'), JSON.stringify({
      from: 'info@example.edu', host: 'smtp.example.org', port: 25, secure: false,
    }));
    fs.writeFileSync(file('old/config/mail.js'), `
      const { from, ...serverOptions } = require('../mail.json');
      exports.emailnotification={settings:{serverOptions},defaults:{from}};
    `);
    for (const scoped of [false, true]) {
      assert.deepEqual(plan().configDependencies, ['mail.json']);
      await apply(planFile(), scoped, false);
      const { config } = await convert(reviewed(planFile()).review);
      assert.deepEqual(config.emailnotification, {
        settings: { serverOptions: { host: 'smtp.example.org', port: 25, secure: false, tls: { rejectUnauthorized: true } } },
        defaults: { from: 'info@example.edu' },
      });
    }
  });

  it('handles nested destructuring rest, computed renames, elisions and assignment defaults', async () => {
    fs.unlinkSync(file('old/config/settings.js'));
    fs.writeFileSync(file('old/config/site.js'), `
      const key='group';
      const { [key]: { name: title, missing: count = 3, ...details }, ...outer } =
        {group:{name:'test', missing:undefined, keep:false}, extra:42};
      const [, ...[first=2, ...tail]] = [1,undefined,3,4];
      const [letter,...letters] = 'abc';
      const {0: zero, length, ...indices} = [7,8];
      let id, remaining, value, more;
      ({id=42, ...remaining} = {active:true});
      [value, ...more] = [0,1,2];
      exports.appmode={title,count,details,outer,first,tail,letter,letters,zero,length,indices,id,remaining,value,more};
    `);
    plan();
    await apply(planFile(), false, false);
    const { config } = await convert(reviewed(planFile()).review);
    assert.deepEqual(config.appmode, {
      title: 'test', count: 3, details: { keep: false }, outer: { extra: 42 }, first: 2, tail: [3, 4],
      letter: 'a', letters: ['b', 'c'], zero: 7, length: 2, indices: { 1: 8 },
      id: 42, remaining: { active: true }, value: 0, more: [1, 2],
    });
  });

  it('blocks dynamic destructuring rest and unsafe exclusions', async () => {
    for (const decl of [
      '{[key]:removed,...rest}={keep:1}', '{constructor:removed,...rest}={keep:1}',
      '{...rest}={keep:process.env.VALUE}', '[,...rest]=[0,readValue()]', '[...rest]=unknown()',
    ]) {
      fs.writeFileSync(file('old/config/site.js'), 'const ' + decl + ';exports.appmode={rest};');
      assert(plan().findings.some(f => f.code === 'DYNAMIC_VALUE'), decl);
      await assert.rejects(apply(planFile(), true, false), /DYNAMIC_VALUE/);
    }
  });

  it('keeps destructuring defaults from masking unresolved inputs or unsafe keys', async () => {
    const source = file('old/config/site.js');
    for (const decl of [
      '{limit=42}={limit:process.env.LIMIT}', '{limit=42}=readLimits()', '[limit=42]=[readLimit()]',
      '{limit=readLimit()}={}', '{constructor:limit=42}={}', '{toString:limit=42}={}', '{[key]:limit=42}={}',
    ]) {
      fs.writeFileSync(source, 'const ' + decl + ';exports.record={maxUploadSize:limit};');
      assert(plan().findings.some(f => f.code === 'DYNAMIC_VALUE'), decl);
      await assert.rejects(apply(planFile(), true, false), /DYNAMIC_VALUE/);
    }
  });

  it('expands nested literal spreads in order and blocks dynamic spread operands', async () => {
    const source = file('old/config/site.js');
    fs.writeFileSync(source, `
      const checks=['checkAuth'];
      const chain=['noCache', ...checks];
      const defaults={delete:true,create:[...chain,'setLang']};
      const rules={...defaults, delete:false};
      exports.policies={RecordController:{...rules}};
    `);
    plan();
    const { review } = reviewed(planFile());
    assert.deepEqual(Object.entries((review.effective.policies as any).RecordController),
      [['delete', false], ['create', ['noCache', 'checkAuth', 'setLang']]]);
    await apply(planFile(), false, false);
    for (const expr of ["{...unknownRules(),delete:false}", "{delete:['noCache',...process.env.POLICIES]}"]) {
      fs.writeFileSync(source, 'exports.policies={RecordController:' + expr + '};');
      plan();
      await assert.rejects(apply(planFile(), false, false), /DYNAMIC_PROPERTY|DYNAMIC_VALUE/);
    }
  });

  it('moves the verified vocabulary policy target and checks both route and controller exports', async () => {
    const source = file('old/config/policies.js');
    fs.writeFileSync(source, "exports.policies={VocabController:{getRecords:'isAuthenticated'},DynamicAssetController:{get:'checkAuth'}};");
    plan();
    await apply(planFile(), false, false);
    const { review } = reviewed(planFile());
    const { config } = await convert(review);
    const core = require('@researchdatabox/redbox-core');
    const merged = verifyConfig(core, review, config);
    assert.equal(merged.policies.FormVocabularyController.getRecords, 'isAuthenticated');
    assert(!Object.hasOwn(merged.policies, 'VocabController'));
    assert.throws(() => verifyConfig({ ...core, Config: { ...core.Config, routes: {} } }, review, config),
      /UNRESOLVED_POLICY_TARGET/);
    assert.throws(() => verifyConfig({ ...core, ControllerExports: {} }, review, config), /UNRESOLVED_POLICY_TARGET/);
    assert.throws(() => verifyConfig(core, review, { ...config, policies: {} }), /CONFIG_PARITY/);
  });

  it('blocks wildcard policies weakened by more specific v5 routes, including new actions', async () => {
    const source = file('old/config/policies.js');
    for (const rule of [
      "RecordController:{'*':false}",
      "'record/*':'isAuthenticated'",
      "'webservice/RecordController':{'*':false}",
      "'*':false",
    ]) {
      fs.writeFileSync(source, 'exports.policies={' + rule + '};');
      plan();
      await assert.rejects(apply(planFile(), false, false), /POLICY_PARITY /, rule);
    }
    fs.writeFileSync(source, "exports.policies={RecordController:{'*':false}};");
    plan();
    const { review } = reviewed(planFile());
    const core = require('@researchdatabox/redbox-core');
    const policies = { RecordController: { '*': false } };
    assert.throws(() => verifyConfig(core, review, { policies }), /POLICY_PARITY record\//);
    const runtime = { ...core, Config: { ...core.Config, policies: {}, routes: { '/delete': 'RecordController.delete' } } };
    verifyConfig(runtime, review, { policies });
    // A v4 action-specific exception already excluded from the deny may stay.
    const exception = { RecordController: { delete: 'checkAuth' } };
    const withException = { ...runtime, Config: { ...runtime.Config, policies: exception } };
    assert.throws(() => verifyConfig(withException, review, { policies }), /POLICY_PARITY record\/delete/);
    fs.writeFileSync(file('base/config/policies.js'), 'exports.policies=' + JSON.stringify(exception) + ';');
    plan();
    verifyConfig(withException, reviewed(planFile()).review, { policies });
  });

  it('preserves inherited SMTP transport settings without copying snapshot credentials', async () => {
    const base = file('base/config/emailnotification.js');
    fs.writeFileSync(base, `exports.emailnotification={settings:{serverOptions:{
      host:'smtp.ethereal.email',port:587,auth:{user:'xxxxxxx',pass:'xxxxxxx'}}}};`);
    fs.writeFileSync(file('old/config/mail.js'),
      "exports.emailnotification={settings:{serverOptions:{host:'smtp.campus.example'}}};");
    plan();
    await apply(planFile(), false, false);
    const { review } = reviewed(planFile());
    const { config } = await convert(review);
    const core = require('@researchdatabox/redbox-core');
    const options = verifyConfig(core, review, config).emailnotification.settings.serverOptions;
    assert.deepEqual(options, { host: 'smtp.campus.example', port: 587, secure: false, tls: { rejectUnauthorized: true } });
    assert.doesNotMatch(fs.readFileSync(file('new/src/config/emailnotification.ts'), 'utf8'), /xxxxxxx|auth:/);
    for (const field of ['port', 'tls']) {
      const serverOptions: Record<string, any> = { ...options };
      delete serverOptions[field];
      assert.throws(() => verifyConfig(core, review, { ...config, emailnotification: { settings: { serverOptions } } }),
        /SMTP_TRANSPORT_REVIEW/);
    }
    fs.writeFileSync(base, `exports.emailnotification={settings:{serverOptions:{
      port:465,requireTLS:true,tls:{minVersion:'TLSv1.2'},auth:{user:process.env.USER,pass:process.env.PASS}}}};`);
    plan();
    await apply(planFile(), false, false);
    const secure = reviewed(planFile()).review;
    const next = verifyConfig(core, secure, (await convert(secure)).config).emailnotification.settings.serverOptions;
    assert.equal(next.secure, true);
    assert.equal(next.requireTLS, true);
    assert.equal(next.tls.minVersion, 'TLSv1.2');
    assert(!next.auth);
    fs.writeFileSync(base, 'exports.emailnotification={settings:{serverOptions:{port:process.env.PORT}}};');
    plan();
    await assert.rejects(apply(planFile(), false, false), /SMTP_TRANSPORT_REVIEW|DYNAMIC_VALUE/);
  });

  it('keeps flat Sails identities and wildcards effective after controller dictionaries expand', async () => {
    const core = require('@researchdatabox/redbox-core');
    const middleware = Object.fromEntries(Object.entries(core.Policies).map(([key, fn]) => [key.toLowerCase(), fn]));
    const source = file('old/config/policies.js');
    const rules = { 'record/delete': false, 'record/*': [true], '*': true, 'WebService/*': true };
    fs.writeFileSync(source, 'exports.policies=' + JSON.stringify(rules) + ';');
    plan();
    await apply(planFile(), false, false);
    const { review } = reviewed(planFile());
    const { config } = await convert(review);
    const { policies } = verifyConfig(core, review, config);
    for (const [key, chain] of Object.entries(rules)) assert.deepEqual(policies[key], chain);
    const runtime = structuredClone(policies);
    require('sails/lib/hooks/policies')({
      on() {}, hooks: { policies: { middleware } }, config: { policies: runtime },
    }).buildPolicyMap();
    assert.deepEqual(runtime['record/delete'], [false]);
    assert.deepEqual(runtime['record/*'], [true]);
    assert.deepEqual(runtime['*'], [true]);
    assert.deepEqual(runtime['webservice/*'], [true]);
    assert.throws(() => verifyConfig(core, review, { ...config, policies: rules }), /CONFIG_PARITY policies/);
  });

  it('blocks unresolved flat Sails identities and conflicting legacy aliases', async () => {
    for (const rule of [
      "'record/not-an-action':false", "'missing/*':false", "'record*/delete':false",
      "'record/delete':false,RecordController:{delete:true}",
    ]) {
      fs.writeFileSync(file('old/config/policies.js'), 'exports.policies={' + rule + '};');
      plan();
      await assert.rejects(apply(planFile(), false, false), /UNRESOLVED_POLICY_TARGET|CONFIG_MOVE_CONFLICT/, rule);
    }
  });

  it('matches the stock OIDC policy target to the differently cased v5 route and callable export', async () => {
    const core = require('@researchdatabox/redbox-core');
    const source = file('old/config/policies.js');
    fs.writeFileSync(source, "exports.policies={UserController:{openidConnectLogin:['noCache','setLang']}};");
    plan();
    await apply(planFile(), false, false);
    const { review } = reviewed(planFile());
    const { config } = await convert(review);
    const merged = verifyConfig(core, review, config);
    assert.deepEqual(merged.policies.UserController.openidConnectLogin, ['noCache', 'setLang']);
    const runtime = {
      ...core,
      Config: { ...core.Config, routes: { 'get /user/login_oidc': 'uSeRController.OPENIDCONNECTLOGIN' } },
      ControllerExports: { USERController: { openIdConnectLogin() {} } },
    };
    verifyConfig(runtime, review, config);
    assert.throws(() => verifyConfig({
      ...runtime, ControllerExports: { UserController: { openIdConnectLogin: true } },
    }, review, config), /UNRESOLVED_POLICY_TARGET/);
    fs.writeFileSync(source, "exports.policies={uSeRController:{OPENIDCONNECTLOGIN:['noCache','setLang']}};");
    plan();
    await apply(planFile(), false, false);
  });

  it('matches Sails buildPolicyMap for case-insensitive policy names and boolean chains', async () => {
    const core = require('@researchdatabox/redbox-core');
    const middleware = Object.fromEntries(Object.entries(core.Policies).map(([key, fn]) => [key.toLowerCase(), fn]));
    const buildMap = (chain: unknown) => require('sails/lib/hooks/policies')({
      on() {},
      hooks: { policies: { middleware } },
      config: { policies: { FormVocabularyController: { getRecords: chain } } },
    }).buildPolicyMap();
    const write = (chain: unknown) => {
      fs.writeFileSync(file('old/config/policies.js'),
        'exports.policies={VocabController:{getRecords:' + JSON.stringify(chain) + '}};');
      plan();
    };
    for (const chain of ['isauthenticated', ['IsAuthenticated', 'CHECKAUTH'], true, false, [true], [false], []]) {
      const expected = buildMap(chain)['formvocabulary/getrecords'];
      write(chain);
      await apply(planFile(), false, false);
      const { review } = reviewed(planFile());
      const { config } = await convert(review);
      const emitted = verifyConfig(core, review, config).policies.FormVocabularyController.getRecords;
      assert.deepEqual(emitted, chain);
      const actual = buildMap(emitted)['formvocabulary/getrecords'];
      assert.deepEqual(actual.map((fn: Function) => fn.name), expected.map((fn: Function) => fn.name));
    }
    for (const chain of [[false, 'checkAuth'], ['checkAuth', true], [false, false], ['UNKNOWN'], ' checkAuth ', null]) {
      assert.throws(() => buildMap(chain), { code: 'E_INVALID_POLICY_CONFIG' });
      write(chain);
      await assert.rejects(apply(planFile(), false, false), /UNRESOLVED_POLICY /);
    }
  });

  it('blocks unknown policy targets, unverified controller moves and conflicting rules', async () => {
    for (const rule of [
      "MissingController:{getRecords:'isAuthenticated'}",
      "FormVocabularyController:{missing:'isAuthenticated'}",
      "VocabController:{'*':'isAuthenticated'}",
      "VocabController:{getMint:'isAuthenticated'}",
      "VocabController:{getRecords:'isAuthenticated'},FormVocabularyController:{getRecords:false}",
      "FormVocabularyController:{getRecords:'unknownPolicy'}",
    ]) {
      fs.writeFileSync(file('old/config/policies.js'), 'exports.policies={' + rule + '};');
      plan();
      await assert.rejects(apply(planFile(), false, false), /UNRESOLVED_POLICY|CONFIG_MOVE_CONFLICT/, rule);
    }
  });

  it('accepts placeholders and proven empty modules but rejects executable empty exports', async () => {
    fs.mkdirSync(file('old/form-config'));
    fs.writeFileSync(file('old/form-config/.gitkeep'), '');
    fs.writeFileSync(file('old/config/.keep'), '\n');
    fs.writeFileSync(file('old/config/empty'), '');
    fs.writeFileSync(file('old/config/empty.json'), '{}');
    const optional = file('old/config/optional.js');
    fs.writeFileSync(optional, '// Optional campus overrides\nmodule.exports = {};');
    plan();
    await apply(planFile(), false, false);
    for (const source of ['runSideEffect(); module.exports={};', 'const unused=process.env.VALUE; module.exports={};']) {
      fs.writeFileSync(optional, source);
      assert(plan().findings.some(f => f.file === 'config/optional.js' && f.code === 'DYNAMIC_EXPORT'));
      await assert.rejects(apply(planFile(), true, false), /DYNAMIC_EXPORT/);
    }
  });

  it('applies stock Mongo storage with the packed CLI and keeps plan, apply and verify stdout valid JSON', function () {
    this.timeout(120000);
    const tools = path.resolve(__dirname, '../..');
    const install = file('isolated');
    fs.mkdirSync(install);
    function run(command: string, args: string[], cwd = install) {
      const result = spawnSync(command, args, { cwd, encoding: 'utf8', timeout: 45000 });
      assert.equal(result.status, 0, result.stderr + result.stdout);
      return result.stdout.trim();
    }
    const archive = run('npm', ['pack', '--silent', '--ignore-scripts', '--pack-destination', root], tools);
    run('tar', ['-xzf', file(archive), '-C', root]);
    fs.writeFileSync(path.join(install, 'package.json'), '{"private":true}');
    // Install the extracted tarball as a local link. The workspace uses file:
    // dependencies, so supply only those declared by the packed manifest.
    run('npm', ['install', '--offline', '--ignore-scripts', '--no-audit', '--no-fund', '--install-links=false', '../package']);
    for (const name of Object.keys(readJson(file('package/package.json')).dependencies)) {
      const source = require.resolve.paths(name)!.map(dir => path.join(dir, name)).find(dir => fs.existsSync(dir));
      assert(source, name);
      const dest = file('package/node_modules/' + name);
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.symlinkSync(source, dest, 'dir');
    }
    // TMPDIR may be under the portal. Keep the CLI from walking up into it.
    fs.writeFileSync(file('isolate.cjs'), `
      const Module = require('node:module');
      const paths = Module._nodeModulePaths;
      Module._nodeModulePaths = function(dir) {
        const all = paths(dir);
        return dir.startsWith(__dirname + '/') ? all.filter(p => p.startsWith(__dirname + '/')) : all;
      };
      const packed = Module.createRequire(__dirname + '/package/dist/cli.js');
      require('node:assert').throws(() => packed.resolve('@researchdatabox/sails-hook-redbox-storage-mongo'), /Cannot find module/);
      packed('./hook-migration/discovery').registryVersion = '5.1.2';
      process.once('beforeExit', () => {
        console.log('late log');
        console.info('late info');
        console.debug('late debug');
        process.stdout.write('late write');
      });
    `);
    fs.writeFileSync(file('old/config/storage.js'), "module.exports.storage={serviceName:'mongostorageservice'};");
    const cli = ['-r', file('isolate.cjs'), 'node_modules/.bin/redbox-dev-tools', 'migrate-hook'];
    function jsonCommand(args: string[], status = 0) {
      const result = spawnSync(process.execPath, [...cli, ...args, '--json'], { cwd: install, encoding: 'utf8', timeout: 45000 });
      assert.equal(result.status, status, result.stderr + result.stdout);
      const output = JSON.parse(result.stdout);
      for (const message of ['late log', 'late info', 'late debug', 'late write']) assert(result.stderr.includes(message));
      return output;
    }
    const planned = jsonCommand(['plan', '--from', file('old'), '--to', file('new'), '--out', file('review'), '--v4-base', file('base')]);
    assert.deepEqual(planned, readJson(planFile()));
    assert.deepEqual(jsonCommand(['apply', '--plan', planFile()]).applied, ['config']);
    // The isolated scaffold has no installed dependencies. Even a blocked
    // verification must produce one complete, machine-readable result.
    const verified = jsonCommand(['verify', '--plan', planFile()], 2);
    assert.equal(verified.operation, 'verify');
    assert.equal(verified.hook, 'failed');
    assert.match(verified.issues[0], /Install @researchdatabox/);
    assert(fs.existsSync(file('review/live-inventory.js')));
    const deps = 'new/node_modules/@researchdatabox/';
    const core = require.resolve('@researchdatabox/redbox-core/package.json');
    fs.mkdirSync(file(deps + 'redbox-core'), { recursive: true });
    fs.writeFileSync(file(deps + 'redbox-core/package.json'), json({ ...readJson(core), version: '5.1.2' }));
    fs.symlinkSync(path.join(path.dirname(core), 'dist'), file(deps + 'redbox-core/dist'), 'dir');
    fs.symlinkSync(tools, file(deps + 'redbox-dev-tools'), 'dir');
    fs.symlinkSync(path.dirname(path.dirname(require.resolve('@types/node/package.json'))), file('new/node_modules/@types'), 'dir');
    fs.mkdirSync(file('samples'));
    fs.writeFileSync(file('samples/private.json'), json({
      metaMetadata: { type: 'rdmp' }, workflow: { stage: 'draft' }, metadata: { title: '' },
    }));
    const checked = jsonCommand(['verify', '--plan', planFile(), '--records', file('samples'), '--integration'], 2);
    assert(checked.structural, JSON.stringify(checked.issues));
    assert.equal(checked.structural.passed, 1);
    assert.equal(checked.business.failed, 1);
    assert.equal(checked.runtime, 'untested');
    assert(checked.issues.includes('RUNTIME_RECORD_VALIDATION_UNTESTED'));
    assert(fs.existsSync(file('review/' + checked.shapes)));
    assert(fs.existsSync(file('package/templates/record-runtime.cjs')));
    const records = readJson(file('review/' + checked.shapes)).contexts.flatMap((c: any) =>
      c.rows.map((r: any) => ({ evidence: r.evidence, action: 'validate' }))
    );
    fs.writeFileSync(file('review/decisions.json'), json({
      version: 1, decisions: [], records,
      upgrade: { fingerprint: planned.fingerprint, consumers: [], contexts: [
        { from: ['rdmp', 'start', 'initial'], to: ['rdmp', 'draft', 'draft'] },
      ] },
    }));
    jsonCommand(['plan', '--from', file('old'), '--to', file('new'), '--out', file('review'), '--v4-base', file('base')]);
    jsonCommand(['apply', '--plan', planFile()]);
    fs.writeFileSync(file('samples/private.json'), json({
      metaMetadata: { type: 'rdmp', form: 'initial' }, workflow: { stage: 'start' }, metadata: { title: 'sample' },
    }));
    const upgraded = jsonCommand(['verify', '--plan', planFile(), '--records', file('samples')]);
    assert.equal(upgraded.receipt.data, false);
    const report = spawnSync(process.execPath, [...cli, 'cutover', '--plan', planFile()],
      { cwd: install, encoding: 'utf8', timeout: 45000 });
    assert.equal(report.status, 2);
    assert.match(report.stdout, /# Cutover — blocked/);
    assert.match(fs.readFileSync(file('review/cutover.md'), 'utf8'), /LIVE_INVENTORY/);
    assert.equal(upgraded.structural.passed, 1);
    assert.equal(upgraded.business.passed, 1);
    assert.match(fs.readFileSync(file('new/src/config/storage.ts'), 'utf8'), /mongostorageservice/);
  });

  it('checks configured service providers and their methods before publication and on verification', async () => {
    const source = file('old/config/providers.js');
    for (const setting of [
      "record={datastreamService:'datastreamservice'}",
      "record={datastreamService:'StandardDatastreamService'}",
      "record={datastreamService:'formsservice'}",
      "storage={serviceName:'missingstore'}",
      "queue={serviceName:'missingqueue'}",
      "search={serviceName:'missingsearch'}",
      "action={run:{service:'formsservice',method:'missing'}}",
    ]) {
      fs.writeFileSync(source, 'exports.' + setting + ';');
      plan();
      await assert.rejects(apply(planFile(), false, false), /MISSING_SERVICE/, setting);
    }
    fs.writeFileSync(source, `exports.record={datastreamService:'standarddatastreamservice'};
      exports.storage={serviceName:'mongostorageservice'};
      exports.search={serviceName:'solrsearchservice'};
      exports.queue={serviceName:'agendaqueueservice'};`);
    plan();
    await apply(planFile(), false, false);
    const { review } = reviewed(planFile());
    const { config } = await convert(review);
    config.record = { datastreamService: 'datastreamservice' };
    assert.throws(() => verifyConfig(require('@researchdatabox/redbox-core'), review, config), /MISSING_SERVICE/);
  });

  it('resolves CommonJS files, directory indexes and package main from the inventory', async () => {
    inheritWorkflow();
    fs.mkdirSync(file('old/data/upload'), { recursive: true });
    fs.writeFileSync(file('old/config/record.js'), "exports.record=require('../data/upload');");
    for (const [name, content, expected] of [
      ['upload/index.json', '{"maxUploadSize":101}', 'upload/index.json'],
      ['upload/package.json', '{"main":"./index.json"}', 'upload/index.json'],
      ['upload/index.js', 'module.exports={maxUploadSize:102};', 'upload/index.js'],
      ['upload.json', '{"maxUploadSize":103}', 'upload.json'],
      ['upload.js', 'module.exports={maxUploadSize:104};', 'upload.js'],
    ]) {
      fs.writeFileSync(file('old/data/' + name), content);
      const result = planMigration(options());
      assert(result.plan.configDependencies.includes('data/' + expected), name);
      if (name === 'upload/index.json' || name === 'upload/package.json') {
        publish(result.plan.out, result.reports);
        await apply(planFile(), false, false);
        assert(fs.readFileSync(file('new/src/config/record.ts'), 'utf8').includes('101'));
      }
      if (name === 'upload/package.json') {
        assert(result.plan.configDependencies.includes('data/' + name));
        fs.unlinkSync(file('old/data/' + name));
      }
    }
  });

  it('prefers exact CommonJS files and resolves a package main before its directory index', async () => {
    inheritWorkflow();
    fs.mkdirSync(file('old/data/upload'), { recursive: true });
    fs.writeFileSync(file('old/config/record.js'), "exports.record=require('../data/upload');");
    fs.writeFileSync(file('old/data/upload/package.json'), '{"main":"./limits"}');
    fs.writeFileSync(file('old/data/upload/limits'), 'module.exports={maxUploadSize:105};');
    plan();
    await apply(planFile(), false, false);
    fs.writeFileSync(file('old/data/upload/limits.js'), 'module.exports={maxUploadSize:106};');
    fs.writeFileSync(file('old/data/upload/index.js'), 'module.exports={maxUploadSize:107};');
    const result = planMigration(options());
    assert(result.plan.configDependencies.includes('data/upload/limits'));
    assert(!result.plan.configDependencies.includes('data/upload/limits.js'));
  });

  it('covers static dependencies outside config while checking the complete dependency for secrets and code', async () => {
    inheritWorkflow();
    fs.mkdirSync(file('old/data'));
    const limits = file('old/data/limits.json');
    const helper = file('old/data/helper.js');
    const source = file('old/config/record.js');
    fs.writeFileSync(limits, '{"maxUploadSize":209715200}');
    fs.writeFileSync(source, "exports.record=require('../data/limits.json');");
    for (const scoped of [false, true]) {
      const result = plan();
      assert.deepEqual(result.configDependencies, ['data/limits.json']);
      assert(!result.findings.some(f => f.code === 'UNCLASSIFIED_FILE'));
      await apply(planFile(), scoped, false);
      assert(fs.readFileSync(file('new/src/config/record.ts'), 'utf8').includes('209715200'));
    }
    fs.writeFileSync(source, "exports.record=require('../data/helper').limits;");
    const forward = "exports.limits=require('./limits.json');";
    fs.writeFileSync(helper, forward);
    assert.deepEqual(plan().configDependencies.sort(), ['data/helper.js', 'data/limits.json']);
    await apply(planFile(), true, false);
    for (const extra of ["runSideEffect();", "const unused=process.env.VALUE;"]) {
      fs.writeFileSync(helper, forward + extra);
      assert(plan().findings.some(f => f.file === 'data/helper.js' && f.code === 'UNCLASSIFIED_FILE'));
      await assert.rejects(apply(planFile(), true, false), /UNCLASSIFIED_FILE/);
    }
    fs.writeFileSync(helper, forward + "exports.tokens=['private-value'];");
    assert(plan().findings.some(f => f.file === 'data/helper.js' && f.code === 'SECRET_REVIEW'));
    await assert.rejects(apply(planFile(), true, false), /SECRET_REVIEW/);
    fs.writeFileSync(helper, forward);
    fs.writeFileSync(limits, '{"maxUploadSize":209715200,"password":"private-value"}');
    fs.writeFileSync(source, "exports.record={maxUploadSize:require('../data/helper').limits.maxUploadSize};");
    assert(plan().findings.some(f => f.file === 'data/limits.json' && f.code === 'SECRET_REVIEW'));
    await assert.rejects(apply(planFile(), false, false), /SECRET_REVIEW/);
  });

  it('covers only statically evaluated dependencies of an explicit config merge directory', async () => {
    inheritWorkflow();
    fs.unlinkSync(file('old/config/settings.js'));
    fs.mkdirSync(file('old/config/site'));
    fs.writeFileSync(
      file('old/index.js'),
      "ConfigService.mergeHookConfig('@org/client', sails.config, ['config/site']);"
    );
    const source = file('old/config/site/record.js');
    const helper = file('old/config/helper.js');
    fs.writeFileSync(file('old/config/limits.json'), '{"maxUploadSize":209715200}');
    fs.writeFileSync(source, "exports.record=require('../limits.json');");
    assert.deepEqual(plan().configDependencies, ['config/limits.json']);
    await apply(planFile(), false, false);
    const inline = fs.readFileSync(file('new/src/config/record.ts'), 'utf8');
    assert(inline.includes('209715200'));
    fs.writeFileSync(source, "exports.record=require('../helper');");
    fs.writeFileSync(helper, "module.exports=require('./limits.json');");
    assert.deepEqual(plan().configDependencies.sort(), ['config/helper.js', 'config/limits.json']);
    await apply(planFile(), true, false);
    assert.equal(fs.readFileSync(file('new/src/config/record.ts'), 'utf8'), inline);
    for (const extra of ['runSideEffect();', 'const unused=process.env.VALUE;', 'const unused = require(getName());']) {
      fs.writeFileSync(helper, extra + "module.exports=require('./limits.json');");
      assert(!plan().configDependencies.includes('config/helper.js'));
      await assert.rejects(apply(planFile(), true, false), /UNSUPPORTED_CONFIG|DYNAMIC_|dynamicRequire/);
    }
  });

  it('requires a stock base for descendant deletes even when no hook keys survive', async () => {
    inheritWorkflow();
    fs.unlinkSync(file('old/config/settings.js'));
    for (const [id, patch] of [
      ['dataRecord-1.0-draft', "exports.form={_delete:[['forms','dataRecord-1.0-draft','messages']]};"],
      ['rdmp', "exports.recordtype={_delete:['rdmp.relatedTo']};"],
    ]) {
      fs.writeFileSync(file('old/config/patch.js'), patch);
      const result = planMigration({ ...options(), v4Base: undefined });
      publish(result.plan.out, result.reports);
      assert(
        result.plan.findings.some(f => !f.informational && f.code === 'MISSING_V4_STOCK_BASE' && f.subject === id)
      );
      await assert.rejects(apply(planFile(), false, false), /MISSING_V4_STOCK_BASE/);
      assert(!fs.existsSync(file('review/manifest.json')));
    }
  });

  it('rejects ineffective directives against a matching snapshot during apply and verification', async () => {
    inheritWorkflow();
    for (const patch of [
      "_delete:['forms.draft.messages']",
      "_dontMerge:['saveSuccess'],forms:{review:{messages:{saveSuccess:['Saved']}}}",
    ]) {
      fs.writeFileSync(file('old/config/form.js'), 'exports.form={' + patch + '};');
      plan();
      const { review } = reviewed(planFile());
      assert.throws(() => verifyConfig(require('@researchdatabox/redbox-core'), review, {}), /INEFFECTIVE_DIRECTIVE/);
      await assert.rejects(apply(planFile(), false, false), /INEFFECTIVE_DIRECTIVE/);
    }
  });

  for (const mixed of [true, false]) {
    it('bootstraps a starting core alias ' + (mixed ? 'alongside migrated forms' : 'without local forms'), async () => {
      if (!mixed) inheritWorkflow();
      fs.writeFileSync(
        file('old/config/harvest.js'),
        "exports.recordtype={harvest:{packageType:'harvest',labels:{name:'Harvest',namePlural:'Harvests'}}};exports.workflow={harvest:{draft:{config:{workflow:{stage:'draft',stageLabel:'Draft'},authorization:{viewRoles:['Admin'],editRoles:['Admin']},form:'generated-view-only'},starting:true}}};"
      );
      const registrations = plan().registrations;
      assert.equal(registrations.length, mixed ? 3 : 1);
      await apply(planFile(), false, false);
      const { review } = reviewed(planFile());
      const { config, emitted } = await convert(review);
      const core = require('@researchdatabox/redbox-core');
      assert.deepEqual(
        Object.keys(emitted),
        registrations.map(r => r.id)
      );
      assert.deepEqual(emitted['generated-view-only'], core.FormConfigExports['generated-view-only']);
      delete emitted['generated-view-only'];
      await assert.rejects(
        verifyBootstrap(core, review, config, verifyConfig(core, review, config), emitted),
        /MISSING_FORM_REGISTRATION/
      );
    });
  }

  it('selects inherited form consumers of a patched named query through a vocabulary alias', async () => {
    inheritWorkflow();
    fs.writeFileSync(
      file('base/form-config/title.js'),
      "module.exports={class:'VocabField',definition:{name:'title',sourceType:'query',vocabQueryId:'clientRecords'}};"
    );
    fs.writeFileSync(
      file('base/config/query.js'),
      "exports.namedQuery={records:{collectionName:'record',brandIdFieldPath:'metaMetadata.brandId',mongoQuery:{},queryParams:{title:{type:'string',path:'redboxOid',whenUndefined:'ignore'}},resultObjectMapping:{title:'record.metadata.title'}}};exports.vocab={queries:{clientRecords:{querySource:'database',databaseQuery:{queryName:'records'},queryField:{type:'text',property:'title'}}}};"
    );
    fs.writeFileSync(
      file('old/config/query.js'),
      "exports.namedQuery={records:{resultObjectMapping:{title:'record.metadata.planTitle'}}};"
    );
    assert.deepEqual(
      plan()
        .registrations.map(entry => entry.id)
        .sort(),
      ['draft', 'review']
    );
    await apply(planFile(), false, false);
  });

  for (const kind of ['delete-only form patch', 'enabled context override']) {
    it('registers inherited workflow owners for ' + kind, async () => {
      inheritWorkflow();
      fs.writeFileSync(
        file('base/config/jsonld.js'),
        "exports.jsonld={addJsonLdContext:true,contexts:{review:{title:'urn:title'}}};"
      );
      fs.writeFileSync(
        file('old/config/form.js'),
        kind.startsWith('delete')
          ? "exports.form={_delete:['forms.review.messages']};"
          : "exports.jsonld={contexts:{review:{funding:'https://schema.org/funding'}}};"
      );
      assert.deepEqual(
        plan()
          .registrations.map(entry => entry.id)
          .sort(),
        ['draft', 'review']
      );
      await apply(planFile(), false, false);
      const { review } = reviewed(planFile());
      const { config, emitted } = await convert(review);
      const core = require('@researchdatabox/redbox-core');
      const merged = verifyConfig(core, review, config);
      assert.equal(merged.workflow.rdmp.review.config.form, 'review');
      if (kind.startsWith('delete')) assert(!Object.hasOwn(emitted.review, 'messages'));
      else assert.equal(merged.jsonld.contexts.review.funding, 'https://schema.org/funding');
      delete config.workflow;
      await assert.rejects(verifyBootstrap(core, review, config, merged, emitted), /MISSING_WORKFLOW_REGISTRATION/);
      review.plan.registrations = [];
      if (kind.startsWith('delete')) delete review.owned.jsonld;
      await assert.rejects(verifyBootstrap(core, review, config, merged, {}), /MISSING_FORM_REGISTRATION review/);
    });
  }

  it('blocks RAiD src overrides ignored by the v5 mapper', async () => {
    fs.writeFileSync(
      file('old/config/raid.js'),
      "exports.raid={mapping:{dmp:{title_text:{src:'metadata.projectTitle'}}}};"
    );
    plan();
    await assert.rejects(apply(planFile(), false, false), /RAID_MAPPING_REVIEW/);
  });

  it('blocks RAiD mint field strings ignored by v5 profile selection', async () => {
    const source = file('old/config/rdmp-recordtype.js');
    fs.writeFileSync(
      source,
      fs
        .readFileSync(source, 'utf8')
        .replace(
          'rdmp: { packageType',
          "rdmp: { hooks:{onCreate:{pre:[{function:'sails.services.raidservice.mintTrigger',options:{request:{mint:{fields:'raid.mapping.project'}}}}]}},packageType"
        )
    );
    fs.writeFileSync(file('base/config/raid.js'), 'exports.raid={mapping:{project:{}}};');
    plan();
    await assert.rejects(apply(planFile(), false, false), /RAID_PROFILE_REVIEW/);
  });

  it('uses the discovered static entry statements for both planning and apply', async () => {
    const expected = plan().mergeOrder;
    for (const source of [
      "// client config\nConfigService.mergeHookConfig('client', sails.config);",
      "'use strict'; /* config */ ConfigService.mergeHookConfig('client', sails.config);",
      "ConfigService.mergeHookConfig('client');",
      "'use strict'; 'another directive'; ConfigService /* static */ .mergeHookConfig('client', undefined); module.exports = {};",
      "ConfigService.mergeHookConfig('client', sails.config, ['form-config', 'config']);",
      '/* empty hook */ module.exports = { /* no lifecycle */ };',
      '// intentionally empty',
    ]) {
      fs.writeFileSync(file('old/index.js'), source);
      const result = plan();
      assert(!result.findings.some(f => f.code === 'UNSUPPORTED_ENTRY'), source);
      assert.deepEqual(result.mergeOrder, expected);
      await apply(planFile(), false, false);
      assert(fs.existsSync(file('new/src/config/recordtype.ts')));
    }
  });

  it('keeps uncertain or executable entry statements blocked', async () => {
    for (const source of [
      "other.mergeHookConfig('client');",
      'ConfigService.mergeHookConfig(name);',
      "ConfigService.mergeHookConfig('client', another.config);",
      "ConfigService.mergeHookConfig('client', sails.config, getDirs());",
      "ConfigService.mergeHookConfig('client', sails.config, [], ['custom']);",
      "ConfigService.mergeHookConfig?.('client');",
      "if (enabled) ConfigService.mergeHookConfig('client');",
      "ConfigService.mergeHookConfig('client'); ConfigService.mergeHookConfig('client');",
      "ConfigService.mergeHookConfig('client'); doWork();",
      "'use strict'; module.exports = { initialize() {} };",
      "ConfigService.mergeHookConfig('client'",
    ]) {
      fs.writeFileSync(file('old/index.js'), source);
      assert(
        plan().findings.some(f => f.code === 'UNSUPPORTED_ENTRY'),
        source
      );
      await assert.rejects(apply(planFile(), false, false), /UNSUPPORTED_ENTRY/);
      assert(!fs.existsSync(file('review/manifest.json')));
    }
  });

  it('links transitions, removes examples, repeats unchanged and protects edited output', async () => {
    const before = inventory(file('old'));
    const reviewedPlan = plan();
    assert.deepEqual(
      reviewedPlan.findings
        .map(f => f.code)
        .filter(code => !['POLICY_CHOICE', 'FORM_RETAINED', 'MERGE_DIRECTIVE'].includes(code)),
      []
    );
    assert((await apply(planFile(), false, false)).includes('src/form-config/review.ts'));
    const read = (name: string) => fs.readFileSync(file(name), 'utf8');
    assert.match(read('new/src/form-config/review.ts'), /"submit-review":[\s\S]*"Researcher"/);
    assert.match(read('new/src/config/appmode.ts'), /"new"/);
    assert.doesNotMatch(read('new/src/config/appmode.ts'), /obsolete|two/);
    assert.doesNotMatch(read('new/src/index.ts'), /Example|status/);
    assert.equal(fs.existsSync(file('new/src/api/services/ExampleService.ts')), false);
    assert.equal(readJson(file('new/package.json')).sails.hookName, 'client');
    assert.equal(readJson(file('review/summary.json')).forms[0].fields[0].bindings[0].dataModel[0], 'title');
    assert.equal(fs.statSync(file('review/manifest.json')).mode & 0o777, 0o600);
    const after = inventory(file('new'));
    assert.deepEqual(await apply(planFile(), false, false), []);
    plan();
    assert.deepEqual(await apply(planFile(), false, false), []);
    assert.deepEqual(inventory(file('new')), after);
    assert.deepEqual(inventory(file('old')), before);
    fs.appendFileSync(file('new/src/config/appmode.ts'), '// human');
    fs.unlinkSync(file('old/config/settings.js'));
    assert(plan().findings.some(f => f.code === 'EDITED_OUTPUT'));
    await assert.rejects(apply(planFile(), false, false), /EDITED_OUTPUT/);
    assert.match(read('new/src/config/appmode.ts'), /human/);
  });

  it('converges after recording ownership, including the plan and manifest', async () => {
    const cycles = [];
    for (let i = 0; i < 3; i++) {
      plan();
      await apply(planFile(), false, false);
      cycles.push([planFile(), file('review/manifest.json')].map(name => hash(fs.readFileSync(name))));
    }
    assert.deepEqual(cycles[2], cycles[1]);
  });

  it('checks the actual npm package for private assets and stale compiled output', () => {
    fs.cpSync(file('new'), file('clean'), { recursive: true });
    fs.mkdirSync(file('clean/dist'));
    fs.writeFileSync(file('clean/dist/index.js'), 'module.exports = {};');
    const check = () => verifyPackage(file('new'), file('clean'));
    check();
    fs.mkdirSync(file('new/assets'), { recursive: true });
    fs.writeFileSync(file('new/assets/client.pem'), 'private');
    assert.throws(check, /PACKAGE_CONTENTS/);
    fs.unlinkSync(file('new/assets/client.pem'));
    fs.writeFileSync(file('new/assets/places.txt'), 'https://places/?input=${ query }&key=FAKE');
    assert.throws(check, /PACKAGE_SECRET_REVIEW/);
    fs.unlinkSync(file('new/assets/places.txt'));
    fs.mkdirSync(file('new/dist'));
    fs.writeFileSync(file('new/dist/ExampleController.js'), 'old');
    assert.throws(check, /PACKAGE_CONTENTS/);
    fs.unlinkSync(file('new/dist/ExampleController.js'));
    fs.writeFileSync(file('new/dist/index.js'), 'edited');
    assert.throws(check, /STALE_DIST/);
    assert.equal(fs.readFileSync(file('new/dist/index.js'), 'utf8'), 'edited');
  });

  it('blocks Azure function keys during discovery and conversion without exposing values', async () => {
    for (const provider of [
      { url: 'https://client.azurewebsites.net/run?%63ode=FAKE_KEY' },
      { url: 'https://client.azure-api.net/api/run', options: { code: 'FAKE_KEY' } },
    ]) {
      fs.writeFileSync(
        file('old/config/extra.js'),
        'exports.vocab=' + JSON.stringify({ external: { places: { method: 'get', ...provider } } })
      );
      const review = planMigration(options());
      assert(review.plan.findings.some(f => f.code === 'SECRET_REVIEW'));
      assert(!JSON.stringify(review.plan).includes('FAKE_KEY'));
      await assert.rejects(convert(review), /UNSAFE_CONFIGURATION/);
    }
  });

  it('allows ordinary search codes and empty function keys', async () => {
    fs.writeFileSync(
      file('old/config/extra.js'),
      "exports.vocab={external:{places:{method:'get',url:'https://example.test/api/search?code=AU',options:{code:'SA'}},other:{method:'get',url:'https://client.azurewebsites.net/run?code='}}};"
    );
    assert(!plan().findings.some(f => f.code === 'SECRET_REVIEW'));
    await apply(planFile(), false, false);
  });

  it('normalizes plural legacy collections and checks branded models with the core service', async () => {
    fs.writeFileSync(
      file('old/config/query.js'),
      "exports.namedQuery={a:{collectionName:'records',brandIdFieldPath:'metaMetadata.brandId',mongoQuery:{},queryParams:{},resultObjectMapping:{}},c:{collectionName:'role',brandIdFieldPath:'branding',mongoQuery:{},queryParams:{},resultObjectMapping:{}}};"
    );
    plan();
    await apply(planFile(), false, false);
    const source = fs.readFileSync(file('new/src/config/namedQuery.ts'), 'utf8');
    for (const identity of ['record', 'role']) assert(source.includes('"' + identity + '"'));
  });

  it('blocks missing models and models without a brand scope before publication', async () => {
    for (const identity of ['unknowncollection', 'cacheentry']) {
      fs.writeFileSync(file('old/config/query.js'), "exports.namedQuery={a:{collectionName:'" + identity + "'}};");
      plan();
      await assert.rejects(apply(planFile(), false, false), /NAMED_QUERY_COLLECTION_REVIEW a/);
      assert(!fs.existsSync(file('review/manifest.json')));
    }
  });

  it('scans provider options and escaped nested keys in packed configuration', () => {
    fs.cpSync(file('new'), file('clean'), { recursive: true });
    fs.mkdirSync(file('new/dist/config'), { recursive: true });
    for (const source of [
      'exports.default = {external:{places:{options:{code:"FAKE"},url:"https://app.azurewebsites.net/run"}}};',
      'exports.default = {external:{places:{url:"https://client.azure-api.net/api/run?code=FAKE"}}};',
      'exports.default = {external:{places:{options:{key:"FAKE"}}}};',
      'exports.default = {external:{places:{options:{signature:"FAKE"}}}};',
      'exports.default = {external:{places:{options:{"subscription-key":"FAKE"}}}};',
      'exports.default = {external:{places:{url:"https://maps/?subscription-key=FAKE"}}};',
      'exports.default = {nested:[{"api\\u004bey":"FAKE"}]};',
    ]) {
      fs.writeFileSync(file('new/dist/config/vocab.js'), source);
      assert.throws(() => verifyPackage(file('new'), file('clean')), /PACKAGE_SECRET_REVIEW/);
    }
  });

  it('checks the 13 packed URL cases including both stock v4.6.1 GeoNames queries', () => {
    const cases: { url: string; blocked: boolean }[] = readJson(
      path.join(__dirname, '../resources/hook-migration/vocab-url-matrix.json')
    );
    assert.equal(cases.length, 13);
    fs.cpSync(file('new'), file('clean'), { recursive: true });
    fs.mkdirSync(file('clean/dist/config'), { recursive: true });
    fs.writeFileSync(file('clean/dist/index.js'), 'module.exports = {};');
    const check = (urls: string[]) => {
      fs.writeFileSync(
        file('clean/dist/config/vocab.js'),
        'exports.default = ' + JSON.stringify({ external: Object.fromEntries(urls.map((url, i) => [i, { url }])) })
      );
      verifyPackage(file('new'), file('clean'));
    };
    check(cases.filter(c => !c.blocked).map(c => c.url));
    for (const { url } of cases.filter(c => c.blocked)) assert.throws(() => check([url]), /SECRET_REVIEW/);
  });

  it('checks packed URL passwords without a query and exempts pure runtime placeholders', async () => {
    fs.writeFileSync(
      file('old/config/extra.js'),
      "exports.vocab={external:{places:{method:'get',url:'https://example.test/api/search?code=${query}'},other:{method:'get',url:'https://client.azurewebsites.net/run?code=${query}&key=${query}',options:{code:'${query}',key:'${query}'}}}};"
    );
    assert(!plan().findings.some(f => f.code === 'SECRET_REVIEW'));
    // Provider options are literal in v5. Interpolation there requires
    // separate template review even when no credential is present.
    fs.writeFileSync(
      file('old/config/extra.js'),
      "exports.vocab={external:{places:{method:'get',url:'https://client.azurewebsites.net/run?code=${query}&key=${query}'}}};"
    );
    plan();
    await apply(planFile(), false, false);
    fs.cpSync(file('new'), file('clean'), { recursive: true });
    fs.mkdirSync(file('clean/dist'), { recursive: true });
    fs.writeFileSync(file('clean/dist/index.js'), 'module.exports = {};');
    fs.mkdirSync(file('new/assets'), { recursive: true });
    const check = (url: string) => {
      fs.writeFileSync(file('new/assets/link.json'), JSON.stringify({ url, apiKey: '${query}' }));
      verifyPackage(file('new'), file('clean'));
    };
    check('https://reader:${password}@host/vocab?key=${ query }');
    assert.throws(() => check('https://reader:SECRET@host/vocab'), /PACKAGE_SECRET_REVIEW/);
  });

  it('flags opaque query parameters even under unfamiliar names in packed assets', () => {
    fs.cpSync(file('new'), file('clean'), { recursive: true });
    fs.mkdirSync(file('new/assets'), { recursive: true });
    fs.writeFileSync(
      file('new/assets/link.json'),
      JSON.stringify({ text: 'See https://example.test/run?custom=7VawKl28aP4qQ7zS6m1fJ9BHk2' })
    );
    assert.throws(() => verifyPackage(file('new'), file('clean')), /^Error: SECRET_REVIEW assets\/link.json/);
  });

  it('registers legacy queries at the loader read path and rejects direct keys', async () => {
    fs.writeFileSync(
      file('old/config/query.js'),
      "exports.namedQuery={records:{collectionName:'record',brandIdFieldPath:'metaMetadata.brandId',mongoQuery:{},queryParams:{},resultObjectMapping:{}}};"
    );
    plan();
    await apply(planFile(), false, false);
    const source = fs.readFileSync(file('new/src/config/namedQuery.ts'), 'utf8');
    assert.match(source, /"queries":\s*\{\s*"records"/);
    const { review } = reviewed(planFile());
    assert.throws(
      () => verifyConfig(require('@researchdatabox/redbox-core'), review, { namedQuery: review.effective.namedQuery }),
      /CONFIG_PARITY/
    );
  });

  it('blocks URL credentials before publishing and redacts the plan', async () => {
    fs.writeFileSync(
      file('old/config/places.js'),
      "exports.vocab={external:{places:{method:'get',url:'https://places/?input=${ query }&key=FAKE'}}};"
    );
    assert(!JSON.stringify(plan()).includes('FAKE'));
    await assert.rejects(apply(planFile(), false, false), /SECRET_REVIEW/);
    assert(!fs.existsSync(file('new/src/config/vocab.ts')));
  });

  it('checks quoted Solr filters and decoded parameter names in relative URLs', async () => {
    fs.writeFileSync(
      file('old/config/solr.js'),
      'exports.appmode={url:\'/select?q=${query}&fq=country:"Australia"&%6bey=FAKE\'};'
    );
    assert(!plan().knownConfig['appmode.url']);
    await assert.rejects(apply(planFile(), false, false), /SECRET_REVIEW/);
  });

  it('reconstructs touched workflow stages and checks their starting step and permissions', async () => {
    const source = file('old/config/rdmp-workflow.js');
    const original = fs.readFileSync(source, 'utf8');
    fs.writeFileSync(file('base/config/workflow.js'), original.replaceAll("['Researcher']", "['Admin','Librarians']"));
    fs.writeFileSync(
      source,
      "exports.workflow={rdmp:{draft:{config:{workflow:{stageLabel:'Custom'},authorization:{viewRoles:['Researcher'],editRoles:['Researcher']}}}}};"
    );
    plan();
    await apply(planFile(), false, false);
    const { review } = reviewed(planFile());
    const { config } = await convert(review);
    const core = require('@researchdatabox/redbox-core');
    const draft = verifyConfig(core, review, config).workflow.rdmp.draft;
    assert.equal(draft.starting, true);
    assert.deepEqual(draft.config.authorization.viewRoles, ['Researcher', 'Librarians']);
    assert.deepEqual(draft.config.authorization.editRoles, ['Researcher', 'Librarians']);
    draft.starting = false;
    assert.throws(
      () => verifyConfig(core, review, { workflow: { rdmp: { draft } } }),
      /WORKFLOW_START_OR_ACCESS_REVIEW/
    );
  });

  it('maps a positional v4 Solr field to its v5 name and checks exact ACL fields', async () => {
    const field = { name: 'full_text', type: 'text_general', indexed: true, stored: false, multiValued: true };
    const schema = (entry: object) =>
      'exports.solr=' + JSON.stringify({ cores: { default: { schema: { 'add-field': [entry] } } } }) + ';';
    fs.writeFileSync(file('base/config/search.js'), schema(field));
    fs.writeFileSync(file('old/config/search.js'), schema({ type: 'text_en' }));
    plan();
    await apply(planFile(), false, false);
    const { review } = reviewed(planFile());
    const { config } = await convert(review);
    const core = require('@researchdatabox/redbox-core');
    const fields = verifyConfig(core, review, config).solr.cores.default.schema['add-field'];
    assert.deepEqual(
      fields.find((f: any) => f.name === 'full_text'),
      { ...field, type: 'text_en' }
    );
    assert.deepEqual(fields[0], core.Config.solr.cores.default.schema['add-field'][0]);
    fs.writeFileSync(file('base/config/search.js'), schema({ ...field, name: 'legacy_custom' }));
    fs.writeFileSync(file('old/config/search.js'), schema({ name: 'redbox_acl2_view', type: 'text_en' }));
    plan();
    await assert.rejects(apply(planFile(), false, false), /BOOTSTRAP_REVIEW solr.schema/);
  });

  for (const numericFirst of [true, false]) {
    it('retains mixed positional patches with the numeric object ' + (numericFirst ? 'first' : 'last'), async () => {
      fs.copyFileSync(path.join(__dirname, '../resources/hook-migration/v4.6.1-jobs.js'), file('base/config/jobs.js'));
      fs.writeFileSync(file('base/config/login.js'), "exports.auth={default:{active:['local','aaf','oidc']}};");
      const patches = [
        "exports.agendaQueue={jobs:{2:{options:{concurrency:6}}}};exports.auth={default:{active:{2:'local'}}};",
        "exports.agendaQueue={jobs:[{options:{concurrency:4}}]};exports.auth={default:{active:['oidc']}};",
      ];
      if (!numericFirst) patches.reverse();
      patches.forEach((source, index) => fs.writeFileSync(file('old/config/layer-' + index + '.js'), source));
      plan();
      await apply(planFile(), false, false);
      const { review } = reviewed(planFile());
      const { config } = await convert(review);
      const core = require('@researchdatabox/redbox-core');
      const merged = verifyConfig(core, review, config);
      const expected = require('lodash').merge(
        require('lodash').cloneDeep(review.baseJobs),
        { 2: { options: { concurrency: 6 } } },
        [{ options: { concurrency: 4 } }]
      );
      assert.equal(expected.length, 7);
      for (const { name, ...definition } of expected)
        assert(require('lodash').isEqual(merged.agendaQueue.jobs[name], definition), name);
      assert.deepEqual(merged.brandingConfigurationDefaults.auth.active, ['oidc', 'aaf', 'local']);
      // A missing projected entry must fail even when the rest of the
      // registration is valid and core supplies the worker by name.
      const jobs = (config.agendaQueue as any).jobs;
      assert.deepEqual(
        jobs.map((job: any) => job.options.concurrency),
        [4, 6]
      );
      for (const index of [0, 1]) {
        const broken = structuredClone(config);
        (broken.agendaQueue as any).jobs.splice(index, 1);
        assert.throws(() => verifyConfig(core, review, broken), /CONFIG_PARITY agendaQueue.jobs/);
      }
    });
  }

  it('reports unresolved mixed indices after replay instead of throwing during discovery', () => {
    fs.writeFileSync(file('old/config/a.js'), 'exports.agendaQueue={jobs:[{options:{concurrency:4}}]};');
    fs.writeFileSync(file('old/config/b.js'), 'exports.agendaQueue={jobs:{2:{options:{concurrency:6}}}};');
    const { plan: missing } = planMigration({ ...options(), v4Base: undefined });
    assert(missing.findings.some(f => f.code === 'MISSING_V4_ARRAY_BASE' && f.subject === 'agendaQueue.jobs'));
    assert(plan().findings.some(f => f.code === 'MISSING_V4_DEFINITION' && f.subject === 'agendaQueue.jobs.2'));
  });

  it('resolves sparse and numeric worker patches by inherited name against all seven stock jobs', async () => {
    fs.copyFileSync(path.join(__dirname, '../resources/hook-migration/v4.6.1-jobs.js'), file('base/config/jobs.js'));
    const edit = "{schedule:{intervalOrSchedule:'1 day'}}";
    const core = require('@researchdatabox/redbox-core');
    const lodash = require('lodash');
    for (const patch of [
      "{'4':" + edit + '}',
      '{4:' + edit + '}',
      '[,,,,' + edit + ']',
      '[{},{},{},{},' + edit + ']',
    ]) {
      fs.writeFileSync(file('old/config/jobs.js'), 'exports.agendaQueue={jobs:' + patch + '};');
      plan();
      await apply(planFile(), false, false);
      const { review } = reviewed(planFile());
      const expected = lodash.merge(lodash.cloneDeep(review.baseJobs), {
        4: { schedule: { intervalOrSchedule: '1 day' } },
      });
      assert.equal(expected.length, 7);
      assert(lodash.isEqual((review.effective.agendaQueue as any).jobs, expected));
      const { config } = await convert(review);
      const workers = verifyConfig(core, review, config).agendaQueue.jobs;
      for (const { name, ...definition } of expected) assert(lodash.isEqual(workers[name], definition), name);
      assert(!Object.hasOwn(workers, '4'));
    }
  });

  it('preserves untouched array entries and nested values outside the queue', async () => {
    fs.writeFileSync(file('base/config/login.js'), "exports.auth={default:{active:['local','aaf','oidc']}};");
    for (const patch of ["{1:'local'}", "[,'local']"]) {
      fs.writeFileSync(file('old/config/login.js'), 'exports.auth={default:{active:' + patch + '}};');
      plan();
      await apply(planFile(), false, false);
      const { review } = reviewed(planFile());
      const { config } = await convert(review);
      const merged = verifyConfig(require('@researchdatabox/redbox-core'), review, config);
      assert.deepEqual(merged.brandingConfigurationDefaults.auth.active, ['local', 'local', 'oidc']);
    }
  });

  it('keeps unresolved expressions distinct from holes and requires a base for numeric stock overlays', () => {
    fs.writeFileSync(
      file('old/config/jobs.js'),
      "exports.agendaQueue={jobs:{4:{schedule:{intervalOrSchedule:'1 day'}}}};"
    );
    assert(
      planMigration({ ...options(), v4Base: undefined }).plan.findings.some(
        f => f.code === 'MISSING_V4_ARRAY_BASE' && f.subject === 'agendaQueue.jobs'
      )
    );
    fs.writeFileSync(file('old/config/jobs.js'), 'exports.agendaQueue={jobs:[,getJob()]};');
    assert.deepEqual(
      plan()
        .findings.filter(f => f.code === 'DYNAMIC_VALUE' && f.file === 'config/jobs.js')
        .map(f => f.subject),
      ['agendaQueue.jobs.1']
    );
  });

  it('rejects duplicate startup schedules after a positional worker rename', async () => {
    fs.copyFileSync(path.join(__dirname, '../resources/hook-migration/v4.6.1-jobs.js'), file('base/config/jobs.js'));
    const source = file('old/config/jobs.js');
    fs.writeFileSync(
      source,
      "exports.agendaQueue={jobs:[{},{},{},{},{name:'Campus-History',schedule:{intervalOrSchedule:'1 day'}}]};"
    );
    plan();
    await assert.rejects(
      apply(planFile(), false, false),
      /CORE_DEFAULT_REVIEW agendaQueue.jobs.MoveCompletedJobsToHistory/
    );
    const core = require('@researchdatabox/redbox-core');
    const startup = sinon.spy(core.AgendaQueueService.Services.AgendaQueue.prototype, 'runConfiguredStartupSchedules');
    fs.writeFileSync(source, "exports.agendaQueue={jobs:[{},{},{},{},{schedule:{intervalOrSchedule:'1 day'}}]};");
    plan();
    await apply(planFile(), false, false);
    const definitions = startup.firstCall.args[0];
    const history = definitions.filter((job: any) => job.fnName === 'agendaqueueservice.moveCompletedJobsToHistory');
    assert.equal(history.length, 1);
    assert.equal(history[0].schedule.intervalOrSchedule, '1 day');
  });

  it('rejects a schedule inherited by name when the v4 worker was unscheduled', async () => {
    fs.writeFileSync(
      file('base/config/jobs.js'),
      "exports.agendaQueue={jobs:[{name:'MoveCompletedJobsToHistory',fnName:'agendaqueueservice.moveCompletedJobsToHistory'}]};"
    );
    fs.writeFileSync(file('old/config/jobs.js'), 'exports.agendaQueue={jobs:[{options:{concurrency:2}}]};');
    plan();
    await assert.rejects(apply(planFile(), false, false), /JOB_SCHEDULE_REVIEW/);
  });

  it('blocks legacy operational settings shadowed by branded AppConfig readers', async () => {
    fs.writeFileSync(
      file('old/config/raid.js'),
      "exports.raid={basePath:'https://api.raid.org.au',retryJobSchedule:'in 1 hour',saveBodyInMeta:false};"
    );
    plan();
    await assert.rejects(apply(planFile(), false, false), /APPCONFIG_REVIEW raid/);
    assert(!fs.existsSync(file('review/manifest.json')));
    fs.unlinkSync(file('old/config/raid.js'));
    const core = require('@researchdatabox/redbox-core');
    const review = planMigration(options());
    for (const key of [
      'datacite',
      'figshareAPI',
      'figshareAPIEnv',
      'figshareReDBoxFORMapping',
      'oni',
      'webAnalytics',
      'authorizedDomainsEmails',
    ]) {
      assert.throws(
        () => verifyConfig(core, { ...review, owned: { [key]: { enabled: true } } }, {}),
        /APPCONFIG_REVIEW/
      );
    }
  });

  it('resolves explicit branded RAiD settings with the runtime service', async () => {
    fs.writeFileSync(
      file('old/config/publishing.js'),
      "exports.brandingConfigurationDefaults={raidPublishing:{connection:{baseUrl:'https://api.raid.org.au'},durableRetry:{schedule:'in 1 hour'},saveBodyInMeta:false}};"
    );
    const core = require('@researchdatabox/redbox-core');
    const resolve = sinon.spy(core.RaidService.Services.Raid.prototype, 'resolveConfig');
    plan();
    await apply(planFile(), false, false);
    const resolved = resolve.firstCall.returnValue.config;
    assert.equal(resolved.connection.baseUrl, 'https://api.raid.org.au');
    assert.equal(resolved.durableRetry.schedule, 'in 1 hour');
    assert.equal(resolved.saveBodyInMeta, false);
  });

  it('resolves positional concurrency patches and blocks restored names after a rename', async () => {
    const job = {
      name: 'SolrSearchService-CreateOrUpdateIndex',
      fnName: 'solrsearchservice.solrAddOrUpdate',
      options: { lockLifetime: 3000 },
    };
    fs.writeFileSync(file('base/config/queue.js'), 'exports.agendaQueue=' + JSON.stringify({ jobs: [job] }) + ';');
    const core = require('@researchdatabox/redbox-core');
    const define = sinon.spy(core.AgendaQueueService.Services.AgendaQueue.prototype, 'defineJobs');
    for (const name of [undefined, 'Client-IndexRecord']) {
      const patch = {
        agendaQueue: { jobs: [{ name, options: { concurrency: 3 } }] },
        solr: { createOrUpdateJobName: name ?? job.name },
      };
      fs.writeFileSync(file('old/config/queue.js'), 'module.exports=' + JSON.stringify(patch) + ';');
      plan();
      if (name) {
        await assert.rejects(
          apply(planFile(), false, false),
          /CORE_DEFAULT_REVIEW agendaQueue.jobs.SolrSearchService-CreateOrUpdateIndex/
        );
        continue;
      }
      await apply(planFile(), false, false);
      const { review } = reviewed(planFile());
      const { config } = await convert(review);
      const merged = verifyConfig(core, review, config);
      const worker = merged.agendaQueue.jobs[name ?? job.name];
      assert.equal(worker.fnName, job.fnName);
      assert.equal(worker.options.lockLifetime, 3000);
      assert.equal(worker.options.concurrency, 3);
      assert(define.called);
    }
  });

  it('reconstructs context variable sources and relocates auth array replacement', async () => {
    fs.writeFileSync(
      file('base/config/site.js'),
      "exports.record={customFields:{'@user_name':{source:'request',type:'user',field:'name'}}};exports.auth={default:{active:['local','aaf']}};"
    );
    fs.writeFileSync(
      file('old/config/site.js'),
      "exports.record={customFields:{'@user_name':{field:'username'}}};exports.auth={_dontMerge:['active'],default:{active:['oidc']}};"
    );
    plan();
    await apply(planFile(), false, false);
    const { review } = reviewed(planFile());
    const { config } = await convert(review);
    const merged = verifyConfig(require('@researchdatabox/redbox-core'), review, config);
    assert.deepEqual(merged.record.contextVariables['@user_name'], {
      source: 'request',
      type: 'user',
      field: 'username',
    });
    assert.deepEqual(merged.brandingConfigurationDefaults.auth.active, ['oidc']);
  });

  it('emits only hook-owned settings across namespaces and keeps the v5 Solr schema intact', async () => {
    const solr = { cores: { default: { options: { host: 'search.institution.edu.au' } } } };
    fs.writeFileSync(
      file('base/config/site.js'),
      `exports.solr={cores:{default:{options:{port:'8999'},
      schema:{'add-field':[{name:'legacy',type:'string',indexed:true,stored:true,multiValued:false}]}}}};
      exports.auth={default:{local:{postLoginRedir:'stock'}}};
      exports.appmode={legacy:true};`
    );
    fs.writeFileSync(
      file('old/config/site.js'),
      'exports.solr=' + JSON.stringify(solr) + ";exports.auth={loginPath:'site/login'};"
    );
    const result = plan();
    assert(
      !result.operations.some(op => op.file === 'src/config/brandingConfigurationDefaults.ts' && op.action === 'create')
    );
    await apply(planFile(), false, false);
    const { review } = reviewed(planFile());
    const { config } = await convert(review);
    assert.deepEqual(config.solr, solr);
    assert.deepEqual(config.auth, { loginPath: 'site/login' });
    assert(!Object.hasOwn(config.appmode as object, 'legacy'));
    const core = require('@researchdatabox/redbox-core');
    const merged = verifyConfig(core, review, config);
    assert.deepEqual(merged.solr.cores.default.schema, core.Config.solr.cores.default.schema);
    for (const key of ['add-field', 'add-dynamic-field', 'add-field-type']) {
      const entry = { name: 'duplicate', type: 'string' };
      const schema = { [key]: [entry, entry] };
      assert.throws(
        () => verifyConfig(core, review, { solr: { cores: { default: { schema } } } }),
        /SOLR_SCHEMA_REVIEW/
      );
    }
  });

  it('retains enabled form contexts and checks every stage using the records service', async () => {
    const contexts = {
      draft: { title: 'urn:title' },
      review: { description: 'urn:description' },
      other: { legacy: 'urn:unused' },
    };
    const source = file('base/config/jsonld.js');
    fs.writeFileSync(source, 'exports.jsonld=' + JSON.stringify({ addJsonLdContext: true, contexts }) + ';');
    plan();
    await apply(planFile(), false, false);
    const core = require('@researchdatabox/redbox-core');
    const { review } = reviewed(planFile());
    const { config, emitted } = await convert(review);
    const merged = verifyConfig(core, review, config);
    assert.deepEqual(merged.jsonld.contexts, { draft: contexts.draft, review: contexts.review });
    const read = sinon.spy(core.RecordsService.Services.Records.prototype, 'transitionWorkflowStepMetadata');
    await verifyBootstrap(core, review, config, merged, emitted);
    assert.deepEqual(
      read.getCalls().map(call => call.args[0].metadata['@context']),
      [contexts.draft, contexts.review]
    );
    delete merged.jsonld.contexts.review;
    await assert.rejects(verifyBootstrap(core, review, config, merged, emitted), /BOOTSTRAP_REVIEW jsonld rdmp.review/);
    fs.writeFileSync(source, 'exports.jsonld=' + JSON.stringify({ addJsonLdContext: false, contexts }) + ';');
    plan();
    await apply(planFile(), false, false);
    assert.deepEqual((await convert(reviewed(planFile()).review)).config.jsonld, { addJsonLdContext: false });
  });

  it('links inherited admin dashboards and stage-specific dashboard defaults to their record type', async () => {
    fs.writeFileSync(
      file('base/config/admin.js'),
      `exports.adminDashboard={rdmp:{titleKey:'site-title'},unused:{titleKey:'unused'}};
      exports.brandingConfigurationDefaults={dashboardTableConfig:{recordTypes:{rdmp:{steps:{review:{dashboardType:'local'}}}}}};
      exports.dashboardtype={local:{formatRules:{filterBy:{},filterWorkflowStepsBy:[]},tableConfig:{}}};`
    );
    plan();
    await apply(planFile(), false, false);
    const { review } = reviewed(planFile());
    const { config, emitted } = await convert(review);
    const core = require('@researchdatabox/redbox-core');
    const merged = verifyConfig(core, review, config);
    assert.deepEqual(config.adminDashboard, { rdmp: { titleKey: 'site-title' } });
    assert.equal(
      merged.brandingConfigurationDefaults.dashboardTableConfig.recordTypes.rdmp.steps.review.dashboardType,
      'local'
    );
    assert(merged.dashboardtype.local);
    await assert.rejects(
      verifyBootstrap(core, review, config, { ...merged, adminDashboard: {} }, emitted),
      /BOOTSTRAP_REVIEW adminDashboard/
    );
  });

  it('accepts consumed form merge directives and blocks unresolved markers or unsupported defaults', async () => {
    const source = file('old/config/form.js');
    const original = fs.readFileSync(source, 'utf8');
    fs.writeFileSync(
      file('base/config/form.js'),
      "exports.form={forms:{review:{messages:{saveSuccess:['Old saved message']},fields:[]}}};"
    );
    const patch = (directive: string) =>
      fs.writeFileSync(source, original.replace('exports.form = {', 'exports.form = { ' + directive + ','));
    for (const directive of ["_dontMerge:['review']", "_dontMerge:'review'", "_delete:['forms.review.messages']"]) {
      patch(directive);
      assert(!plan().findings.some(f => f.code === 'FORM_DEFAULTS_REVIEW'));
      await apply(planFile(), false, false);
      assert(!fs.readFileSync(file('new/src/form-config/review.ts'), 'utf8').includes('Old saved message'));
    }
    // v4 consumes only the first _dontMerge owner in each export.
    patch("_dontMerge:['review']");
    fs.writeFileSync(
      source,
      "exports.appmode={_dontMerge:['custom'],custom:true};\n" + fs.readFileSync(source, 'utf8')
    );
    assert(plan().findings.some(f => f.code === 'FORM_DEFAULTS_REVIEW'));
    await assert.rejects(apply(planFile(), false, false), /FORM_DEFAULTS_REVIEW/);
    for (const directive of [
      "defaultForm:'draft'",
      "_dontMerge:['absent']",
      "_delete:'forms.review.messages'",
      "_delete:['forms.__proto__']",
    ]) {
      patch(directive);
      assert(
        plan().findings.some(f => f.code === 'FORM_DEFAULTS_REVIEW'),
        directive
      );
      await assert.rejects(apply(planFile(), false, false), /FORM_DEFAULTS_REVIEW/);
    }
  });

  it('preserves inherited standard dashboard filters on every migrated stage and verifies fallback use', async () => {
    const filters = [
      { filterType: 'text', filterFields: [{ name: 'Contributor', path: 'metadata.contributor_ci.text_full_name' }] },
    ];
    const dashboard = {
      standard: {
        formatRules: {
          filterBy: {},
          filterWorkflowStepsBy: [],
          queryFilters: { rdmp: filters, party: filters },
          hideWorkflowStepTitleForRecordType: ['party'],
        },
      },
    };
    fs.writeFileSync(file('base/config/dashboard.js'), 'exports.dashboardtype=' + JSON.stringify(dashboard) + ';');
    plan();
    await apply(planFile(), false, false);
    const { review } = reviewed(planFile());
    const { config, emitted } = await convert(review);
    const core = require('@researchdatabox/redbox-core');
    const merged = verifyConfig(core, review, config);
    const actual = core.convertLegacyDashboardConfiguration({
      recordTypes: [{ name: 'rdmp', steps: [{ name: 'draft' }, { name: 'review' }] }],
      dashboardTypes: [{ name: 'standard', ...merged.dashboardtype.standard }],
      views: {},
      overrides: null,
    });
    assert.equal(actual.targets.length, 2);
    for (const stage of ['draft', 'review'])
      assert.deepEqual(actual.data.workflows.rdmp[stage].tableConfig.formatRules.queryFilters.rdmp, filters);
    assert.deepEqual(Object.keys(merged.recordtype), ['rdmp']);
    const { dashboardtype, ...missing } = config;
    await assert.rejects(
      verifyBootstrap(core, review, missing, { ...merged, dashboardtype: {} }, emitted),
      /BOOTSTRAP_REVIEW dashboard targets/
    );
  });

  it('scopes dynamic builder and invalid provider findings to the inherited entry', async () => {
    fs.writeFileSync(
      file('base/config/vocab.js'),
      "const params=new URLSearchParams();params.set('rows',process.env.ROWS);module.exports.vocab={external:{'geo.names':{method:'get',url:`https://example.org/?${params.toString()}`}},queries:{bad:{querySource:'solr'}}};"
    );
    const fileName = file('old/config/places.js');
    fs.writeFileSync(
      fileName,
      "exports.vocab={external:{places:{method:'get',url:'https://example.org/?q=${query}'}}};"
    );
    const result = plan();
    for (const code of ['DYNAMIC_WRITE', 'DYNAMIC_VALUE', 'MISSING_V4_DEFINITION'])
      assert(
        result.findings.some(f => f.code === code && f.informational && f.scope?.[2] === 'geo.names'),
        code
      );
    await apply(planFile(), false, false);
    assert.deepEqual(Object.keys(((await convert(reviewed(planFile()).review)).config.vocab as any).external), [
      'places',
    ]);
    fs.writeFileSync(fileName, "exports.vocab={external:{'geo.names':{method:'get'}}};");
    plan();
    await assert.rejects(apply(planFile(), false, false), /DYNAMIC_WRITE|DYNAMIC_VALUE/);
  });

  it('publishes session settings over the disabled core default using the generated shim fallback', async () => {
    inheritWorkflow();
    fs.writeFileSync(file('old/config/site.js'), 'exports.session={cookie:{maxAge:3600000}};');
    plan();
    const { review } = reviewed(planFile());
    const { config } = await convert(review);
    const core = require('@researchdatabox/redbox-core');
    assert.equal(core.Config.session, false);
    assert.deepEqual(verifyConfig(core, review, config).session, { cookie: { maxAge: 3600000 } });
    await apply(planFile(), false, false);
    assert.match(fs.readFileSync(file('new/src/config/session.ts'), 'utf8'), /3600000/);
  });

  it('checks replayed HTTP middleware order with the Sails configurator before publication', async () => {
    inheritWorkflow();
    fs.copyFileSync(path.join(__dirname, '../resources/hook-migration/v4.6.1-http.js'), file('base/config/http.js'));
    const source = file('old/config/site.js');
    fs.writeFileSync(source, "exports.http={middleware:{order:['redirectNoCacheHeaders','cacheControl']}};");
    plan();
    await assert.rejects(apply(planFile(), false, false), /HTTP_CONFIG_REVIEW http.middleware.order/);
    assert(!fs.existsSync(file('review/manifest.json')));
    const core = require('@researchdatabox/redbox-core');
    const order = [...core.Config.http.middleware.order, '404', '500'];
    fs.writeFileSync(source, 'exports.http=' + JSON.stringify({ middleware: { order } }) + ';');
    plan();
    const { review } = reviewed(planFile());
    const { config } = await convert(review);
    assert.deepEqual(verifyConfig(core, review, config).http.middleware.order, order);
    const unknown = { http: { middleware: { order: [...order, 'unknownMiddleware'] } } };
    assert.throws(() => verifyConfig(core, review, unknown), /HTTP_CONFIG_REVIEW/);
    await apply(planFile(), false, false);
  });

  for (const [key, setting, value] of [
    ['http', 'trustProxy', true], ['http', 'rootContext', '/site'],
    ['log', 'inspect', true], ['log', 'level', 'warn'],
  ] as const) {
    it('isolates stock runtime diagnostics from ' + key + '.' + setting, async () => {
      inheritWorkflow();
      fs.copyFileSync(path.join(__dirname, '../resources/hook-migration/v4.6.1-' + key + '.js'), file('base/config/' + key + '.js'));
      fs.writeFileSync(file('old/config/site.js'), 'exports.' + key + '=' + JSON.stringify({ [setting]: value }) + ';');
      const findings = plan().findings.filter(f => f.file === 'base/config/' + key + '.js');
      assert(findings.some(f => f.code === (key === 'http' ? 'MISSING_V4_DEPENDENCY' : 'DYNAMIC_V4_DEPENDENCY')));
      assert(findings.some(f => f.code === 'DYNAMIC_WRITE'));
      assert.deepEqual(findings.filter(f => !f.informational), []);
      await apply(planFile(), false, false);
      assert(fs.readFileSync(file('new/src/config/' + key + '.ts'), 'utf8').includes(setting));
    });
  }

  it('follows snapshot imports only for settings that consume them', () => {
    fs.mkdirSync(file('base/form-config'), { recursive: true });
    fs.writeFileSync(file('base/form-config/helper.js'), 'exports.run=function(){return sails.config.missing.value};');
    fs.writeFileSync(file('base/config/http.js'), "exports.http={middleware:require('../form-config/helper'),rootContext:''};");
    for (const selected of [false, true]) {
      fs.writeFileSync(file('old/config/site.js'), selected ? 'exports.http={middleware:{run:true}};' : 'exports.http={trustProxy:true};');
      const missing = plan().findings.find(f => f.file === 'base/form-config/helper.js' && f.code === 'MISSING_V4_DEPENDENCY');
      assert(missing);
      assert.equal(!!missing.informational, !selected);
    }
  });

  it('blocks shared helper dependencies on overlapping snapshot paths', () => {
    fs.writeFileSync(file('base/config/http.js'), `
      function helper() { return sails.config.missing.value; }
      exports.http={other:helper,middleware:{custom:helper}};
    `);
    for (const patch of ['{middleware:false}', '{middleware:{custom:true}}', '{middleware:{custom:{flag:true}}}']) {
      fs.writeFileSync(file('old/config/site.js'), 'exports.http=' + patch + ';');
      const missing = plan().findings.filter(f => f.code === 'MISSING_V4_DEPENDENCY');
      assert(missing.some(f => f.informational && f.scope?.[1] === 'other'));
      assert(missing.some(f => !f.informational && f.scope?.[1] === 'middleware'), patch);
    }
  });

  it('publishes session and email settings independently of dynamic snapshot credentials', async () => {
    fs.writeFileSync(file('base/config/redboxSession.js'),
      'exports.redboxSession={secret:process.env.SECRET,adapter:adapter(),mongoUrl:process.env.MONGO,cookie:{maxAge:1}};');
    fs.writeFileSync(file('base/config/emailnotification.js'),
      'exports.emailnotification={settings:{serverOptions:{auth:{user:process.env.USER,pass:process.env.PASS}}}};');
    fs.writeFileSync(file('old/config/site.js'),
      "exports.redboxSession={cookie:{maxAge:7200}};exports.emailnotification={settings:{from:'site@example.org'}};");
    const dynamic = plan().findings.filter(f => f.code === 'DYNAMIC_VALUE');
    assert.equal(dynamic.length, 5);
    assert(dynamic.every(f => f.informational));
    await apply(planFile(), false, false);
    for (const [key, value] of [['redboxSession', '7200'], ['emailnotification', 'site@example.org']]) {
      const output = fs.readFileSync(file('new/src/config/' + key + '.ts'), 'utf8');
      assert(output.includes(value));
      assert.doesNotMatch(output, /secret|adapter|mongoUrl|serverOptions/);
    }
  });

  it('blocks dynamic snapshot values overlapping a session deletion at any depth', () => {
    fs.writeFileSync(file('old/config/site.js'), "exports.redboxSession={_delete:['cookie.maxAge']};");
    for (const cookie of ['resolve()', '{maxAge:resolve()}', '{maxAge:{nested:resolve()}}']) {
      fs.writeFileSync(file('base/config/redboxSession.js'), 'exports.redboxSession={cookie:' + cookie + '};');
      assert(plan().findings.some(f => f.code === 'DYNAMIC_VALUE' && !f.informational), cookie);
    }
  });

  it('keeps a dynamic sibling informational when patching a different named query in the same file', async () => {
    fs.writeFileSync(
      file('base/config/shared.js'),
      "exports.namedQuery={other:{collectionName:resolveCollection()},local:{collectionName:'record',brandIdFieldPath:'metaMetadata.brandId',mongoQuery:{},queryParams:[],resultObjectMapping:{title:'record.metadata.title'}}};"
    );
    fs.writeFileSync(
      file('old/config/query.js'),
      "exports.namedQuery={local:{resultObjectMapping:{title:'<%= record.metadata.title %>'}}};"
    );
    const result = plan();
    assert(result.findings.some(f => f.informational && f.code === 'DYNAMIC_VALUE' && f.scope?.[1] === 'other'));
    assert(!result.configRegistrations.find(entry => entry.id === 'local')!.reasons.includes('DYNAMIC_VALUE'));
    await apply(planFile(), false, false);
    assert(!fs.readFileSync(file('new/src/config/namedQuery.ts'), 'utf8').includes('other'));
  });

  it('follows dashboard query filters to the inherited type, workflow and both forms', async () => {
    for (const name of ['rdmp-recordtype', 'rdmp-workflow', 'form'])
      fs.renameSync(file('old/config/' + name + '.js'), file('base/config/' + name + '.js'));
    fs.renameSync(file('old/legacy-form-config'), file('base/form-config'));
    const forms = file('base/config/form.js');
    fs.writeFileSync(forms, fs.readFileSync(forms, 'utf8').replace('legacy-form-config', 'form-config'));
    fs.writeFileSync(
      file('base/config/dashboard.js'),
      "exports.dashboardtype={standard:{formatRules:{filterBy:{},filterWorkflowStepsBy:[],queryFilters:{rdmp:[{filterType:'text',filterFields:[{name:'Title',path:'metadata.title'}]}]}}}};"
    );
    fs.writeFileSync(
      file('old/config/dashboard.js'),
      "exports.dashboardtype={standard:{formatRules:{queryFilters:{rdmp:[{filterFields:[{name:'Plan title'}]}]}}}};"
    );
    const result = plan();
    assert.deepEqual(result.registrations.map(r => r.id).sort(), ['draft', 'review']);
    await apply(planFile(), false, false);
    const { config } = await convert(reviewed(planFile()).review);
    const core = require('@researchdatabox/redbox-core');
    const merged = verifyConfig(core, reviewed(planFile()).review, config);
    const actual = core.convertLegacyDashboardConfiguration({
      recordTypes: Object.keys(merged.recordtype).map(name => ({
        name,
        steps: Object.keys(merged.workflow[name]).map(name => ({ name })),
      })),
      dashboardTypes: [{ name: 'standard', ...merged.dashboardtype.standard }],
      views: {},
      overrides: null,
    });
    assert.equal(actual.targets.length, 2);
    assert(JSON.stringify(actual.data).includes('Plan title'));
  });

  it('retains reverse workspace dependencies by persisted name and verifies the list service', async () => {
    fs.writeFileSync(
      file('base/config/workspace.js'),
      "exports.workspacetype={local:{name:'rdmp',label:'Site',subtitle:'Plans',description:'Data',logo:'logo.png'}};"
    );
    const core = require('@researchdatabox/redbox-core');
    const service = core.WorkspaceTypesService.Services.WorkspaceTypes.prototype;
    const list = sinon.spy(service, 'get');
    plan();
    await apply(planFile(), false, false);
    assert(list.called);
    assert.match(fs.readFileSync(file('new/src/config/workspacetype.ts'), 'utf8'), /"label": "Site"/);
    list.restore();
    sinon.stub(service, 'get').returns(require('rxjs').of([]));
    await assert.rejects(convert(reviewed(planFile()).review), /BOOTSTRAP_REVIEW workspacetype/);
  });

  it('excludes untouched sibling credentials but rejects inherited secrets in emitted entries', async () => {
    fs.writeFileSync(
      file('base/config/auth.js'),
      "exports.auth={default:{local:{default:{adminPw:'sensitive-value'}}}};"
    );
    fs.writeFileSync(file('old/config/auth.js'), "exports.auth={default:{local:{postLoginRedir:'portal/home'}}};");
    plan();
    await apply(planFile(), false, false);
    const source = fs.readFileSync(file('new/src/config/brandingConfigurationDefaults.ts'), 'utf8');
    assert.match(source, /portal\/home/);
    assert(!source.includes('sensitive-value'));
    fs.writeFileSync(
      file('base/config/worker.js'),
      "exports.agendaQueue={jobs:[{name:'site',fnName:'solrsearchservice.solrAddOrUpdate',options:{password:'sensitive-value'}}]};"
    );
    fs.writeFileSync(file('old/config/worker.js'), 'exports.agendaQueue={jobs:[{options:{concurrency:2}}]};');
    plan();
    await assert.rejects(apply(planFile(), false, false), /UNSAFE_CONFIGURATION|SECRET_REVIEW/);
    assert(!fs.existsSync(file('new/src/config/agendaQueue.ts')));
  });

  it('retains the workspace type, starting workflow and replaced form through the core service', async () => {
    for (const name of ['rdmp-recordtype', 'rdmp-workflow'])
      fs.renameSync(file('old/config/' + name + '.js'), file('base/config/' + name + '.js'));
    fs.writeFileSync(
      file('base/config/workspace.js'),
      "exports.workspacetype={site:{name:'rdmp',label:'Plan',subtitle:'Plans',description:'Data',logo:'logo.png'}};exports.form={forms:{draft:{fields:[]}}};"
    );
    fs.writeFileSync(file('old/config/workspace.js'), "exports.workspacetype={site:{label:'Site'}};");
    const service = require('@researchdatabox/redbox-core').FormsService.Services.Forms.prototype;
    const read = sinon.spy(service, 'getFormByStartingWorkflowStep');
    const result = plan();
    for (const registry of ['recordtype', 'workflow'])
      assert(result.operations.some(op => op.file === 'src/config/' + registry + '.ts' && op.action === 'create'));
    await apply(planFile(), false, false);
    assert.equal(read.firstCall.args[1], 'rdmp');
    read.restore();
    sinon.stub(service, 'getFormByStartingWorkflowStep').returns(require('rxjs').of(null));
    await assert.rejects(convert(reviewed(planFile()).review), /BOOTSTRAP_REVIEW starting form rdmp/);
  });

  it('keeps unrelated snapshot diagnostics informational and still blocks missing dependencies', async () => {
    fs.unlinkSync(file('old/legacy-form-config/title.js'));
    for (const name of ['rdmp-recordtype', 'rdmp-workflow', 'form', 'settings'])
      fs.unlinkSync(file('old/config/' + name + '.js'));
    fs.writeFileSync(
      file('base/config/stock.js'),
      "exports.namedQuery={listRDMPRecords:{collectionName:'record'}};exports.vocab={queries:{bad:{}}};exports.auth={password:'sample'};exports.form={forms:{unused:{fields:[]}}};exports.workflow={unused:{}};"
    );
    fs.writeFileSync(
      file('base/config/queue.js'),
      "exports.agendaQueue={jobs:[{name:'site',fnName:'solrsearchservice.solrAddOrUpdate'}]};"
    );
    const source = file('old/config/site.js');
    for (const [code, scoped] of [
      ['exports.record={maxUploadSize:2097152};', false],
      ['exports.agendaQueue={jobs:[{options:{concurrency:4}}]};', true],
    ] as const) {
      fs.writeFileSync(source, code);
      const result = plan();
      assert(result.findings.some(f => f.informational && f.code === 'SECRET_REVIEW'));
      assert.equal(result.registrations.length, 0);
      assert(!result.operations.some(op => op.action === 'conflict'));
      await apply(planFile(), scoped, false);
    }
    fs.writeFileSync(
      source,
      "exports.workspacetype={site:{name:'missing',label:'Site',subtitle:'S',description:'Data',logo:'logo.png'}};"
    );
    plan();
    await assert.rejects(apply(planFile(), true, false), /MISSING_V4_RECORDTYPE|MISSING_V4_WORKFLOW/);
  });

  it('preserves omitted Solr field flags on additions and checks explicit flags and type', async () => {
    const core = require('@researchdatabox/redbox-core');
    const stock = core.Config.solr.cores.default.schema;
    const schema = (entries: object) =>
      'exports.solr=' + JSON.stringify({ cores: { default: { schema: entries } } }) + ';';
    const field = { name: 'campus_id', type: 'string' };
    const dynamic = { name: 'campus_*', type: 'string', stored: false };
    fs.writeFileSync(file('base/config/search.js'), schema({
      'add-field': [stock['add-field'].find((f: any) => f.name === 'full_text')],
      'add-dynamic-field': [stock['add-dynamic-field'][0]],
    }));
    const source = file('old/config/search.js');
    fs.writeFileSync(source, schema({ 'add-field': { 1: field }, 'add-dynamic-field': { 1: dynamic } }));
    plan();
    await apply(planFile(), false, false);
    const { review } = reviewed(planFile());
    const { config } = await convert(review);
    const merged = verifyConfig(core, review, config).solr.cores.default.schema;
    assert.deepEqual(merged['add-field'], [...stock['add-field'], field]);
    assert.deepEqual(merged['add-dynamic-field'], [...stock['add-dynamic-field'], dynamic]);
    for (const invalid of [{ name: 'campus_id' }, { ...field, indexed: 'yes' }, { ...field, stored: null }]) {
      fs.writeFileSync(source, schema({ 'add-field': { 1: invalid } }));
      plan();
      await assert.rejects(apply(planFile(), false, false), /MISSING_V4_DEFINITION/);
    }
  });

  it('blocks positional schema edits that leave a superseded v4 identity in v5 stock', async () => {
    for (const [key, original, patch] of [
      ['add-copy-field', { source: '*', dest: 'full_text' }, [{ source: 'title' }]],
      ['add-copy-field', { source: '*', dest: 'full_text' }, [{ dest: 'text_title' }]],
      ['add-field', { name: 'full_text', type: 'text_general', indexed: true, stored: false, multiValued: true }, [{ name: 'site_text' }]],
      ['add-dynamic-field', { name: 'date_*', type: 'pdate', indexed: true, stored: true }, [{ name: 'campus_date_*' }]],
    ] as const) {
      const schema = (entries: object) =>
        'exports.solr=' + JSON.stringify({ cores: { default: { schema: { [key]: entries } } } }) + ';';
      fs.writeFileSync(file('base/config/search.js'), schema([original]));
      fs.writeFileSync(file('old/config/search.js'), schema(patch));
      plan();
      await assert.rejects(apply(planFile(), false, false), /SOLR_SCHEMA_REVIEW/);
      assert(!fs.existsSync(file('new/src/config/solr.ts')));
    }
  });

  it('blocks schema sections and rules omitted by the v5 Solr request builder', async () => {
    const core = require('@researchdatabox/redbox-core');
    const source = file('old/config/search.js');
    const schema = {
      'add-field-type': [{ name: 'title_sort_type', class: 'solr.TextField' }],
      'add-field': [{ name: 'title_sort', type: 'title_sort_type' }],
    };
    const solr = { cores: { publications: { schema } } };
    fs.writeFileSync(source, 'exports.solr=' + JSON.stringify(solr) + ';');
    plan();
    const { review } = reviewed(planFile());
    assert.throws(() => verifyConfig(core, review, { solr }), /SOLR_SCHEMA_REVIEW publications.add-field-type/);
    await assert.rejects(apply(planFile(), false, false), /SOLR_SCHEMA_REVIEW.*add-field-type/);
    assert(!fs.existsSync(file('new/src/config/solr.ts')));

    fs.writeFileSync(source, "exports.solr={cores:{default:{options:{host:'search'}}}};");
    plan();
    const control = reviewed(planFile()).review;
    const service = core.SolrSearchService.Services.SolrSearchService.prototype;
    const build = service.getMissingSchemaDefinitions;
    const stub = sinon.stub(service, 'getMissingSchemaDefinitions');
    for (const key of ['add-field', 'add-dynamic-field', 'add-copy-field']) {
      stub.callsFake(function (this: unknown, ...args: unknown[]) {
        const request = build.apply(this, args);
        request[key].shift();
        return request;
      });
      assert.throws(() => verifyConfig(core, control, { solr: control.owned.solr }), new RegExp('SOLR_SCHEMA_REVIEW default.' + key));
    }
  });

  it('projects lossless Solr list replacements and normalizes quoted flags without changing defaults', async () => {
    const core = require('@researchdatabox/redbox-core');
    const stock = core.Config.solr.cores.default.schema;
    const field = stock['add-field'].find((f: any) => f.name === 'full_text');
    const copy = stock['add-copy-field'][0];
    const extra = { name: 'campus_id', type: 'string', stored: 'true', indexed: 'false', default: 'false' };
    const rule = { source: 'campus_id', dest: ['text_title', 'full_text'], maxChars: 64 };
    const schema = (fields: object[], copies: object[], replace = true) =>
      'exports.solr=' + JSON.stringify({
        _dontMerge: replace ? ['add-field', 'add-copy-field'] : undefined,
        cores: { default: { schema: { 'add-field': fields, 'add-copy-field': copies } } },
      }) + ';';
    const source = file('old/config/search.js');
    fs.writeFileSync(file('base/config/search.js'), schema([field], [copy], false));
    fs.writeFileSync(source, schema([extra, { ...field, indexed: 'true' }], [rule, copy]));
    plan();
    await apply(planFile(), false, false);
    const { review } = reviewed(planFile());
    const { config } = await convert(review);
    const merged = verifyConfig(core, review, config).solr.cores.default.schema;
    assert.deepEqual(merged['add-field'], [...stock['add-field'], { ...extra, stored: true, indexed: false }]);
    assert.deepEqual(merged['add-copy-field'], [...stock['add-copy-field'], ...rule.dest.map(dest => ({ ...rule, dest }))]);
    for (const invalid of [
      schema([extra], [copy, rule]),
      schema([field, extra], [rule]),
      schema([{ ...field, stored: true }, extra], [copy, rule]),
      schema([field, extra], [{ ...copy, maxChars: 8 }, rule]),
    ]) {
      fs.writeFileSync(source, invalid);
      plan();
      await assert.rejects(apply(planFile(), false, false), /SOLR_SCHEMA_REVIEW/);
    }
  });

  it('expands Solr copy destinations after replay and verifies each rule and ACL boundary', async () => {
    const core = require('@researchdatabox/redbox-core');
    const stock = core.Config.solr.cores.default.schema['add-copy-field'];
    const schema = (entries: object) =>
      'exports.solr=' + JSON.stringify({ cores: { default: { schema: { 'add-copy-field': entries } } } }) + ';';
    const source = file('old/config/search.js');
    const rule = { source: 'project_title', dest: ['project_title_sort', 'project_title_facet'], maxChars: 64 };
    fs.writeFileSync(file('base/config/search.js'), schema([{ ...stock[0], dest: [stock[0].dest] }]));
    fs.writeFileSync(source, schema({ 1: rule }));
    plan();
    await apply(planFile(), false, false);
    const { review } = reviewed(planFile());
    const { config } = await convert(review);
    const merged = verifyConfig(core, review, config).solr.cores.default.schema;
    assert.deepEqual(merged['add-copy-field'], [...stock, ...rule.dest.map(dest => ({ ...rule, dest }))]);
    const edited = structuredClone(config) as any;
    edited.solr.cores.default.schema['add-copy-field'].pop();
    assert.throws(() => verifyConfig(core, review, edited), /CONFIG_PARITY/);
    for (const [patch, error] of [
      [{ dest: [] }, /MISSING_V4_DEFINITION/],
      [{ dest: ['ok', ' '] }, /MISSING_V4_DEFINITION/],
      [{ source: ['project_title'] }, /MISSING_V4_DEFINITION/],
      [{ dest: ['ok', 'ok'] }, /SOLR_SCHEMA_REVIEW/],
      [{ dest: ['ok', 'redbox_acl2_view'] }, /BOOTSTRAP_REVIEW solr.schema/],
    ] as const) {
      fs.writeFileSync(source, schema({ 1: { ...rule, ...patch } }));
      plan();
      await assert.rejects(apply(planFile(), false, false), error);
    }
  });

  it('matches copy fields by source and destination, preserving v5 entries and rejecting ACL writes', async () => {
    const core = require('@researchdatabox/redbox-core');
    const stock = core.Config.solr.cores.default.schema['add-copy-field'];
    const schema = (entries: object[]) =>
      'exports.solr=' + JSON.stringify({ cores: { default: { schema: { 'add-copy-field': entries } } } }) + ';';
    fs.writeFileSync(file('base/config/search.js'), schema([stock[1], stock[0]]));
    const source = file('old/config/search.js');
    const extra = { source: 'grant_number_name', dest: 'text_title' };
    fs.writeFileSync(source, schema([{}, {}, extra]));
    plan();
    await apply(planFile(), false, false);
    const { review } = reviewed(planFile());
    const { config } = await convert(review);
    const merged = verifyConfig(core, review, config);
    assert.deepEqual(merged.solr.cores.default.schema['add-copy-field'], [...stock, extra]);
    fs.writeFileSync(source, schema([{}, {}, { ...extra, dest: 'redbox_acl2_view' }]));
    plan();
    await assert.rejects(apply(planFile(), false, false), /BOOTSTRAP_REVIEW solr.schema/);
  });

  for (const [patch, inherited] of [
    [{ logoName: 'blank.png' }, { imageType: 'image/png' }],
    [{ imageType: 'image/x-png' }, { logoName: 'logo.png' }],
    [{ faviconName: 'site.ico' }, { faviconType: 'image/x-icon' }],
    [{ faviconType: 'image/vnd.microsoft.icon' }, { faviconName: 'base.ico' }],
  ] as const) {
    it('preserves the static asset pair when overriding only ' + Object.keys(patch)[0], async () => {
      fs.writeFileSync(file('base/config/static_assets.js'),
        "exports.static_assets={logoName:'logo.png',imageType:'image/png',faviconName:'base.ico',faviconType:'image/x-icon'};");
      fs.writeFileSync(file('old/config/site.js'), 'exports.static_assets=' + JSON.stringify(patch) + ';');
      plan();
      await apply(planFile(), false, false);
      const { review } = reviewed(planFile());
      const { config } = await convert(review);
      const core = require('@researchdatabox/redbox-core');
      const expected = { ...patch, ...inherited };
      assert.deepEqual(Object.assign({}, config.static_assets), expected);
      const merged = verifyConfig(core, review, config);
      for (const [key, value] of Object.entries(expected)) assert.equal(merged.static_assets[key], value);
      assert.throws(() => verifyConfig(core, review, { ...config, static_assets: patch }), /CONFIG_PARITY static_assets/);
    });
  }

  it('requires a known static asset content type and detects overrides of the inherited type', async () => {
    fs.writeFileSync(file('old/config/site.js'), "exports.static_assets={logoName:'blank.png'};");
    plan();
    await assert.rejects(apply(planFile(), false, false), /STATIC_ASSET_REVIEW/);
    fs.writeFileSync(file('base/config/static_assets.js'), "exports.static_assets={imageType:'image/png'};");
    fs.writeFileSync(file('names'), 'sails_static_assets__imageType');
    const result = planMigration({ ...options(), envNames: file('names') });
    assert(result.plan.findings.some(f => f.code === 'OVERRIDE_FLIPPED' && !f.informational));
  });

  it('allows OIDC URLs to replace empty placeholders and protects populated defaults', async () => {
    const client = {
      redirect_uris: ['https://portal.example/login'],
      post_logout_redirect_uris: ['https://portal.example/logout'],
    };
    fs.writeFileSync(
      file('base/config/auth.js'),
      "exports.auth={default:{oidc:{opts:{client:{redirect_uris:[''],post_logout_redirect_uris:['']}}}}};"
    );
    fs.writeFileSync(
      file('old/config/auth.js'),
      'exports.auth=' + JSON.stringify({ default: { oidc: { opts: { client } } } }) + ';'
    );
    plan();
    await apply(planFile(), false, false);
    const { review } = reviewed(planFile());
    const { config } = await convert(review);
    const core = require('@researchdatabox/redbox-core');
    for (const key of Object.keys(client)) {
      const defaults = require('lodash').cloneDeep(core.Config.brandingConfigurationDefaults);
      defaults.auth.oidc.opts.client[key] = ['https://existing.example/callback'];
      const runtime = { ...core, Config: { ...core.Config, brandingConfigurationDefaults: defaults } };
      assert.throws(() => verifyConfig(runtime, review, config), /CORE_DEFAULT_REVIEW/);
    }
  });

  it('moves default login settings to getBrand while retaining auth bootstrap settings', async () => {
    fs.writeFileSync(
      file('old/config/auth.js'),
      `exports.auth={loginPath:'client/login',default:{
      local:{passwordField:'password',postLoginRedir:'client/home'},
      aaf:{defaultRole:'Researcher',opts:{jsonWebTokenOptions:{issuer:'https://issuer/',clockTolerance:120}}}
    }};`
    );
    const result = plan();
    assert(!result.findings.some(f => f.code === 'SECRET_REVIEW'));
    await apply(planFile(), false, false);
    const read = (name: string) =>
      JSON.parse(fs.readFileSync(file('new/src/config/' + name + '.ts'), 'utf8').slice('export default '.length, -2));
    const auth = read('auth');
    const brandingConfigurationDefaults = read('brandingConfigurationDefaults');
    assert.deepEqual(auth, { loginPath: 'client/login' });
    assert.equal(brandingConfigurationDefaults.auth.local.postLoginRedir, 'client/home');
    assert.equal(brandingConfigurationDefaults.auth.aaf.defaultRole, 'Researcher');
    const { review } = reviewed(planFile());
    const core = require('@researchdatabox/redbox-core');
    const spy = sinon.spy(core.ConfigService.Services.Config.prototype, 'getBrand');
    verifyConfig(core, review, { auth, brandingConfigurationDefaults });
    assert(spy.calledWith('default', 'auth'));
    assert.throws(() => verifyConfig(core, review, { auth: review.effective.auth }), /CONFIG_PARITY auth.default/);
  });

  it('blocks tenant auth overrides instead of changing every brand', async () => {
    fs.writeFileSync(file('old/config/auth.js'), "exports.auth={campus:{local:{postLoginRedir:'campus/home'}}};");
    plan();
    await assert.rejects(apply(planFile(), false, false), /BRAND_AUTH_REVIEW/);
  });

  it('accepts auth metadata in packed config and rejects secrets under options and quoted templates', () => {
    fs.cpSync(file('new'), file('clean'), { recursive: true });
    for (const root of ['new', 'clean']) {
      fs.mkdirSync(file(root + '/dist/config'), { recursive: true });
      fs.writeFileSync(file(root + '/dist/index.js'), 'module.exports={};');
      fs.writeFileSync(
        file(root + '/dist/config/auth.js'),
        "exports.default={passwordField:'password',jsonWebTokenOptions:{issuer:'https://issuer',clockTolerance:30},issuer:{id_token_signing_alg_values_supported:['RS256']},client_secret:''};"
      );
    }
    const check = () => verifyPackage(file('new'), file('clean'));
    check();
    for (const source of [
      "exports.default={issuer:{id_token_signing_alg_values_supported:['RS256','FAKE']}};",
      "exports.default={jsonWebTokenOptions:{secretOrKey:'FAKE'}};",
      'exports.default={url:`/select?q=${query}&fq=country:"Australia"&key=FAKE`};',
    ]) {
      fs.writeFileSync(file('new/dist/config/auth.js'), source);
      assert.throws(check, /PACKAGE_SECRET_REVIEW/);
    }
  });

  it('blocks Azure Maps subscription keys in URLs and external options', async () => {
    for (const props of [
      "url:'https://atlas.microsoft.com/search?query=${query}&subscription-key=FAKE'",
      "url:'https://atlas.microsoft.com/search',options:{'subscription-key':'FAKE'}",
      "url:'https://atlas.microsoft.com/search',options:{'ocp-apim-subscription-key':'FAKE'}",
    ]) {
      fs.writeFileSync(file('old/config/places.js'), "exports.vocab={external:{maps:{method:'get'," + props + '}}};');
      assert(plan().findings.some(f => f.code === 'SECRET_REVIEW'));
      await assert.rejects(apply(planFile(), false, false), /SECRET_REVIEW/);
    }
  });

  it('validates each advertised OIDC issuer method and algorithm without exempting credentials', async () => {
    const write = (props: string) => fs.writeFileSync(file('old/config/oidc.js'),
      'exports.auth={default:{oidc:{opts:{issuer:{' + props + '}}}}};');
    write(`issuer:'https://login.example',token_endpoint:'https://login.example/token',
      token_endpoint_auth_methods_supported:['client_secret_basic','client_secret_post'],
      token_endpoint_auth_signing_alg_values_supported:['PS256'],
      id_token_signing_alg_values_supported:['RS256'],
      id_token_encryption_alg_values_supported:['RSA-OAEP-256'],
      id_token_encryption_enc_values_supported:['A256GCM'],
      scopes_supported:['openid','email'],response_types_supported:['code','id_token']`);
    assert(!plan().findings.some(f => f.code === 'SECRET_REVIEW'));
    await apply(planFile(), false, false);
    for (const props of [
      "client_secret:'client_secret_basic'",
      "client_secret_supported:['RS256']",
      "id_token_signing_alg_values_supported:'RS256'",
      "id_token_signing_alg_values_supported:['RS256','FAKE']",
      "token_endpoint_auth_methods_supported:['client_secret_basic','RS256']",
      "id_token_encryption_enc_values_supported:['RSA-OAEP']",
      "token_endpoint:'https://login.example/token?client_secret=FAKE'",
    ]) {
      write(props);
      assert(plan().findings.some(f => f.code === 'SECRET_REVIEW'), props);
    }
  });

  it('permits OIDC endpoint metadata and blocks credential values and credential-bearing endpoints', async () => {
    const write = (props: string) =>
      fs.writeFileSync(file('old/config/oidc.js'), 'exports.auth={default:{oidc:{opts:{' + props + '}}}};');
    write(
      "token_endpoint:'https://login.example/token',token_endpoint_auth_method:'client_secret_post',id_token_signed_response_alg:'RS256',id_token_encrypted_response_alg:'RSA-OAEP-256',id_token_encrypted_response_enc:'A256GCM',token_endpoint_auth_signing_alg:'PS256'"
    );
    plan();
    await apply(planFile(), false, false);
    for (const props of [
      "client_secret:'FAKE'",
      "id_token_signed_response_alg:'FAKE'",
      "id_token_encrypted_response_enc:'FAKE'",
      "token_endpoint_auth_signing_alg:'FAKE'",
      "access_token:'RS256'",
      "token_endpoint:'https://login.example/token?key=FAKE'",
      "token_endpoint_auth_method:'FAKE'",
      "token_endpoint:'FAKE'",
    ]) {
      write(props);
      assert(plan().findings.some(f => f.code === 'SECRET_REVIEW'));
      await assert.rejects(apply(planFile(), false, false), /SECRET_REVIEW/);
    }
  });

  it('verifies migrated variable substitutions and the effective upload directory', async () => {
    fs.writeFileSync(
      file('old/config/record.js'),
      `exports.record={
      customFields:{'@campus':{source:'request',type:'session',field:'campus'},
        '@code':{source:'metadata',field:'project.code'},
        '@ref':{source:'request',type:'header',field:'referrer',parseUrl:true,searchParams:'rdmp'}},
      attachments:{stageDir:'/client/staging',path:'/client/upload'}};`
    );
    fs.writeFileSync(file('old/config/views.js'), "exports.views={engine:'ejs'};");
    const core = require('@researchdatabox/redbox-core');
    const spy = sinon.spy(core.ContextVariableUtils, 'evaluateContextVariables');
    plan();
    await apply(planFile(), false, false);
    const read = (name: string) =>
      JSON.parse(fs.readFileSync(file('new/src/config/' + name + '.ts'), 'utf8').slice('export default '.length, -2));
    const record = read('record');
    assert(!Object.hasOwn(record, 'customFields'));
    assert.equal(record.contextVariables['@campus'].field, 'campus');
    assert.equal(read('storage').disks.staging.config.root, '/client/staging');
    assert.deepEqual(record.attachments, { file: { directory: '/client/staging' }, path: '/client/upload' });
    assert.deepEqual(read('views'), { extension: 'ejs' });
    assert(spy.called);
    const { review } = reviewed(planFile());
    assert.throws(
      () => verifyConfig(core, review, { record: { ...record, contextVariables: {} } }),
      /CONTEXT_VARIABLE_REVIEW/
    );
    assert.throws(
      () => verifyConfig(core, review, { record: { ...record, attachments: { stageDir: '/client/staging' } } }),
      /UPLOAD_DIRECTORY_REVIEW/
    );
  });

  it('blocks legacy vocabulary URLs even when a stock slug satisfies the field lookup', async () => {
    fs.writeFileSync(
      file('old/config/vocab.js'),
      "exports.vocab={nonAnds:{'anzsrc-toa':{url:'https://campus.example/anzsrc-toa.json'}}};"
    );
    fs.writeFileSync(
      file('old/legacy-form-config/title.js'),
      "module.exports={class:'ANDSVocab',definition:{name:'activity',vocabId:'anzsrc-toa'}};"
    );
    const result = plan();
    assert(!result.findings.some(f => f.code === 'VOCAB_UNKNOWN'));
    assert(result.findings.some(f => f.code === 'NO_V5_READER' && f.subject === 'vocab.nonAnds' && !f.informational));
    await assert.rejects(apply(planFile(), true, false), /NO_V5_READER/);
    const { review } = reviewed(planFile());
    assert.throws(
      () => verifyConfig(require('@researchdatabox/redbox-core'), review, { vocab: review.owned.vocab }),
      /NO_V5_READER vocab.nonAnds/
    );
    assert(!fs.existsSync(file('review/manifest.json')));
  });

  it('blocks unknown source overrides without treating unused snapshot vocabulary URLs as hook settings', async () => {
    fs.writeFileSync(
      file('base/config/vocab.js'),
      "exports.vocab={nonAnds:{unused:{url:'https://legacy.example/unused'}}};"
    );
    const source = file('old/config/vocab.js');
    fs.writeFileSync(source, "exports.vocab={_delete:['nonAnds.unused']};");
    assert(plan().findings.some(f => f.code === 'NO_V5_READER' && f.subject === 'vocab.nonAnds'));
    await assert.rejects(apply(planFile(), false, false), /NO_V5_READER/);
    for (const key of ['collection', 'legacySources']) {
      fs.writeFileSync(source, 'exports.vocab={' + key + ":{client:{url:'https://legacy.example/client'}}};");
      assert(plan().findings.some(f => f.code === 'NO_V5_READER' && f.subject === 'vocab.' + key));
      await assert.rejects(apply(planFile(), false, false), /NO_V5_READER/);
    }
    fs.writeFileSync(
      source,
      "exports.vocab={external:{places:{method:'get',url:'https://places.example/search?q=${query}'}}};"
    );
    plan();
    await apply(planFile(), false, false);
    assert(!fs.readFileSync(file('new/src/config/vocab.ts'), 'utf8').includes('unused'));
  });

  it('allows independent worker options but blocks emitted leaves, their parents and descendants', async () => {
    fs.copyFileSync(path.join(__dirname, '../resources/hook-migration/v4.6.1-jobs.js'), file('base/config/jobs.js'));
    fs.writeFileSync(file('old/config/jobs.js'), 'exports.agendaQueue={jobs:[{options:{concurrency:4}}]};');
    const envNames = file('names');
    const prefix = 'sails_agendaQueue__jobs__SolrSearchService-CreateOrUpdateIndex__';
    const inspect = (names: string[]) => {
      fs.writeFileSync(envNames, names.map(key => prefix + key).join('\n'));
      const result = planMigration({ ...options(), envNames });
      publish(result.plan.out, result.reports);
      return result.plan.findings.filter(f => f.code === 'OVERRIDE_FLIPPED');
    };
    assert.deepEqual(inspect(['backend', 'options__priority']), []);
    await apply(planFile(), false, false);
    const conflicts = inspect([
      'options',
      'options__concurrency',
      'options__concurrency__nested',
      'options__lockLimit',
      'backend',
    ]);
    assert.equal(conflicts.length, 4);
    assert(conflicts.every(f => f.scope?.join('.') === 'agendaQueue.jobs.0' && !f.subject?.endsWith('backend')));
    await assert.rejects(apply(planFile(), false, false), /OVERRIDE_FLIPPED/);
  });

  it('matches moved arrays by leaf unless a directive replaces the whole array', () => {
    const envNames = file('names');
    fs.writeFileSync(envNames, 'sails_brandingConfigurationDefaults__auth__active__2');
    for (const replace of [false, true]) {
      fs.writeFileSync(
        file('old/config/login.js'),
        'exports.auth={' + (replace ? "_dontMerge:['active']," : '') + "default:{active:['local']}};"
      );
      const result = planMigration({ ...options(), envNames });
      assert.equal(
        result.plan.findings.some(f => f.code === 'OVERRIDE_FLIPPED'),
        replace
      );
    }
  });

  it('blocks deployment overrides at either upload destination before publication', async () => {
    const source = file('old/config/uploads.js');
    fs.writeFileSync(source, "exports.record={attachments:{stageDir:'/client/staging'}};");
    const envNames = file('names');
    for (const [disk, extra] of [
      ['staging', ''],
      ['incoming', "exports.storage={stagingDisk:'incoming',disks:{incoming:{driver:'fs'}}};"],
    ]) {
      fs.writeFileSync(source, "exports.record={attachments:{stageDir:'/client/staging'}};" + extra);
      for (const variable of [
        'sails_record__attachments__file__directory',
        'sails_storage__disks__' + disk + '__config__root',
        'sails_storage__stagingDisk',
        'sails_storage__disks__' + disk + '__config',
      ]) {
        fs.writeFileSync(envNames, variable);
        const result = planMigration({ ...options(), envNames });
        publish(result.plan.out, result.reports);
        assert(
          result.plan.findings.some(f => f.code === 'OVERRIDE_FLIPPED' && !f.informational),
          variable
        );
        await assert.rejects(apply(planFile(), true, false), /OVERRIDE_FLIPPED/);
        assert(!fs.existsSync(file('review/manifest.json')));
      }
    }
    fs.writeFileSync(envNames, 'sails_storage__disks__staging__config__root');
    const result = planMigration({ ...options(), envNames });
    assert(!result.plan.findings.some(f => f.code === 'OVERRIDE_FLIPPED'));
    publish(result.plan.out, result.reports);
    await apply(planFile(), false, false);
  });

  it('attributes moved v5 environment paths to their v4 sources and ignores unrelated siblings', async () => {
    fs.writeFileSync(
      file('old/config/settings.js'),
      `
      exports.auth={default:{local:{postLoginRedir:'client/home'}}};
      exports.views={engine:'ejs'};
      exports.record={customFields:{title:{source:'metadata',field:'title'}}};
      exports.namedQuery={campus:{collectionName:'record',brandIdFieldPath:'metaMetadata.brandId',mongoQuery:{},queryParams:{},resultObjectMapping:{title:'record.metadata.title'}}};
      exports.agendaQueue={_dontMerge:['jobs'],jobs:[{name:'campus-worker',fnName:'solrsearchservice.solrAddOrUpdate',options:{concurrency:2}}]};
    `
    );
    const paths = [
      ['brandingConfigurationDefaults.auth.local.postLoginRedir', 'auth.default.local.postLoginRedir'],
      ['views.extension', 'views.engine'],
      ['record.contextVariables.title.field', 'record.customFields.title.field'],
      ['namedQuery.queries.campus.collectionName', 'namedQuery.campus.collectionName'],
      ['agendaQueue.jobs.campus-worker.options.concurrency', 'agendaQueue.jobs.0'],
    ];
    const envNames = file('names');
    fs.writeFileSync(
      envNames,
      [
        ...paths.map(([key]) => key),
        'namedQuery.queries.other.collectionName',
        'brandingConfigurationDefaults.auth.oidc.defaultRole',
      ]
        .map(key => 'sails_' + key.replaceAll('.', '__'))
        .join('\n')
    );
    const result = planMigration({ ...options(), envNames });
    const conflicts = result.plan.findings.filter(f => f.code === 'OVERRIDE_FLIPPED');
    assert.deepEqual(
      conflicts.map(f => [f.subject, f.scope?.join('.')]),
      paths
    );
    for (const [, scope] of paths)
      assert(
        result.plan.contributions.some(
          c => c.subject === scope.split('.')[0] && c.reasons.includes('OVERRIDE_FLIPPED')
        ),
        scope
      );
    publish(result.plan.out, result.reports);
    await assert.rejects(apply(planFile(), false, false), /OVERRIDE_FLIPPED/);
  });

  it('checks relocated destinations against v4 deployment files without exposing values', async () => {
    fs.writeFileSync(file('old/config/uploads.js'), "exports.record={attachments:{stageDir:'/client/staging'}};");
    fs.mkdirSync(file('base/config/env'), { recursive: true });
    fs.writeFileSync(
      file('base/config/env/production.js'),
      "exports.storage={disks:{staging:{config:{root:'/private/override'}}}};"
    );
    const result = plan();
    const conflict = result.findings.find(
      f => f.code === 'OVERRIDE_FLIPPED' && f.file === 'base/config/env/production.js'
    );
    assert.equal(conflict?.subject, 'storage.disks.staging.config.root');
    assert.deepEqual(conflict?.scope, ['record', 'attachments', 'stageDir']);
    assert(!JSON.stringify(result).includes('/private/override'));
    await assert.rejects(apply(planFile(), false, false), /OVERRIDE_FLIPPED/);
  });

  it('configures the selected staging disk and checks both v5 readers', async () => {
    const directory = file('uploads');
    const storage = { stagingDisk: 'incoming', disks: { incoming: { driver: 'fs' } } };
    fs.writeFileSync(
      file('old/config/uploads.js'),
      'exports.record=' +
        JSON.stringify({ attachments: { stageDir: directory } }) +
        ';exports.storage=' +
        JSON.stringify(storage) +
        ';'
    );
    assert(plan().operations.some(item => item.file === 'src/config/storage.ts' && item.action === 'create'));
    await apply(planFile(), false, false);
    const read = (name: string) =>
      JSON.parse(fs.readFileSync(file('new/src/config/' + name + '.ts'), 'utf8').slice('export default '.length, -2));
    const record = read('record');
    const moved = read('storage');
    assert.equal(moved.disks.incoming.config.root, directory);
    const core = require('@researchdatabox/redbox-core');
    const { review } = reviewed(planFile());
    assert.throws(
      () =>
        verifyConfig(core, review, {
          record,
          storage: { ...storage, disks: { incoming: { driver: 'fs', config: { root: '/wrong' } } } },
        }),
      /STAGING_DISK_REVIEW/
    );
    const config = verifyConfig(core, review, { record, storage: moved });
    fs.mkdirSync(directory);
    fs.writeFileSync(path.join(directory, 'sample-upload'), 'probe');
    const previous = Object.getOwnPropertyDescriptors(globalThis);
    try {
      const manager = new core.StorageManagerService.Services.StorageManager();
      Object.assign(globalThis, {
        sails: { config, log: require('@researchdatabox/sails-ng-common').consoleLogger },
        StorageManagerService: manager,
      });
      await manager.processDynamicImports();
      await manager.bootstrap();
      assert(await manager.stagingDisk().exists('sample-upload'));
      const service = new core.StandardDatastreamService.Services.StandardDatastream();
      assert(await service.stagingDatastreamExists('sample-upload'));
    } finally {
      for (const key of ['sails', 'StorageManagerService']) {
        const descriptor = Reflect.get(previous, key);
        if (descriptor) Object.defineProperty(globalThis, key, descriptor);
        else Reflect.deleteProperty(globalThis, key);
      }
    }
  });

  for (const [scenario, definition, roles] of [
    ['workspace edit', { value: '/@branding/@portal/record/edit/@oid?rdmp=@metadata[rdmpOid]' }, []],
    ['workspace Cancel', { value: '/default/rdmp/record/edit/@referrer_rdmp?focusTabId=workspaces' }, []],
    [
      'conditional associated RDMP',
      { value: '/record/view/', visible: '@metadata[rdmp.oid]', skip: '@metadata[rdmp.oid]' },
      [],
    ],
    ['custom-role workflow', { value: '/record/view/@record[workflow.stage]' }, ['DataManager']],
  ] as const) {
    it('reports ' + scenario + ' substitutions before converting linked forms', async () => {
      const anchor = {
        class: 'AnchorOrButton',
        roles,
        viewOnly: true,
        definition: { ...definition, controlType: 'anchor' },
      };
      fs.writeFileSync(file('old/legacy-form-config/title.js'), 'module.exports=' + JSON.stringify(anchor) + ';');
      const before = inventory(file('new'));
      const result = plan();
      assert.deepEqual(
        result.findings
          .filter(f => f.code === 'FORM_SUBSTITUTION_REVIEW')
          .map(f => f.subject)
          .sort(),
        ['draft', 'review']
      );
      assert(
        result.contributions.some(
          c => c.subject === 'form' && c.action === 'review' && c.reasons.includes('FORM_SUBSTITUTION_REVIEW')
        )
      );
      await assert.rejects(apply(planFile(), true, false), /FORM_SUBSTITUTION_REVIEW draft.*H4.*decisions\.md/);
      assert.deepEqual(inventory(file('new')), before);
      assert(!fs.existsSync(file('review/manifest.json')));
    });
  }

  it('flags stock v4.6.1 data-record and workspace forms for presentation review', function () {
    const forms = ['dataRecord-1.0-draft', 'existing-locations-workspace-1.0-draft'];
    for (const id of forms) {
      const stock = spawnSync('git', ['show', 'v4.6.1:form-config/' + id + '.js'], { encoding: 'utf8' });
      if (stock.status !== 0) return this.skip();
      fs.writeFileSync(file('old/legacy-form-config/' + id + '.js'), stock.stdout);
    }
    fs.writeFileSync(
      file('old/config/form.js'),
      "exports.form={forms:{draft:require('../legacy-form-config/" +
        forms[0] +
        "'),review:require('../legacy-form-config/" +
        forms[1] +
        "')}};"
    );
    assert.deepEqual(
      plan()
        .findings.filter(f => f.code === 'FORM_SUBSTITUTION_REVIEW')
        .map(f => f.subject)
        .sort(),
      ['draft', 'review']
    );
  });

  it('checks other substitution tokens and templates while retaining plain forms', async () => {
    fs.writeFileSync(
      file('old/config/record.js'),
      "exports.record={customFields:{'@campus_code':{source:'request',type:'session',field:'campus'}}};"
    );
    for (const value of [
      '@user_email',
      '@branding',
      '@portal',
      '@oid',
      '@campus_code',
      '<%= metadata.title %>',
      '<% if (record) { %>',
      '${metadata.title}',
    ]) {
      fs.writeFileSync(
        file('old/legacy-form-config/title.js'),
        'module.exports=' + JSON.stringify({ class: 'TextField', definition: { name: 'title', value } }) + ';'
      );
      assert(
        plan().findings.some(f => f.code === 'FORM_SUBSTITUTION_REVIEW'),
        value
      );
    }
    fs.writeFileSync(
      file('old/legacy-form-config/title.js'),
      "module.exports={class:'TextField',definition:{name:'title',label:'Contact help@portal.example.edu or info+forms@branding.example.edu, ask @alice or @research_team and @portal-support'}};"
    );
    assert(!plan().findings.some(f => f.code === 'FORM_SUBSTITUTION_REVIEW'));
    await apply(planFile(), false, false);
    assert(fs.existsSync(file('new/src/form-config/draft.ts')));
  });

  it('blocks unread stock settings and conflicting or incompatible destinations', async () => {
    for (const [source, code] of [
      ["record={mongodbDisk:'/old'}", /NO_V5_READER/],
      ["record={attachments:{stageDir:'/stage',file:{directory:'/new'}}}", /CONFIG_MOVE_CONFLICT/],
      ["record={attachments:{store:'s3',stageDir:'/stage'}}", /UPLOAD_DIRECTORY_REVIEW/],
      [
        "record={attachments:{stageDir:'/stage'}};exports.storage={disks:{staging:{driver:'s3'}}}",
        /STAGING_DISK_REVIEW/,
      ],
      ["record={attachments:{stageDir:'/stage'}};exports.storage={stagingDisk:'primary'}", /STAGING_DISK_REVIEW/],
      ['vocab={clientCacheExpiry:42}', /NO_V5_READER/],
    ] as const) {
      fs.writeFileSync(file('old/config/legacy.js'), 'exports.' + source + ';');
      plan();
      await assert.rejects(apply(planFile(), false, false), code);
    }
  });

  it('blocks credential-bearing external provider options during discovery', async () => {
    fs.writeFileSync(
      file('old/config/places.js'),
      "exports.vocab={external:{places:{method:'get',url:'https://places/',options:{key:'FAKE'}}}};"
    );
    const result = plan();
    assert(result.findings.some(f => f.code === 'SECRET_REVIEW' && f.file === 'config/places.js'));
    assert(!result.knownConfig['vocab.external.places.options.key']);
    await assert.rejects(apply(planFile(), false, false), /SECRET_REVIEW/);
    assert(!fs.existsSync(file('new/src/config/vocab.ts')));
  });

  it('blocks lodash interpolation in dashboard rows and query mappings but accepts vocabulary URL placeholders', async () => {
    const source = file('old/config/template.js');
    for (const [config, code] of [
      [
        "exports.dashboardtype={client:{formatRules:{filterBy:{}},tableConfig:{rowConfig:[{title:'Title',variable:'title',template:'${metadata.title}'}]}}};",
        /LEGACY_TEMPLATE_REVIEW/,
      ],
      [
        "exports.dashboardtype={client:{formatRules:{filterBy:{}},tableConfig:{rowTemplate:'${metadata.title}'}}};",
        /LEGACY_TEMPLATE_REVIEW/,
      ],
      [
        "exports.namedQuery={records:{collectionName:'record',resultObjectMapping:{title:'${record.metadata.title}'}}};",
        /NAMED_QUERY_TEMPLATE_REVIEW/,
      ],
    ] as const) {
      fs.writeFileSync(source, config);
      plan();
      await assert.rejects(apply(planFile(), false, false), code);
      assert(!fs.existsSync(file('review/manifest.json')));
    }
    fs.writeFileSync(source, "exports.vocab={external:{places:{method:'get',url:'https://example.org/?q=${query}'}}};");
    plan();
    await apply(planFile(), false, false);
    assert(fs.readFileSync(file('new/src/config/vocab.ts'), 'utf8').includes('${query}'));
  });

  it('checks packed template strings independently of the generated source', () => {
    fs.cpSync(file('new'), file('clean'), { recursive: true });
    for (const root of ['new', 'clean']) {
      fs.mkdirSync(file(root + '/dist/config'), { recursive: true });
      fs.writeFileSync(file(root + '/dist/index.js'), 'module.exports={};');
      fs.writeFileSync(
        file(root + '/dist/config/vocab.js'),
        "exports.default={external:{places:{url:'https://example.org/?q=${query}'}}};"
      );
    }
    const check = () => verifyPackage(file('new'), file('clean'));
    check();
    for (const [name, source] of [
      [
        'dashboardtype',
        "exports.default={client:{tableConfig:{rowConfig:[{title:'Title',variable:'title',template:'${metadata.title}'}]}}};",
      ],
      ['namedQuery', "exports.default={queries:{records:{resultObjectMapping:{title:'${record.metadata.title}'}}}};"],
      ['emailnotification', "exports.default={templates:{test:{body:'${metadata.title}'}}};"],
    ]) {
      const target = file('new/dist/config/' + name + '.js');
      fs.writeFileSync(target, source);
      assert.throws(check, /LEGACY_TEMPLATE_REVIEW/);
      fs.unlinkSync(target);
    }
  });

  it('blocks unconverted dashboard templates before publication', async () => {
    fs.writeFileSync(
      file('old/config/dashboard.js'),
      "exports.dashboardtype={client:{formatRules:{filterBy:{}},tableConfig:{rowTemplate:'<%= metadata.title %>'}}};"
    );
    plan();
    await assert.rejects(apply(planFile(), false, false), /LEGACY_TEMPLATE_REVIEW/);
    assert(!fs.existsSync(file('new/src/config/dashboardtype.ts')));
  });

  it('blocks incomplete database seeds and service validation errors before publication', async () => {
    const core = require('@researchdatabox/redbox-core');
    const model = Object.values(core.WaterlineModels as Record<string, any>).find(m => m.identity === 'namedquery');
    const beforeCreate = sinon.spy(model, 'beforeCreate');
    const bootstrap = sinon.spy(core.NamedQueryService.Services.NamedQueryService.prototype, 'bootstrapData');
    const previous = Object.getOwnPropertyDescriptor(globalThis, 'NamedQuery');
    for (const field of ['mongoQuery', 'queryParams', 'resultObjectMapping', 'description']) {
      const definition: Record<string, unknown> = {
        collectionName: 'record', brandIdFieldPath: 'metaMetadata.brandId',
        mongoQuery: {},
        queryParams: {},
        resultObjectMapping: { title: '<%= record.metadata.title %>' },
      };
      if (field === 'description') definition.description = 123;
      else delete definition[field];
      fs.writeFileSync(
        file('old/config/query.js'),
        'exports.namedQuery=' + JSON.stringify({ records: definition }) + ';'
      );
      plan();
      await assert.rejects(apply(planFile(), false, false), /BOOTSTRAP_REVIEW namedQuery.records/);
      assert.deepEqual(Object.getOwnPropertyDescriptor(globalThis, 'NamedQuery'), previous);
      assert(!fs.existsSync(file('review/manifest.json')));
    }
    assert.equal(bootstrap.callCount, 4);
    assert.equal(beforeCreate.callCount, 3);
  });

  it('runs core record-type bootstrap validation before publication', async () => {
    const record = file('old/config/rdmp-recordtype.js');
    fs.writeFileSync(
      record,
      fs.readFileSync(record, 'utf8').replace('packageType:', "concurrentModification:{mode:'unknown'},packageType:")
    );
    plan();
    await assert.rejects(apply(planFile(), false, false), /BOOTSTRAP_REVIEW recordtype/);
    assert(!fs.existsSync(file('review/manifest.json')));
  });

  it('exercises the installed bootstrap services for additional emitted registries', async () => {
    const core = require('@researchdatabox/redbox-core');
    const dashboard = sinon.spy(core.DashboardTypesService.Services.DashboardTypes.prototype, 'bootstrap');
    const workflow = sinon.spy(core.WorkflowStepsService.Services.WorkflowSteps.prototype, 'bootstrap');
    const form = sinon.spy(core.FormsService.Services.Forms.prototype, 'bootstrapConfiguredForms');
    const email = sinon.spy(core.EmailTemplateService.Services.EmailTemplates.prototype, 'bootstrap');
    fs.mkdirSync(file('old/views/emailTemplates'), { recursive: true });
    fs.writeFileSync(file('old/views/emailTemplates/client.ejs'), 'Hello <%= name %>');
    fs.writeFileSync(
      file('old/config/extra.js'),
      `exports.dashboardtype={client:{formatRules:{filterBy:{}},tableConfig:{}}};
      exports.workspacetype={client:{name:'rdmp',label:'Plan',subtitle:'Plans',description:'Data',logo:'logo.png'}};
      exports.auth={roles:[{name:'Admin'}]};
      exports.emailnotification={templates:{client:{description:'Example'}}};`
    );
    plan();
    await apply(planFile(), false, false);
    for (const spy of [dashboard, workflow, form, email]) assert(spy.called);
  });

  it('follows form lookup aliases to inherited database queries without shipping unrelated entries', async () => {
    fs.writeFileSync(
      file('base/config/query.js'),
      `exports.namedQuery={records:{collectionName:'record',brandIdFieldPath:'metaMetadata.brandId',mongoQuery:{},queryParams:{title:{type:'string',path:'redboxOid',whenUndefined:'ignore'}},resultObjectMapping:{title:'<%= record.metadata.title %>'}},unused:{collectionName:'record'}};
      exports.vocab={queries:{clientRecords:{querySource:'database',databaseQuery:{queryName:'records'},queryField:{type:'text',property:'title'}}}};`
    );
    fs.writeFileSync(
      file('old/legacy-form-config/title.js'),
      "module.exports={class:'VocabField',definition:{name:'title',sourceType:'query',vocabQueryId:'clientRecords'}};"
    );
    plan();
    await apply(planFile(), false, false);
    const { config } = await convert(reviewed(planFile()).review);
    assert.deepEqual(Object.keys((config.namedQuery as any).queries), ['records']);
    assert.equal((config.vocab as any).queries.clientRecords.databaseQuery.queryName, 'records');
  });

  it('renders simple record templates and resolves hook-owned database lookups', async () => {
    fs.writeFileSync(
      file('old/config/query.js'),
      `exports.namedQuery={records:{collectionName:'record',brandIdFieldPath:'metaMetadata.brandId',mongoQuery:{},
      queryParams:{title:{type:'string',path:'redboxOid',whenUndefined:'ignore'}},resultObjectMapping:{title:'Title: <%= record.metadata.title %>'}}};
      exports.vocab={queries:{clientRecords:{querySource:'database',databaseQuery:{queryName:'records'},
        queryField:{type:'text',property:'title'}}}};`
    );
    fs.writeFileSync(
      file('old/legacy-form-config/title.js'),
      "module.exports={class:'VocabField',definition:{name:'title',sourceType:'query',vocabQueryId:'clientRecords'}};"
    );
    plan();
    await apply(planFile(), false, false);
    const source = fs.readFileSync(file('new/src/config/namedQuery.ts'), 'utf8');
    assert.match(source, /Title: {{record.metadata.title}}/);
    const service = new (require('@researchdatabox/redbox-core').NamedQueryService.Services.NamedQueryService)();
    const mapping = JSON.parse(source.slice('export default '.length, -2)).queries.records.resultObjectMapping;
    assert.equal(service.runTemplate(mapping.title, { record: { metadata: { title: 'A & B' } } }), 'Title: A & B');
  });

  it('blocks executable query expressions', async () => {
    fs.writeFileSync(
      file('old/config/query.js'),
      "exports.namedQuery={records:{collectionName:'record',resultObjectMapping:{title:'<%= record.title.trim() %>'}}};"
    );
    plan();
    await assert.rejects(apply(planFile(), false, false), /NAMED_QUERY_TEMPLATE_REVIEW/);
  });

  for (const name of ['sails-hook-client', '@org/sails-hook-client', '@org/client']) {
    it('preserves implicit Sails identity for ' + name, async () => {
      fs.writeFileSync(file('old/package.json'), json({ name, sails: { isHook: true } }));
      generateHookArchetype({ cwd: file('implicit'), packageName: name, coreVersion: '5.1.2', recordStarter: true });
      const result = planMigration({ ...options(), to: file('implicit') });
      publish(result.plan.out, result.reports);
      assert.equal(result.plan.identity.hookName, 'client');
      await apply(planFile(), false, false);
      assert.equal(readJson(file('implicit/package.json')).sails.hookName, 'client');
    });
  }

  it('allows inherited option siblings but checks each supplied leaf', async () => {
    fs.writeFileSync(file('old/config/queue.js'), "exports.agendaQueue={options:{processEvery:'30 seconds'}};");
    plan();
    await apply(planFile(), false, false);
    const { review } = reviewed(planFile());
    assert.throws(
      () =>
        verifyConfig(require('@researchdatabox/redbox-core'), review, {
          agendaQueue: { options: { processEvery: '60 seconds' } },
        }),
      /CONFIG_PARITY/
    );
  });

  it('blocks removed controllers before publication', async () => {
    fs.writeFileSync(file('old/config/routes.js'), "exports.routes={'GET /hook-status':'ExampleController.index'};");
    plan();
    await assert.rejects(apply(planFile(), false, false), /UNRESOLVED_ROUTE/);
    assert(fs.existsSync(file('new/src/api/controllers/ExampleController.ts')));
  });

  it('compares only hook changes against all 34 v4.6.1 stock path rules', async () => {
    const rules = readJson(path.join(__dirname, '../resources/hook-migration/v4.6.1-auth-rules.json'));
    assert.equal(rules.length, 34);
    fs.writeFileSync(file('base/config/auth.js'), 'exports.auth=' + JSON.stringify({ rules }) + ';');
    const extra = { role: 'Researcher', path: '/:branding/:portal/client(/*)', can_read: true };
    for (const auth of [{ loginPath: 'client/login' }, { rules }, { rules: [...rules, extra] }]) {
      fs.writeFileSync(file('old/config/auth.js'), 'exports.auth=' + JSON.stringify(auth) + ';');
      plan();
      await apply(planFile(), true, false);
    }
    const changed = rules.map((rule: { path: string }) =>
      rule.path.endsWith('/user/find(/*)') ? { ...rule, role: 'Librarians' } : rule
    );
    fs.writeFileSync(file('old/config/auth.js'), 'exports.auth=' + JSON.stringify({ rules: changed }) + ';');
    plan();
    await assert.rejects(apply(planFile(), true, false), /BOOTSTRAP_REVIEW auth.rules/);
  });

  it('covers matching scaffold Node and empty npm lock metadata, blocking version and dependency drift', async () => {
    const install = spawnSync(
      'npm',
      ['install', '--package-lock-only', '--ignore-scripts', '--offline', '--no-audit'],
      {
        cwd: file('old'),
        encoding: 'utf8',
        timeout: 20000,
        env: { ...process.env, npm_config_cache: file('cache') },
      }
    );
    assert.equal(install.status, 0, install.stderr);
    const pin = fs.readFileSync(file('new/.nvmrc'), 'utf8');
    fs.writeFileSync(file('old/.nvmrc'), pin);
    const lock = file('old/package-lock.json');
    const original = readJson(lock);
    plan();
    await apply(planFile(), true, false);
    assert.equal(fs.readFileSync(file('new/.nvmrc'), 'utf8'), pin);
    assert(!fs.existsSync(file('new/package-lock.json')));
    assert.deepEqual(readJson(lock), original);
    fs.writeFileSync(file('old/.nvmrc'), '24.0.0');
    plan();
    await assert.rejects(apply(planFile(), true, false), /NODE_VERSION_REVIEW/);
    fs.writeFileSync(file('old/.nvmrc'), pin);
    for (const changed of [
      { ...original, version: '2.0.0' },
      { ...original, packages: { ...original.packages, 'node_modules/extra': { version: '1.0.0' } } },
    ]) {
      fs.writeFileSync(lock, json(changed));
      plan();
      await assert.rejects(apply(planFile(), true, false), /LOCKFILE_REVIEW/);
    }
  });

  it('blocks inherited read and write grants absent from the effective v4 policy', async () => {
    const userFind = '/:branding/:portal/user/find(/*)';
    const base = { path: userFind, role: 'Researcher', can_read: true };
    fs.writeFileSync(file('base/config/auth.js'), 'exports.auth=' + JSON.stringify({ rules: [base] }) + ';');
    for (const rule of [
      { role: 'Librarians' },
      { path: '/:branding/:portal/record(/*)', role: 'Researcher', can_update: false, can_read: true },
      { path: '/:branding/:portal/user(/*)', role: 'Librarians', can_read: true },
    ]) {
      fs.writeFileSync(file('old/config/auth.js'), 'exports.auth=' + JSON.stringify({ rules: [rule] }) + ';');
      plan();
      await assert.rejects(apply(planFile(), false, false), /BOOTSTRAP_REVIEW auth.rules/);
      assert(!fs.existsSync(file('review/manifest.json')));
    }
    fs.writeFileSync(file('old/config/auth.js'), 'exports.auth=' + JSON.stringify({ rules: [base] }) + ';');
    plan();
    await apply(planFile(), false, false);
  });

  it('classifies explicit merge directories before inventorying their files', async () => {
    fs.writeFileSync(
      file('old/index.js'),
      "ConfigService.mergeHookConfig('client', sails.config, ['config','client-config']);"
    );
    fs.mkdirSync(file('old/client-config'));
    fs.writeFileSync(file('old/client-config/settings.js'), 'exports.appmode={clientFlag:true};');
    const result = plan();
    assert(result.mergeOrder.includes('client-config/settings.js'));
    assert(!result.findings.some(f => f.code === 'UNCLASSIFIED_FILE'));
    assert(result.contributions.filter(c => c.file === 'client-config/settings.js').every(c => c.group === 'config'));
    await apply(planFile(), false, false);
    assert.match(fs.readFileSync(file('new/src/config/appmode.ts'), 'utf8'), /clientFlag/);
  });

  it('retains repository metadata for review without blocking only config', async () => {
    const files = [
      '.gitignore',
      '.npmignore',
      '.editorconfig',
      '.gitattributes',
      'README.md',
      'LICENSE',
      'CHANGELOG.rst',
    ];
    for (const name of files) fs.writeFileSync(file('old/' + name), 'review');
    const result = plan();
    for (const name of files) assert(result.contributions.some(c => c.file === name && c.group === 'repository'));
    await assert.rejects(apply(planFile(), false, false), /UNSUPPORTED_REPOSITORY/);
    await apply(planFile(), true, false);
    assert(fs.existsSync(file('new/src/config/recordtype.ts')));
    fs.writeFileSync(file('old/README.js'), 'run();');
    plan();
    await assert.rejects(apply(planFile(), true, false), /UNCLASSIFIED_FILE/);
  });

  it('retains all core workers when v4 stock jobs replace the legacy queue', async () => {
    fs.copyFileSync(path.join(__dirname, '../resources/hook-migration/v4.6.1-jobs.js'), file('old/config/jobs.js'));
    plan();
    await apply(planFile(), true, false);
    const core = require('@researchdatabox/redbox-core');
    const queue = JSON.parse(
      fs.readFileSync(file('new/src/config/agendaQueue.ts'), 'utf8').slice('export default '.length, -2)
    );
    assert.equal(queue.jobs.length, 7);
    assert.equal(queue.jobs[0].options.lockLifetime, 3000);
    const { review } = reviewed(planFile());
    const { jobs } = verifyConfig(core, review, { agendaQueue: queue }).agendaQueue;
    for (const id of Object.keys(core.Config.agendaQueue.jobs)) assert(Object.hasOwn(jobs, id), id);
    assert(jobs['ExportService-GenerateCsv'] && jobs['RecordsService-DispatchSavedRevisionHooks']);
    assert.throws(
      () => verifyConfig(core, review, { agendaQueue: { ...queue, _dontMerge: ['jobs'] } }),
      /CORE_DEFAULT_REVIEW|CONFIG_PARITY/
    );
  });

  it('blocks directives that remove core registry entries under an ancestor', async () => {
    for (const directive of ["_dontMerge:['disks']", "_delete:['disks.primary']"]) {
      fs.writeFileSync(
        file('old/config/storage.js'),
        'exports.storage={' + directive + ",disks:{client:{driver:'fs'}}};"
      );
      plan();
      await assert.rejects(apply(planFile(), true, false), /CORE_DEFAULT_REVIEW storage.disks/);
      assert(!fs.existsSync(file('review/manifest.json')));
    }
  });

  it('blocks implicit registry removal and replacement of inherited access rules', async () => {
    const source = file('old/config/site.js');
    for (const config of [
      'exports.storage={disks:null};',
      'exports.storage={disks:[]};',
      "exports.auth={_dontMerge:['rules'],rules:[{role:'Researcher',path:'/client',can_read:true}]};",
    ]) {
      fs.writeFileSync(source, config);
      plan();
      await assert.rejects(apply(planFile(), true, false), /CORE_DEFAULT_REVIEW/);
    }
  });

  it('decodes signed literals, negative zero and expression-free templates without running code', async () => {
    const source = file('old/config/jobs.js');
    fs.writeFileSync(
      source,
      "exports.agendaQueue={_dontMerge:['jobs'],jobs:[{name:`client`,fnName:'solrsearchservice.solrAddOrUpdate',options:{priority:-10,lockLifetime:+1000,concurrency:-0}}]};"
    );
    assert(!plan().findings.some(f => f.code === 'DYNAMIC_VALUE'));
    await apply(planFile(), true, false);
    const queue = JSON.parse(
      fs.readFileSync(file('new/src/config/agendaQueue.ts'), 'utf8').slice('export default '.length, -2)
    );
    assert.deepEqual(queue.jobs[0].options, { priority: -10, lockLifetime: 1000, concurrency: -0 });
    fs.writeFileSync(source, "exports.appmode={priority:-computePriority(),unknown:+('10'),overflow:1e999};");
    assert.equal(plan().findings.filter(f => f.code === 'DYNAMIC_VALUE').length, 3);
  });

  it('links a shared form independently and rejects divergent transition permissions', async () => {
    const workflow = fs.readFileSync(file('old/config/rdmp-workflow.js'), 'utf8').replace('rdmp:', 'project:');
    const shared = file('old/config/project.js');
    const record =
      "exports.recordtype={project:{packageType:'project',labels:{name:'Project',namePlural:'Projects'}}};";
    fs.writeFileSync(shared, record + workflow);
    plan();
    await apply(planFile(), false, false);
    const original = fs.readFileSync(file('new/src/form-config/draft.ts'), 'utf8');
    assert.match(original, /Researcher/);
    fs.writeFileSync(
      shared,
      record + workflow.replace("transitionRoles: ['Researcher']", "transitionRoles: ['Librarians']")
    );
    plan();
    await assert.rejects(apply(planFile(), false, false), /SHARED_WORKFLOW_FORM/);
    assert.equal(fs.readFileSync(file('new/src/form-config/draft.ts'), 'utf8'), original);
  });

  it('compares normalized job maps and appended auth rules', async () => {
    fs.writeFileSync(file('base/config/jobs.js'), 'exports.agendaQueue={jobs:[]};exports.auth={rules:[]};');
    fs.writeFileSync(
      file('old/config/jobs.js'),
      "exports.agendaQueue={jobs:[{name:' job ',fnName:'solrsearchservice.solrAddOrUpdate'}]};"
    );
    fs.writeFileSync(
      file('old/config/auth.js'),
      "exports.auth={rules:[{role:'Researcher',path:'/client',can_update:true}]};"
    );
    plan();
    await apply(planFile(), false, false);
    assert(fs.existsSync(file('new/src/config/agendaQueue.ts')));
    assert(fs.existsSync(file('new/src/config/auth.ts')));
  });

  it('rejects declaration module names before conversion', async () => {
    fs.appendFileSync(file('old/config/form.js'), "exports.form.forms['intake.d']={fields:[]};");
    assert(plan().findings.some(f => f.code === 'INVALID_FORM_ID'));
    await assert.rejects(apply(planFile(), false, false), /INVALID_FORM_ID/);
  });

  it('only removes a manifest-owned obsolete file with matching contents', async () => {
    plan();
    await apply(planFile(), false, false);
    fs.unlinkSync(file('old/config/settings.js'));
    assert.equal(plan().operations.find(o => o.file === 'src/config/appmode.ts')?.action, 'remove');
    await apply(planFile(), false, false);
    assert(!fs.existsSync(file('new/src/config/appmode.ts')));
    assert(fs.existsSync(file('new/src/config/workflow.ts')));
  });

  it('applies a reviewed drop to an unused inherited form and keeps the registry consistent', async () => {
    fs.writeFileSync(
      file('base/config/retired.js'),
      "exports.form={forms:{retired:{fields:[{class:'TextField',definition:{name:'retired'}}]}}};"
    );
    const { id, evidence } = plan().retention.find(r => r.form === 'retired')!;
    await apply(planFile(), false, false);
    assert(fs.existsSync(file('new/src/form-config/retired.ts')));
    fs.writeFileSync(
      file('review/decisions.json'),
      json({
        version: 1,
        decisions: [{ id, evidence, choice: { action: 'drop-form', reason: 'The standalone workflow was retired' } }],
      })
    );
    plan();
    await apply(planFile(), false, false);
    assert(!fs.existsSync(file('new/src/form-config/retired.ts')));
    assert.doesNotMatch(fs.readFileSync(file('new/src/form-config/index.ts'), 'utf8'), /retired/);
  });

  it('permits an explicitly scoped dry run when unrelated assets are pending', async () => {
    fs.mkdirSync(file('old/assets'));
    fs.writeFileSync(file('old/assets/image.png'), 'asset');
    plan();
    const before = inventory(file('new'));
    await assert.rejects(apply(planFile(), false, false), /UNSUPPORTED_ASSETS/);
    assert((await apply(planFile(), true, true)).length > 0);
    assert.deepEqual(inventory(file('new')), before);
    assert(!fs.existsSync(file('review/manifest.json')));
  });

  it('rejects changes to plans, sources, overrides, locks and unsafe destinations', async () => {
    const saved = plan();
    fs.writeFileSync(planFile(), json({ ...saved, findings: [] }));
    assert.throws(() => reviewed(planFile()), /edited/);
    plan();
    fs.appendFileSync(file('old/config/form.js'), '\n');
    assert.throws(() => reviewed(planFile()), /Stale/);
    plan();
    fs.mkdirSync(file('review/overrides'));
    fs.writeFileSync(file('review/overrides/draft.json'), '{"version":1}');
    assert.throws(() => reviewed(planFile()), /Stale/);
    plan();
    fs.writeFileSync(lockPath(file('new')), 'another process');
    await assert.rejects(apply(planFile(), false, false), /EEXIST/);
    fs.unlinkSync(lockPath(file('new')));
    fs.symlinkSync(file('old/index.js'), file('new/src/config/workflow.ts'));
    plan();
    await assert.rejects(apply(planFile(), false, false), /UNSAFE_DESTINATION/);
  });

  it('rolls back completed writes with their modes if later publication fails', () => {
    const out = file('review'),
      to = file('new');
    fs.mkdirSync(out);
    fs.chmodSync(file('new/src/index.ts'), 0o755);
    const before = inventory(to);
    const copy = fs.copyFileSync;
    sinon.stub(require('node:fs') as typeof fs, 'copyFileSync').callsFake((source, target, flags) => {
      if (target === file('new/src/config/failed.ts')) throw Error('injected write failure');
      copy(source, target, flags);
    });
    assert.throws(
      () =>
        commitChanges(to, out, [
          {
            file: 'src/index.ts',
            before: hash(fs.readFileSync(file('new/src/index.ts'))),
            after: 'replacement',
            mode: 0o755,
          },
          { file: 'src/config/failed.ts', after: 'fail', mode: 0o644 },
        ]),
      /injected/
    );
    assert.deepEqual(inventory(to), before);
    assert.deepEqual(fs.readdirSync(out), []);
  });

  it('blocks dynamic patches and does not execute legacy code', async () => {
    const entry = fs.readFileSync(file('old/index.js'));
    fs.appendFileSync(file('old/index.js'), "sails.config.form.forms[id].fields.push(extra); throw Error('legacy');");
    plan();
    await assert.rejects(apply(planFile(), false, false), /FORM_TARGET_UNKNOWN/);
    assert(!fs.existsSync(file('review/manifest.json')));
    // A developer resolves the target explicitly in a disposable legacy snapshot.
    fs.writeFileSync(file('old/index.js'), entry);
    const oldForms = file('old/config/form.js');
    const input = fs.readFileSync(oldForms, 'utf8');
    fs.writeFileSync(
      oldForms,
      input.replace(/fields:\s*\[title\]/, "fields:[title,{class:'TextField',definition:{name:'extra'}}]")
    );
    plan();
    await apply(planFile(), false, false);
    const forms = readJson(file('review/summary.json')).forms;
    assert.deepEqual(forms.find((f: { id: string }) => f.id === 'review').fields[1].bindings[0].dataModel, ['extra']);
  });
});
