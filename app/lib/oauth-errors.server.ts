type OAuthErrorCode =
  | "invalid_request"
  | "invalid_client"
  | "invalid_grant"
  | "invalid_scope"
  | "unsupported_grant_type"
  | "server_error";

/** An OAuth error response (RFC 6749 5.2). A client that failed to authenticate is told how to (401). */
export function oauthErrorResponse(
  error: OAuthErrorCode,
  description: string,
  status = 400,
  headers: HeadersInit = {},
): Response {
  const responseHeaders = new Headers(headers);
  if (error === "invalid_client") responseHeaders.set("WWW-Authenticate", 'Basic realm="auth"');
  return Response.json({ error, error_description: description }, { status, headers: responseHeaders });
}
