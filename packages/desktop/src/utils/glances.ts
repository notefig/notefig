/**
 * Glances — the cards under the Everything view's day header: one view of
 * the day at a time, each from the usage module's rows (modules/usage), and
 * only the ones the rows have something to say for. A limit close to
 * running out, cache hits well down or spend well up is news; the view
 * shows news first (`pickGlance`).
 *
 * A pure function of the rows; nothing here is stored.
 */
import {
  cacheHitRate,
  costType,
  emptyTokens,
  addTokens,
  type Cost,
  type UsageLimitStatus,
  type UsageLimitWindow,
} from "@notefig/shared/agent";
import type { HarnessLimits, UsagePoint } from "@/modules/usage";

/** From here a window is close enough to its limit to be shown. */
const LIMIT_NEAR = 0.75;
/** Under this, today's cache hit rate is news… */
const CACHE_LOW = 0.5;
/** …and so is a rate this far under the week's. */
const CACHE_DROP = 0.15;
/** Today's spend this many times the week's daily average is news. */
const SPEND_RISE = 1.5;

export type Glance =
  | {
      kind: "limit";
      harnessId: string;
      status: UsageLimitStatus;
      /** Its fullest window, when it reports windows. */
      window: UsageLimitWindow | null;
    }
  | { kind: "day"; turnsByHour: number[] }
  | { kind: "week"; days: { start: number; turns: number }[] }
  | {
      kind: "cache";
      rate: number;
      read: number;
      input: number;
      /** The week's rate, today's included. */
      weekRate: number | null;
    }
  | { kind: "spend"; today: Cost; average: Cost | null };

export type GlanceKind = Glance["kind"];

/** A window's use, as of now: one past its reset has started over. */
function usedNow(window: UsageLimitWindow, now: number): number {
  return window.resetsAt !== null && window.resetsAt <= now
    ? 0
    : window.utilization;
}

/** The harness closest to a limit, when one is close or held back. */
function limitGlance(rows: HarnessLimits[], now: number): Glance | null {
  const near = rows
    .map((row) => {
      const window =
        [...row.limits.windows].sort(
          (a, b) => usedNow(b, now) - usedNow(a, now),
        )[0] ?? null;
      const used = window ? usedNow(window, now) : 0;
      const flagged =
        row.limits.status === "warning" || row.limits.status === "blocked";
      return { row, window, used, flagged };
    })
    .filter(({ used, flagged }) => flagged || used >= LIMIT_NEAR)
    .sort((a, b) => b.used - a.used);
  const worst = near[0];
  if (!worst) return null;
  return {
    kind: "limit",
    harnessId: worst.row.harnessId,
    status: worst.row.limits.status,
    window: worst.window,
  };
}

function cacheGlance(week: UsagePoint[]): Glance | null {
  const today = week.at(-1)?.total.tokens;
  const rate = today ? cacheHitRate(today) : null;
  if (!today || rate === null) return null;
  const all = week.reduce(
    (sum, point) => addTokens(sum, point.total.tokens),
    emptyTokens(),
  );
  return {
    kind: "cache",
    rate,
    read: today.cacheRead,
    input: today.input + today.cacheRead + today.cacheWrite,
    weekRate: cacheHitRate(all),
  };
}

/** Today's spend in money, beside the week's other days on average. */
function spendGlance(week: UsagePoint[]): Glance | null {
  const today = week.at(-1)?.total.cost;
  if (!today || costType(today) !== "currency" || today.amount <= 0)
    return null;
  const before = week
    .slice(0, -1)
    .map((point) => point.total.cost)
    .filter((cost): cost is Cost => cost?.currency === today.currency);
  const average =
    before.length > 0
      ? {
          ...today,
          amount:
            before.reduce((sum, cost) => sum + cost.amount, 0) / before.length,
        }
      : null;
  return { kind: "spend", today, average };
}

export function deriveGlances({
  limits,
  turnsByHour,
  week,
  now,
}: {
  limits: HarnessLimits[];
  /** Today's 24 local hours' prompts, midnight first. */
  turnsByHour: number[];
  /** The last seven local days, today last. */
  week: UsagePoint[];
  now: number;
}): Glance[] {
  const days = week.map((point) => ({
    start: point.start,
    turns: point.turns,
  }));
  return [
    limitGlance(limits, now),
    { kind: "day" as const, turnsByHour },
    // The week says something once a day before today had prompts.
    days.slice(0, -1).some((day) => day.turns > 0)
      ? { kind: "week" as const, days }
      : null,
    cacheGlance(week),
    spendGlance(week),
  ].filter((glance): glance is Glance => glance !== null);
}

/** Is the glance news: a near limit, cache hits down, spend up? */
function isNews(glance: Glance): boolean {
  switch (glance.kind) {
    case "limit":
      return true;
    case "cache":
      return (
        glance.rate < CACHE_LOW ||
        (glance.weekRate !== null && glance.rate < glance.weekRate - CACHE_DROP)
      );
    case "spend":
      return (
        glance.average !== null &&
        glance.today.amount > glance.average.amount * SPEND_RISE
      );
    default:
      return false;
  }
}

/** The glance to show: the first that is news, else the one `draw` (in
 *  [0, 1)) lands on. */
export function pickGlance(
  glances: Glance[],
  draw: number,
): Glance | undefined {
  return glances.find(isNews) ?? glances[Math.floor(draw * glances.length)];
}
