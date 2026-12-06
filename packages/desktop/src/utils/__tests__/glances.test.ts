import { describe, expect, it } from "vitest";
import type { HarnessLimits, UsagePoint } from "@/modules/usage";
import { deriveGlances, pickGlance } from "@/utils/glances";

const NOW = Date.UTC(2026, 11, 4, 15);
const HOURS = Array<number>(24).fill(0);

function day(index: number, turns: number, amount = 0): UsagePoint {
  return {
    start: NOW - (6 - index) * 86_400_000,
    turns,
    groups: [],
    total: {
      tokens: {
        input: turns * 10,
        cacheRead: turns * 80,
        cacheWrite: turns * 10,
        output: 0,
        thought: 0,
      },
      cost: amount ? { amount, currency: "USD", type: "currency" } : null,
    },
  };
}

function limits(utilization: number, resetsAt = NOW + 60_000): HarnessLimits {
  return {
    limitsId: "ulm_1",
    harnessId: "claude",
    at: NOW,
    limits: {
      status: "ok",
      usingOverage: null,
      windows: [
        { id: "five_hour", utilization, resetsAt, durationMs: 18_000_000 },
      ],
    },
  };
}

const kinds = (glances: ReturnType<typeof deriveGlances>) =>
  glances.map((glance) => glance.kind);

describe("deriveGlances", () => {
  it("is the day alone on a first day with nothing spent", () => {
    const week = [0, 0, 0, 0, 0, 0, 0].map((turns, i) => day(i, turns));
    expect(
      kinds(deriveGlances({ limits: [], turnsByHour: HOURS, week, now: NOW })),
    ).toEqual(["day"]);
  });

  it("puts a near limit first, then the day, week, cache and spend", () => {
    const week = [3, 0, 5, 0, 0, 2, 4].map((turns, i) => day(i, turns, turns));
    const glances = deriveGlances({
      limits: [limits(0.9)],
      turnsByHour: HOURS,
      week,
      now: NOW,
    });
    expect(kinds(glances)).toEqual(["limit", "day", "week", "cache", "spend"]);
    expect(glances[3]).toMatchObject({ kind: "cache", rate: 0.8 });
    expect(glances[4]).toMatchObject({ today: { amount: 4 } });
    expect(
      glances[4]!.kind === "spend" && glances[4]!.days.map((d) => d.amount),
    ).toEqual([3, 0, 5, 0, 0, 2, 4]);
  });

  it("leaves out a limit that is far off, or one whose window has reset", () => {
    const week = [day(6, 0)];
    const blocked = (resetsAt: number): HarnessLimits => {
      const row = limits(1, resetsAt);
      return { ...row, limits: { ...row.limits, status: "blocked" } };
    };
    for (const row of [limits(0.5), limits(0.95, NOW - 1), blocked(NOW - 1)]) {
      expect(
        kinds(
          deriveGlances({ limits: [row], turnsByHour: HOURS, week, now: NOW }),
        ),
      ).toEqual(["day"]);
    }
  });

  it("keeps a block until its window resets", () => {
    const row = limits(0.2);
    const blocked = {
      ...row,
      limits: { ...row.limits, status: "blocked" as const },
    };
    expect(
      kinds(
        deriveGlances({
          limits: [blocked],
          turnsByHour: HOURS,
          week: [day(6, 0)],
          now: NOW,
        }),
      ),
    ).toEqual(["limit", "day"]);
  });
});

describe("pickGlance", () => {
  const quiet = [3, 0, 5, 0, 0, 2, 4].map((turns, i) => day(i, turns, turns));
  const glances = (week: UsagePoint[], rows: HarnessLimits[] = []) =>
    deriveGlances({ limits: rows, turnsByHour: HOURS, week, now: NOW });

  it("shows a near limit over anything drawn", () => {
    expect(pickGlance(glances(quiet, [limits(0.9)]), 0.99)?.kind).toBe("limit");
  });

  it("doesn't take spend for news, however high", () => {
    const pricey = [...quiet.slice(0, -1), day(6, 4, 20)];
    expect(pickGlance(glances(pricey), 0)?.kind).toBe("day");
  });

  it("shows cache hits when they dropped", () => {
    const cold = [...quiet.slice(0, -1), day(6, 4, 4)];
    cold[6]!.total.tokens = { ...cold[6]!.total.tokens, cacheRead: 0 };
    expect(pickGlance(glances(cold), 0)?.kind).toBe("cache");
  });

  it("otherwise draws one", () => {
    const shown = glances(quiet);
    expect(pickGlance(shown, 0)?.kind).toBe("day");
    expect(pickGlance(shown, 0.99)?.kind).toBe("spend");
  });
});
