import { describe, expect, it } from "vitest";
import i18n from "@/utils/intl";
import type { CredentialSource } from "@/adapters/platform-adapter.interface";

// Every way a remote signs in, as the Rust `Source` serializes it.
const SOURCES: Record<CredentialSource, true> = {
  stored: true,
  account: true,
  git: true,
  "github-cli": true,
  "gitlab-cli": true,
};

describe("credential source strings", () => {
  it.each(Object.keys(SOURCES))("names %s in Sync settings, the palette and Git accounts", (source) => {
    expect(i18n.exists(`syncCredential-${source}`)).toBe(true);
    expect(i18n.exists(`gitCredential_${source.replace("-", "_")}`)).toBe(true);
    if (source !== "stored") expect(i18n.exists(`gitAccountFrom-${source}`)).toBe(true);
  });
});
