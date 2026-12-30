// Importing makes this file a module, so the declaration below adds to Vitest's types rather than replacing them.
// oxlint-disable-next-line import/no-unassigned-import
import "vitest";

declare module "vitest" {
  export interface ProvidedContext {
    /** Where the WorkOS emulator listens (test/global-setup.ts). vitest.config.ts binds it to the Worker as `WORKOS_API_URL`. */
    workosEmulatorUrl: string;
    /** POST here to empty the emulator. Tests run inside workerd, so they can't call `emulator.reset()` themselves. */
    workosEmulatorResetUrl: string;
  }
}
