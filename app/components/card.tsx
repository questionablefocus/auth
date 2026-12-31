/** The card every page's content sits in. */
export const CARD = "rounded-2xl border border-stone-200 bg-white p-6 shadow-sm";

export const PRIMARY_BUTTON =
  "h-12 rounded-lg bg-stone-900 px-5 font-medium text-white hover:bg-stone-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-stone-900";

/** For actions beside the page's main one, such as signing out. Add a height and padding. */
export const SECONDARY_BUTTON =
  "rounded-lg border border-stone-300 bg-white font-medium hover:bg-stone-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-stone-900";

/** A link from an app that isn't right, refused on our own page rather than followed. */
export function InvalidLinkPage({ heading, children }: { heading: string; children: React.ReactNode }) {
  return (
    <section aria-labelledby="invalid-link" className={CARD}>
      <h1 id="invalid-link" className="text-2xl font-semibold">
        {heading}
      </h1>
      <p className="mt-2 text-stone-700">{children}</p>
    </section>
  );
}
