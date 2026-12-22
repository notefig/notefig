/**
 * Session colors (MET-284): a slot maps to its theme token, or to the
 * neutral color when there is none.
 */
import { describe, expect, it } from "vitest";
import { sessionColor } from "../session-color";

describe("sessionColor", () => {
  it("maps a slot to its theme token, and no slot to the neutral color", () => {
    expect(sessionColor(0)).toBe("hsl(var(--session-1))");
    expect(sessionColor(5, 0.25)).toBe("hsl(var(--session-6) / 0.25)");
    expect(sessionColor(undefined)).toBe("hsl(var(--muted-foreground))");
    expect(sessionColor(null, 0.25)).toBe("hsl(var(--muted-foreground) / 0.25)");
  });
});
