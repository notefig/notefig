/**
 * The perf suite in WebKit — the engine the app ships in, where layout
 * costs differ from Chrome's. Local only: the page is a Mac one here, so
 * Mod is Meta (PERF_MOD=Meta for the specs that read it). actions.spec.ts
 * presses Control, which a Mac page ignores, so it is left out.
 */
import { devices } from "@playwright/test";
import base from "./playwright.perf.config";
export default {
  ...base,
  projects: [
    {
      name: "perf",
      testMatch: /perf\/.*\.spec\.ts/,
      testIgnore: /perf\/actions\.spec\.ts/,
      use: { ...devices["Desktop Safari"] },
    },
  ],
};
