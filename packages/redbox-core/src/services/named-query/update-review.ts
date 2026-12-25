export * from './owned-review';

export function confirmationSecret(config: { session?: { secret?: unknown }; recordGraphql?: { cursorSecret?: string } }) {
  const session = config.session;
  return (session && typeof session.secret === 'string' && session.secret) || config.recordGraphql?.cursorSecret;
}
