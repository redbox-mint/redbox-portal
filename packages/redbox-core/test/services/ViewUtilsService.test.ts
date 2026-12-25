import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { PageArtifacts } from '../../src/pages/Artifacts';
import { pageLocals } from '../../src/pages/locals';

describe('Rendering with request locals and declared view roots', () => {
  const brand = 'mybrand';
  const portal = 'myportal';
  const scope = brand + '/' + portal;
  let directory: string;
  let core: string;
  let extension: string;
  let artifacts: PageArtifacts;

  function locals(values: Record<string, unknown> = {}) {
    return pageLocals({
      root: '/repository', origin: 'https://example.invalid', brand: { name: brand }, portal,
      typeface: null, faviconUrl: '', settings: {}, config: {}, t: key => key,
      param: () => undefined, bundleHash: () => '', hasRole: () => false,
    }, values);
  }

  function write(root: string, name: string, source: string) {
    const file = path.join(root, name);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, source);
    return file;
  }

  beforeEach(() => {
    directory = realpathSync(mkdtempSync(path.join(tmpdir(), 'redbox-view-render-')));
    core = path.join(directory, 'core');
    extension = path.join(directory, 'extension');
    const assets = path.join(directory, 'assets');
    for (const root of [core, extension, assets]) mkdirSync(root);
    artifacts = new PageArtifacts([extension, core], [assets]);
  });

  afterEach(async () => {
    try {
      await artifacts.close();
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  async function renderValue(expression: string, values: Record<string, unknown>) {
    const file = write(core, scope + '/value.ejs', '<%= ' + expression + ' %>');
    await artifacts.initialize();
    return artifacts.render(file, locals(values));
  }

  it('renders a fallback for an absent nested key', async () => {
    assert.equal(await renderValue("displayValue('user.name', 'defaultName')", {}), 'defaultName');
  });

  it('reads a simple local and escapes it independently for each render', async () => {
    const expression = "displayValue('username', 'default')";
    assert.equal(await renderValue(expression, { username: 'testuser' }), 'testuser');
    const file = artifacts.view('value', brand, portal);
    assert.ok(file);
    assert.equal(artifacts.render(file, locals({ username: '<reader>' })), '&lt;reader&gt;');
    assert.equal(artifacts.render(file, locals()), 'default');
  });

  it('renders a fallback for a null intermediate key', async () => {
    assert.equal(await renderValue("displayValue('user.name', 'defaultName')", { user: null }), 'defaultName');
  });

  it('renders an empty string without an explicit fallback', async () => {
    assert.equal(await renderValue("displayValue('nonexistent')", {}), '');
  });

  it('leaves an unmatched partial available by its original relative name', async () => {
    const template = write(core, scope + '/pages/template.ejs', '<%- include("partial.ejs") %>');
    write(core, scope + '/pages/partial.ejs', 'local partial');
    await artifacts.initialize();
    assert.equal(artifacts.view('partial.ejs', brand, portal), undefined);
    assert.equal(artifacts.render(template, locals()), 'local partial');
  });

  async function checkPartial(expected: string, text: string) {
    await artifacts.initialize();
    const selected = artifacts.view('partial.ejs', brand, portal);
    assert.equal(selected, expected);
    assert.equal(artifacts.render(expected, locals()), text);
  }

  it('selects the exact brand and portal before extension defaults', async () => {
    const file = write(core, scope + '/partial.ejs', 'exact');
    write(extension, 'default/myportal/partial.ejs', 'portal');
    write(extension, 'default/default/partial.ejs', 'default');
    await checkPartial(file, 'exact');
  });

  it('selects the default brand for the requested portal', async () => {
    const file = write(core, 'default/myportal/partial.ejs', 'portal');
    write(extension, 'default/default/partial.ejs', 'default');
    await checkPartial(file, 'portal');
  });

  it('selects the default brand and portal before the root partial', async () => {
    const file = write(core, 'default/default/partial.ejs', 'default');
    write(extension, 'partial.ejs', 'root');
    await checkPartial(file, 'default');
  });

  it('renders a relative include from the nested template directory', async () => {
    const file = write(core, scope + '/partial.ejs', '<%= page.base %>');
    const template = write(core, scope + '/pages/sub/template.ejs', '<%- include("../../partial.ejs") %>');
    await artifacts.initialize();
    const selected = artifacts.view('partial.ejs', brand, portal);
    assert.ok(selected);
    const relative = path.relative(path.dirname(template), selected).split(path.sep).join('/');
    assert.equal(relative, '../../partial.ejs');
    assert.equal(path.resolve(path.dirname(template), relative), file);
    assert.equal(artifacts.render(template, locals()), '/repository/mybrand/myportal');
  });

  it('renders the extension footer from the selected core layout', async () => {
    const layout = write(core, 'default/default/layout.ejs', '<main><%- include("layout/footer.ejs") %></main>');
    write(core, 'default/default/layout/footer.ejs', 'core footer');
    const footer = write(extension, 'default/default/layout/footer.ejs', 'hook <%= displayValue("label") %>');
    await artifacts.initialize();
    assert.equal(artifacts.layout(brand, portal), layout);
    assert.equal(artifacts.view('layout/footer.ejs', brand, portal), footer);
    assert.equal(artifacts.render(layout, locals({ label: 'footer' })), '<main>hook footer</main>');
  });

  it('exposes display, lookup and rendering operations on their native owners', async () => {
    const context = locals({ label: 'ready' });
    assert.equal(typeof context.displayValue, 'function');
    assert.equal(typeof artifacts.view, 'function');
    assert.equal(typeof artifacts.render, 'function');
    write(core, scope + '/status.ejs', '<%= displayValue("label") %>');
    await artifacts.initialize();
    const file = artifacts.view('status', brand, portal);
    assert.ok(file);
    assert.equal(artifacts.render(file, context), 'ready');
  });
});
