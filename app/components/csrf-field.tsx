/** The hidden field every POST form carries, checked against the browser's CSRF cookie (app/lib/csrf.server.ts). */
export const CSRF_FIELD = "csrf";

export function CsrfField({ token }: { token: string }) {
  return <input type="hidden" name={CSRF_FIELD} value={token} />;
}
