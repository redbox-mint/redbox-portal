import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

import * as sinon from 'sinon';
import { webpack } from '../../src/config/webpack.config';

describe('admin API docs', function () {
    let expect: Chai.ExpectStatic;
    before(async function () {
        const chai = await import('chai');
        expect = chai.expect;
    });
    it('resizes the same-origin frame on content changes and follows outer scrolling without trapping the page', function () {
        const source = fs.readFileSync(path.resolve(__dirname, '../../../../assets/default/default/js/admin-api-docs-bootstrap.js'), 'utf8')
            .replace("import { init } from './redoc.standalone.js';", '');
        const properties: Record<string, string> = {};
        let contentHeight = 4200;
        const mountEvents: Record<string, Function> = {};
        const referenceSections: any[] = [];
        const mount = { addEventListener: (event: string, callback: Function) => mountEvents[event] = callback, removeEventListener: (event: string) => delete mountEvents[event], toggleAttribute: () => {}, querySelectorAll: (selector: string) => selector === '[data-section-id]' ? referenceSections : [], getBoundingClientRect: () => ({ height: contentHeight }), getAttribute: () => '/spec', style: { setProperty: (name: string, value: string) => properties[name] = value } };
        const frame = { style: { height: '' }, getBoundingClientRect: () => ({ top: -1200 }) };
        const listeners: Record<string, Function> = {};
        const cleanup: Record<string, Function> = {};
        let resize: Function;
        let queued: Function;
        let disconnected = false;
        const parent = {
            location: { origin: 'http://portal', hash: '#/users' }, innerHeight: 900, scrollY: 1800, scrollTo: sinon.spy(),
            requestAnimationFrame: (callback: Function) => { queued = callback; return 1; }, cancelAnimationFrame: () => {},
            addEventListener: (event: string, callback: Function) => listeners[event] = callback,
            removeEventListener: (event: string) => delete listeners[event]
        };
        vm.runInNewContext(source, {
            init: () => {}, document: { getElementById: () => mount },
            window: { frameElement: frame, parent, location: parent.location, addEventListener: (event: string, callback: Function) => cleanup[event] = callback, removeEventListener: (event: string) => delete cleanup[event] },
            MutationObserver: class { observe() {} disconnect() {} },
            ResizeObserver: class { constructor(callback: Function) { resize = callback; } observe() {} disconnect() { disconnected = true; } }
        });
        queued!();
        expect(frame.style.height).to.equal('4200px');
        expect(properties['--admin-api-sidebar-offset']).to.equal('1200px');
        contentHeight = 1800;
        resize!(); queued!();
        expect(frame.style.height).to.equal('1800px');
        expect(properties['--admin-api-sidebar-offset']).to.equal('900px');
        parent.innerHeight = 768; listeners.resize(); queued!();
        expect(properties['--admin-api-viewport-height']).to.equal('768px');
        mountEvents.click({ target: { closest: () => ({ getAttribute: () => '#/users', closest: () => null }) }, button: 0 });
        queued!();
        expect(parent.scrollTo.called).to.equal(false);
        referenceSections.push({ getAttribute: () => '/Users', getBoundingClientRect: () => ({ top: 1600 }) });
        resize!(); queued!();
        expect(parent.scrollTo.calledWith({ top: 2200, behavior: 'instant' })).to.equal(true);
        referenceSections[0].getBoundingClientRect = () => ({ top: 1800 });
        queued!();
        expect(parent.scrollTo.lastCall.args[0].top).to.equal(2400);
        // A later operation expansion keeps the heading anchored, until explicit user scroll.
        referenceSections[0].getBoundingClientRect = () => ({ top: 2200 });
        resize!(); queued!();
        expect(parent.scrollTo.lastCall.args[0].top).to.equal(2800);
        const calls = parent.scrollTo.callCount;
        listeners.wheel({ type: 'wheel' });
        referenceSections[0].getBoundingClientRect = () => ({ top: 2600 });
        resize!(); queued!();
        expect(parent.scrollTo.callCount).to.equal(calls);
        cleanup.pagehide();
        expect(mountEvents).to.deep.equal({});
        expect(disconnected).to.equal(true);
        expect(listeners).to.deep.equal({});
    });

    it('keeps the clicked sidebar tag selected until scrolling and collapses other operation panels', function () {
        const source = fs.readFileSync(path.resolve(__dirname, '../../../../assets/default/default/js/admin-api-docs-bootstrap.js'), 'utf8')
            .replace("import { init } from './redoc.standalone.js';", '');
        const events: Record<string, Function> = {};
        const listeners: Record<string, Function> = {};
        let queued: Function;
        const links = ['records', 'export'].map(tag => ({
            getAttribute: () => '#/' + tag, closest: () => ({}),
            toggleAttribute: sinon.spy(), setAttribute: sinon.spy(), removeAttribute: sinon.spy(),
            parentElement: { classList: { contains: () => true, toggle: sinon.spy() } }
        }));
        const operations = ['records', 'export'].map(tag => ({
            getAttribute: () => '/' + tag + '/paths/operation/get', parentElement: { hidden: false }
        }));
        const mount = {
            getAttribute: () => '/spec', toggleAttribute: sinon.spy(), style: { setProperty() {} },
            getBoundingClientRect: () => ({ height: 1200 }),
            addEventListener: (event: string, callback: Function) => events[event] = callback,
            querySelectorAll: (selector: string) => selector.startsWith('.menu-content') ? links : selector.startsWith('.api-content') ? operations : []
        };
        const parent = { location: { origin: 'http://portal' }, innerHeight: 800,
            requestAnimationFrame: (callback: Function) => { queued = callback; return 1; },
            addEventListener: (event: string, callback: Function) => listeners[event] = callback };
        vm.runInNewContext(source, {
            init() {}, document: { getElementById: () => mount },
            window: { frameElement: { style: {}, getBoundingClientRect: () => ({ top: 0 }) }, parent, location: parent.location, addEventListener() {} },
            ResizeObserver: class { observe() {} }, MutationObserver: class { observe() {} }
        });
        events.click({ target: { closest: () => links[1] }, button: 0 }); queued!();
        expect(operations.map(operation => operation.parentElement.hidden)).to.deep.equal([true, false]);
        expect(links[1].setAttribute.calledWith('aria-current', 'location')).to.equal(true);
        expect(links[0].parentElement.classList.toggle.calledWith('admin-api-collapsed', true)).to.equal(true);
        listeners.pointerdown({ type: 'pointerdown' }); queued!();
        expect(mount.toggleAttribute.lastCall.args).to.deep.equal(['data-admin-tag-navigation', true]);
        listeners.scroll(); queued!();
        expect(mount.toggleAttribute.lastCall.args).to.deep.equal(['data-admin-tag-navigation', false]);
        events.click({ target: { closest: () => links[0] }, button: 0 }); queued!();
        expect(operations.map(operation => operation.parentElement.hidden)).to.deep.equal([false, true]);
    });

    it('uses CSSOM style insertion with the response nonce', function () {
        const source = fs.readFileSync(path.resolve(__dirname, '../../../../assets/default/default/js/admin-api-docs-init.js'), 'utf8');
        const viewer: any = {};
        vm.runInNewContext(source, { window: viewer, document: { currentScript: { nonce: 'response-nonce' } } });
        expect(viewer.SC_DISABLE_SPEEDY).to.equal(false);
        expect(viewer.__redboxApiDocsNonce).to.equal('response-nonce');
    });

    it('loads the renderer after the shell has an opportunity to paint', function () {
        const source = fs.readFileSync(path.resolve(__dirname, '../../../../assets/default/default/js/admin-api-docs-load.js'), 'utf8')
            .replace("import('./admin-api-docs-bootstrap.js')", 'load()');
        const frames: Function[] = [];
        const load = sinon.spy();
        vm.runInNewContext(source, { requestAnimationFrame: (callback: Function) => frames.push(callback), load });
        expect(load.called).to.equal(false);
        frames.shift()!();
        expect(load.called).to.equal(false);
        frames.shift()!();
        expect(load.calledOnce).to.equal(true);
    });

    it('retains native section observation for the embedded reference', function () {
        const source = fs.readFileSync(path.resolve(__dirname, '../../../../assets/default/default/js/admin-api-docs-bootstrap.js'), 'utf8')
            .replace("import { init } from './redoc.standalone.js';", '');
        const NativeObserver = class { observe() {} };
        const viewer = { IntersectionObserver: NativeObserver };
        vm.runInNewContext(source, {
            init: () => {}, document: { getElementById: () => ({ getAttribute: () => '/spec' }) }, window: viewer
        });
        expect(viewer.IntersectionObserver).to.equal(NativeObserver);
    });

    for (const references of [false, true]) {
        it(`uses the JSON fast path only without references (references: ${references})`, async function () {
            const spec = { openapi: '3.0.3', info: { title: 'Fixture', version: '1' },
                paths: references ? { '/test': { $ref: './hook.json' } } : {} };
            const render = sinon.spy();
            const fetch = sinon.stub().resolves({ ok: true, json: async () => spec });
            const modules: Record<string, any> = {
                react: { createElement: (type: any, props: any, ...children: any[]) => ({ type, props, children }) },
                'react-dom/client': { createRoot: () => ({ render }) },
                'react-router': { HashRouter: 'router' },
                redoc: { RedocStandalone: 'reference' }, 'redoc/package.json': { version: '3.0.1' }
            };
            const context: any = { require: (name: string) => modules[name], exports: {},
                document: { querySelector: () => null }, window: {}, fetch, setTimeout, clearTimeout };
            const source = fs.readFileSync(path.resolve(__dirname, '../../browser/redoc-standalone.js'), 'utf8');
            vm.runInNewContext(source, context);
            context.exports.init('/spec.json', { fetchSpec: true, disableTelemetry: true }, { attributes: [] });
            await new Promise(resolve => setImmediate(resolve));
            expect(fetch.calledOnceWith('/spec.json')).to.equal(true);
            const props = render.firstCall.args[0].children[0].props;
            expect(props.options.fetchSpec).to.equal(undefined);
            if (references) {
                expect(props.specUrl).to.equal('/spec.json');
                expect(props.options.skipBundle).to.equal(undefined);
            } else {
                expect(props.spec).to.equal(spec);
                expect(props.specUrl).to.equal(undefined);
                expect(props.options.skipBundle).to.equal(true);
            }
        });
    }

    it('uses consistent development and production modes for both asset compilers', function () {
        const configPath = require.resolve('../../src/config/webpack.config');
        const cachedConfig = require.cache[configPath];
        const originalAssetMode = process.env.REDBOX_ASSET_MODE;
        const originalNodeEnv = process.env.NODE_ENV;

        try {
            for (const mode of ['development', 'production']) {
                process.env.REDBOX_ASSET_MODE = mode;
                process.env.NODE_ENV = mode;
                delete require.cache[configPath];
                const config: typeof webpack = require(configPath).webpack;
                const assets = config.config.find(compiler => compiler.name === 'portal-assets')!;
                const docs = config.config.find(compiler => compiler.name === 'api-docs')!;

                expect(assets.mode).to.equal(mode);
                expect(docs.mode).to.equal(mode);
                expect(assets.optimization!.minimize).to.equal(mode === 'production');
                expect(docs.dependencies).to.include(assets.name);
            }
        } finally {
            if (originalAssetMode === undefined) delete process.env.REDBOX_ASSET_MODE;
            else process.env.REDBOX_ASSET_MODE = originalAssetMode;
            if (originalNodeEnv === undefined) delete process.env.NODE_ENV;
            else process.env.NODE_ENV = originalNodeEnv;
            if (cachedConfig) require.cache[configPath] = cachedConfig;
            else delete require.cache[configPath];
        }
    });
});
