import { describe, it, expect } from "vitest";
import { previewLine } from "@/utils/format";

describe("previewLine", () => {
  it("is a reply's first line as plain text", () => {
    // Claude's own reply to "run the attention tests" (claude -p).
    expect(
      previewLine(
        "They pass: all 17 tests in `src/utils/__tests__/attention.test.ts` passed.\n\nThe run also printed…",
      ),
    ).toBe("They pass: all 17 tests in src/utils/__tests__/attention.test.ts passed.");
    expect(previewLine("## **Done.** See [the PR](https://example.com/pr/1)")).toBe(
      "Done. See the PR",
    );
    expect(previewLine("  \n")).toBe("");
  });
});
