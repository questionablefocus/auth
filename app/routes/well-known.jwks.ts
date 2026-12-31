import { jwtSigner } from "~/lib/signing-keys.server";

/** The public keys tokens are signed with, for apps to check them. Empty while no signing key is set. */
export async function loader() {
  const keys = (await jwtSigner())?.publishedKeys ?? [];
  return Response.json(
    { keys },
    { headers: { "Cache-Control": keys.length > 0 ? "public, max-age=300" : "no-store" } },
  );
}
