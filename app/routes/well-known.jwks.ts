import { jwtSigner } from "~/lib/signing-keys.server";

/** The public keys tokens are signed with, for apps to check them. Empty while no signing key is set. */
export async function loader() {
  return Response.json({ keys: (await jwtSigner())?.publishedKeys ?? [] });
}
