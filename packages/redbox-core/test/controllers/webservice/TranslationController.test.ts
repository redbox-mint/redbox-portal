import {createSinonStubLogger} from "../../logger.test";

let expect: Chai.ExpectStatic;
import("chai").then(mod => expect = mod.expect);
import * as sinon from 'sinon';
import { Controllers } from '../../../src/controllers/webservice/TranslationController';

function makeReq(req: Record<string, unknown>): Sails.Req {
    return {
        ...req,
        apiRequest: (req.apiRequest as Sails.Req['apiRequest']) ?? {
            params: (req.params ?? {}) as Record<string, unknown>,
            query: (req.query ?? {}) as Record<string, unknown>,
            body: req.body,
            files: (req.files as Record<string, unknown[]>) ?? {},
        },
    } as Sails.Req;
}

describe('Webservice TranslationController', () => {
    let controller: Controllers.Translation;

    beforeEach(() => {
        (global as any).sails = {
            services: {
                brandingservice: {
                    getBrandNameFromReq: sinon.stub().returns('default'),
                    getBrand: sinon.stub().returns({ id: 'default' }),
                },
                i18nentriesservice: {
                    setBundle: sinon.stub().resolves({ id: 'bundle-1' }),
                },
                translationservice: {
                    reloadResources: sinon.stub(),
                },
            },
            log: createSinonStubLogger(sinon),
        };
        Object.assign(global, {
            RolesService: { getAdminFromBrand: () => ({ id: 'default-admin' }) },
            UsersService: { hasRole: (user: { roles: string[] }, role: { id: string }) => user.roles.includes(role.id) },
        });
        controller = new Controllers.Translation();
        (global as any).BrandingService = (global as any).sails.services.brandingservice;
        (global as any).I18nEntriesService = (global as any).sails.services.i18nentriesservice;
        (global as any).TranslationService = (global as any).sails.services.translationservice;
    });

    afterEach(() => {
        sinon.restore();
        Reflect.deleteProperty(global, 'RolesService');
        Reflect.deleteProperty(global, 'UsersService');
        delete (global as any).BrandingService;
        delete (global as any).I18nEntriesService;
        delete (global as any).TranslationService;
        delete (global as any).sails;
    });

    for (const action of ['listEntries', 'getEntry', 'setEntry', 'deleteEntry', 'getBundle', 'setBundle', 'updateBundleEnabled'] as const) {
        it('denies anonymous, foreign-brand and non-admin access to ' + action, async () => {
            const send = sinon.stub(controller, 'sendResp');
            for (const user of [undefined, { roles: ['other-admin'] }, { roles: ['librarian'] }]) {
                await controller[action](makeReq({ user }), {} as Sails.Res);
                expect(send.lastCall.args[2]).to.include({ status: 403 });
                send.resetHistory();
            }
        });
    }

    it('preserves false query params when setting a bundle', async () => {
        const req = makeReq({
            user: { roles: ['default-admin'] },
            params: { locale: 'en', namespace: 'translation' },
            query: { splitToEntries: false, overwriteEntries: false },
            body: { data: { greeting: 'hello' } },
        });
        const res = {} as Sails.Res;
        const apiRespond = sinon.stub(controller as any, 'apiRespond');

        await controller.setBundle(req, res);

        expect((global as any).I18nEntriesService.setBundle.calledOnce).to.be.true;
        expect((global as any).I18nEntriesService.setBundle.firstCall.args[5]).to.deep.equal({
            splitToEntries: false,
            overwriteEntries: false,
        });
        expect(apiRespond.calledOnce).to.be.true;
    });
});
