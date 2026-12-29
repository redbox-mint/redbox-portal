import type express from 'express';
import type { RequestHandler } from 'express';
import { trackHttpRequestWork } from '../../middleware/requestLifetime';
/** Retain returned work independently from response finish/abort. Express 5 owns error dispatch. */
export function httpAction(
  action: (req: express.Request, res: express.Response, next: express.NextFunction) => Promise<void>
): RequestHandler {
  return (req, res, next) => {
    const work = Promise.resolve().then(() => action(req, res, next));
    trackHttpRequestWork(req, work);
    void work.catch(error => next(error || new Error('Rejected promise')));
  };
}
