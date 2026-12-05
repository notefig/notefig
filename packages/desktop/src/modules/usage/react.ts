/**
 * The usage time series from React: live views over a time range. Each
 * loads only its range's buckets (the collection syncs on demand) and
 * recomputes when they change — when a turn settles, not on every render.
 */
import { useMemo } from "react";
import { and, gte, lt, useLiveQuery } from "@tanstack/react-db";
import { useCore } from "@notefig/core/react";
import { costType } from "@notefig/shared/agent";
import type { UsageReporting } from "@/modules/harness-adapters";
import { startOfHour, type HarnessLimits, type UsageBucket } from "./usage";
import {
  usagePattern,
  usageSeries,
  weekdayTokens,
  type UsageGrain,
  type WeekdayTokens,
  type UsageGroupBy,
  type UsagePattern,
  type UsageScope,
  type UsageSeries,
} from "./series";

type Range = { from: number; to: number };

/** The hourly buckets overlapping [from, to), live, and whether the range
 *  has loaded. Hours are UTC, so a range starting mid-hour (a local
 *  midnight in a half-hour zone) includes that whole hour. */
function useBuckets({ from, to }: Range): {
  data: UsageBucket[];
  loading: boolean;
} {
  const { usage } = useCore();
  // A range inside the last week is read from memory (`recent`); older
  // ones from SQLite.
  const buckets = from >= usage.recentFrom ? usage.recent : usage.buckets;
  const firstHour = startOfHour(from);
  const { data = [], isReady } = useLiveQuery(
    (q) =>
      q
        .from({ bucket: buckets })
        .where(({ bucket }) =>
          and(gte(bucket.hour, firstHour), lt(bucket.hour, to)),
        ),
    [buckets, firstHour, to],
  );
  return { data, loading: !isReady };
}

/** Every harness's last-reported account limits, live. */
export function useHarnessLimits(): HarnessLimits[] {
  const { limits } = useCore().usage;
  const { data = [] } = useLiveQuery((q) => q.from({ row: limits }), [limits]);
  return data;
}

/** What each harness reports about usage, for the views to grey out what a
 *  harness will never fill: what its adapter declares
 *  (`core.harnessAdapters`), overridden by what the loaded series and
 *  limits show it has sent. */
export function useHarnessReporting(
  byHarness: UsageSeries,
  limits: HarnessLimits[],
): (harnessId: string) => UsageReporting {
  const { harnessAdapters } = useCore();
  return useMemo(() => {
    const costSeen = new Set<string>();
    for (const point of byHarness.points) {
      for (const group of point.groups) {
        // Cost in the views' sense is money; a harness billing in credits
        // charts them on its own, never stacked with money.
        if (
          group.usage.cost &&
          costType(group.usage.cost) === "currency" &&
          group.key
        ) {
          costSeen.add(group.key);
        }
      }
    }
    const limitsSeen = new Set(limits.map((row) => row.harnessId));
    return (harnessId) =>
      harnessAdapters.reporting(harnessId, {
        cost: costSeen.has(harnessId),
        limits: limitsSeen.has(harnessId),
      });
  }, [harnessAdapters, byHarness, limits]);
}

/** Usage per local day, week, month or quarter over [from, to), split by
 *  harness or model; one harness's only, given `harnessId`. `loading`
 *  until the range is read: what a view picks by the numbers waits. */
export function useUsageSeries({
  from,
  to,
  harnessId,
  grain,
  groupBy,
}: UsageScope & { grain: UsageGrain; groupBy: UsageGroupBy }): UsageSeries & {
  loading: boolean;
} {
  const { data, loading } = useBuckets({ from, to });
  return useMemo(
    () => ({
      ...usageSeries(data, { from, to, harnessId, grain, groupBy }),
      loading,
    }),
    [data, loading, from, to, harnessId, grain, groupBy],
  );
}

/** The average day over [from, to), hour by hour. */
export function useUsagePattern({
  from,
  to,
  harnessId,
  groupBy,
}: UsageScope & { groupBy: UsageGroupBy }): UsagePattern {
  const { data } = useBuckets({ from, to });
  return useMemo(
    () => usagePattern(data, { from, to, harnessId, groupBy }),
    [data, from, to, harnessId, groupBy],
  );
}

/** Tokens per day of the week over [from, to), per harness. */
export function useWeekdayTokens({
  from,
  to,
  harnessId,
}: UsageScope): WeekdayTokens[] {
  const { data } = useBuckets({ from, to });
  return useMemo(
    () => weekdayTokens(data, { from, to, harnessId }),
    [data, from, to, harnessId],
  );
}
