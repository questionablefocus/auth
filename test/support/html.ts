/** Reading server-rendered pages in tests, as a reader sees them. */

/** HTML's character references, as React writes them: numeric ones, and the five named ones. `&amp;` goes last. */
function decoded(html: string): string {
  return html
    .replaceAll(/&#x([\da-f]+);/gi, (_, hex: string) => String.fromCodePoint(Number.parseInt(hex, 16)))
    .replaceAll(/&#(\d+);/g, (_, decimal: string) => String.fromCodePoint(Number(decimal)))
    .replaceAll("&apos;", "'")
    .replaceAll("&quot;", '"')
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&amp;", "&");
}

function readable(text: string): string {
  return decoded(text.replaceAll("<!-- -->", "")).replaceAll(/\s+/g, " ").trim();
}

/** The text of each element matching `selector`, in page order, with a space wherever an element inside it starts. */
export async function textsOf(html: string, selector: string): Promise<string[]> {
  const texts: string[] = [];
  await new HTMLRewriter()
    .on(selector, {
      element() {
        texts.push("");
      },
      text(chunk) {
        texts[texts.length - 1] += chunk.text;
      },
    })
    .on(`${selector} *`, {
      element() {
        texts[texts.length - 1] += " ";
      },
    })
    .transform(new Response(html))
    .text();
  return texts.map(readable);
}

/** The text of every element matching `selector`, run together. */
export async function textOf(html: string, selector: string): Promise<string> {
  return (await textsOf(html, selector)).join(" ");
}

/** The `attribute` of each element matching `selector`, in page order, as the browser reads it. */
export async function attributesOf(html: string, selector: string, attribute: string): Promise<(string | null)[]> {
  const values: (string | null)[] = [];
  await new HTMLRewriter()
    .on(selector, {
      element(element) {
        const value = element.getAttribute(attribute);
        values.push(value === null ? null : decoded(value));
      },
    })
    .transform(new Response(html))
    .text();
  return values;
}
