import 'express-session';
declare module 'express-session' {
  interface SessionData {
    partyImport?: { token: string; hash: string; expires: number };
    branding: string;
    portal: string;
    user: globalThis.Record<string, unknown>;
    redirUrl: string;
    logoutUrl: string;
    lang: string;
    formRowProofKey?: string;
    authenticated: boolean;
    data: unknown;
    recordRouteForm?: import('../../RecordRouteForm').RecordRouteForm;
    recordRouteFormExpires?: number;
  }
}
