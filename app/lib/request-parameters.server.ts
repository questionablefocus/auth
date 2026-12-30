/** Generous for a random `state` or `nonce`, while keeping them out of headers' way. */
export const MOST_OPAQUE_VALUE_LENGTH = 512;

/** The `names` present in `search`, or null if any is repeated (OAuth and OIDC forbid it). Others are ignored. */
export function singleValuedParameters<Name extends string>(
  search: URLSearchParams,
  names: readonly Name[],
): Partial<Record<Name, string>> | null {
  const parameters: Partial<Record<Name, string>> = {};
  for (const name of names) {
    const values = search.getAll(name);
    if (values.length > 1) return null;
    if (values[0] !== undefined) parameters[name] = values[0];
  }
  return parameters;
}

/** A registered URL (an app's callback or post-logout page) with `parameters` added, such as a code and `state`. */
export function urlWithParameters(registeredUrl: string, parameters: Record<string, string>): string {
  const url = new URL(registeredUrl);
  for (const [name, value] of Object.entries(parameters)) url.searchParams.set(name, value);
  return url.href;
}
