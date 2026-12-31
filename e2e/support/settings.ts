/** A setting playwright.config.ts passes to the tests, which fail at once without it rather than call "" later. */
export function requireSetting(name: string): string {
  const value = process.env[name];
  if (!value)
    throw new Error(`${name} isn't set: run the end-to-end tests with \`pnpm e2e\` (playwright.config.ts sets it)`);
  return value;
}
