import { HttpErrorResponse } from '@angular/common/http';

/** Read either API error envelope without exposing the transport's diagnostic URL. */
export function serverErrorMessage(error: unknown, fallback: string): string {
  const body = (error as { error?: { message?: unknown; errors?: { detail?: unknown }[] } } | null)?.error;
  for (const value of [body?.message, body?.errors?.[0]?.detail]) {
    if (typeof value === 'string' && value.trim()) return value;
  }
  return !(error instanceof HttpErrorResponse) && error instanceof Error && error.message.trim()
    ? error.message
    : fallback;
}
