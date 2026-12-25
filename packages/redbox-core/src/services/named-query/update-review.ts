import * as domain from './owned-review';
export * from './owned-review';

export function confirmationSecret() {
  const session = sails.config.session;
  return (session && typeof session.secret === 'string' && session.secret) || sails.config.recordGraphql?.cursorSecret;
}

export function updateConfirmation(...args: Parameters<typeof domain.updateConfirmation>) {
  return domain.updateConfirmation(args[0], args[1], args[2], args[3], args[4], confirmationSecret());
}
