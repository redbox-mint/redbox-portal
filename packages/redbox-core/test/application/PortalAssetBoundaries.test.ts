import { strict as assert } from 'node:assert';
import { mkdir, mkdtemp, open, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import * as sinon from 'sinon';
import { defaultBrandingImage } from '../../src/application/portal/defaultBrandingImage';
import { reportStartupFailure } from '../../src/application/portal/startupFailure';
import { static_assets } from '../../src/config/static_assets.config';
import { ConfigurationError } from '../../src/configuration/resolution';
import { ExtensionError } from '../../src/extensions/loading';
import { PageArtifacts } from '../../src/pages/Artifacts';

describe('Portal asset and startup boundaries', function () {
  it('bounds configured SVG and favicon assets and closes a failed read', async function () {
    const root = await mkdtemp(path.join(tmpdir(), 'portal-assets-'));
    const sandbox = sinon.createSandbox();
    try {
      const assets = path.join(root, 'assets');
      await mkdir(path.join(assets, 'images'), { recursive: true });
      const artifacts = new PageArtifacts([root], [assets]);
      const config = { ...static_assets, faviconName: 'custom.ico', faviconType: 'image/x-icon' };
      const read = (kind: 'logo' | 'favicon') => defaultBrandingImage(artifacts, config, {
        getMaxBytes: () => 6, getFaviconMaxBytes: () => 2,
      }, kind);
      await assert.rejects(read('logo'));
      const logo = path.join(assets, 'images', config.logoName);
      const icon = path.join(assets, config.faviconName);
      await writeFile(logo, '<svg/>');
      await writeFile(icon, 'ok');
      assert.deepEqual(await read('logo'), { buffer: Buffer.from('<svg/>'), contentType: 'image/svg+xml' });
      assert.deepEqual(await read('favicon'), { buffer: Buffer.from('ok'), contentType: 'image/x-icon' });
      await writeFile(icon, 'bad');
      await writeFile(logo, '<svg/>x');
      await assert.rejects(read('logo'));
      await assert.rejects(read('favicon'));
      await rm(icon);
      await writeFile(path.join(root, 'outside'), 'ok');
      await symlink(path.join(root, 'outside'), icon);
      await assert.rejects(read('favicon'));
      await writeFile(logo, '<svg/>');
      const sample = await open(logo);
      const prototype = Object.getPrototypeOf(sample);
      await sample.close();
      sandbox.stub(prototype, 'read').rejects(new Error('failed read'));
      // FileHandle.close is an instance field. Capture the handle used by the loader.
      const stats = sandbox.spy(prototype, 'stat');
      await assert.rejects(read('logo'), /failed read/);
      assert.equal(stats.lastCall.thisValue.fd, -1);
    } finally {
      sandbox.restore();
      await rm(root, { recursive: true, force: true });
    }
  });

  it('reports only controlled startup fields without invoking getters or proxy traps', async function () {
    const log = sinon.spy();
    const stop = sinon.stub().resolves();
    const trap = sinon.stub().throws(new Error('sensitive'));
    const hostile = Object.defineProperties({}, { name: { get: trap }, message: { get: trap } });
    await reportStartupFailure(hostile, log, stop);
    await reportStartupFailure(new Proxy({}, { getPrototypeOf: trap, get: trap }), log, stop);
    const config = new ConfigurationError('portal', 'storage.host', 'sensitive');
    Object.defineProperty(config, 'message', { get: trap });
    await reportStartupFailure(config, log, stop);
    await reportStartupFailure(new ExtensionError('@scope/plugin', 'sensitive'), log, stop);
    const extension = new ExtensionError('https://user:secret@example.org', 'sensitive');
    Object.defineProperty(extension, 'provider', { get: trap });
    await reportStartupFailure(extension, log, stop);
    assert.equal(trap.called, false);
    assert.equal(stop.callCount, 5);
    assert.deepEqual(log.args.map(args => args[0]), [
      { name: 'StartupError' }, { name: 'StartupError' },
      { name: 'ConfigurationError', source: 'portal', path: 'storage.host' },
      { name: 'ExtensionError', provider: '@scope/plugin' },
      { name: 'ExtensionError', provider: '[redacted]' },
    ]);
    const failedStop = sinon.stub().rejects(new Error('sensitive'));
    await reportStartupFailure(null, trap, failedStop);
    assert.equal(failedStop.callCount, 1);
    assert.equal(trap.callCount, 2);
  });
});
