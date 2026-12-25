import { resolveSiteTitle } from './siteTitle';
import { inspect } from 'node:util';
import { sailsViewLocals } from '../CoreController';

declare module 'express-serve-static-core' {
    interface Response {
        ok(data?: unknown, options?: string | { view?: string }): Response;
    }
}

/**
 * 200 (OK) Response
 *
 * Usage:
 * return res.ok();
 * return res.ok(data);
 * return res.ok(data, 'auth/login');
 *
 * @param  {Object} data
 * @param  {String|Object} options
 *          - pass string to render specified view
 */
export function ok(this: { req: Sails.Req, res: Sails.Res }, data?: unknown, options?: string | { view?: string }) {

    // Get access to `req`, `res`, & `sails`
    const req = this.req;
    const res = this.res;
    const sails = req._sails as Sails.Application;
    const siteTitle = resolveSiteTitle('Site', req.options?.locals as Record<string, unknown> | undefined);

    sails.log.silly('res.ok() :: Sending 200 ("OK") response');

    // Set status code
    res.status(200);

    // If appropriate, serve data as JSON(P)
    // If views are disabled, revert to json
    if (req.wantsJSON || sails.config.hooks.views === false) {
        return res.json(data);
    }

    // If second argument is a string, we take that to mean it refers to a view.
    // If it was omitted, use an empty object (`{}`)
    options = (typeof options === 'string') ? { view: options } : options || {};

    // Attempt to prettify data for views, if it's a non-error object
    let viewData = data;
    if (!(viewData instanceof Error) && 'object' == typeof viewData) {
        try {
            viewData = inspect(data, { depth: null });
        }
        catch (_e) {
            viewData = undefined;
        }
    }

    // If a view was provided in options, serve it.
    // Otherwise try to guess an appropriate view, or if that doesn't
    // work, just send JSON.
    // If a view was provided in options, serve it.
    // Otherwise try to guess an appropriate view, or if that doesn't
    // work, just send JSON.
    res.locals = res.locals || {};
    Object.assign(res.locals, sailsViewLocals(req));
    if (options.view) {
        return res.view(options.view, { data: viewData, title: siteTitle });
    }

    // If no second argument provided, try to serve the implied view,
    // but fall back to sending JSON(P) if no view can be inferred.
    else return res.guessView({ data: viewData, title: siteTitle }, function couldNotGuessView() {
        return res.json(data);
    });

};
