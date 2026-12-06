/**
 * The top of the Everything view: the day by name, what waits on the user
 * beside it, what the day has added up to — prompts, what runs — and a
 * glance at it (day-glance.tsx): by hour, the week, the cache, the spend,
 * or a limit close to running out.
 *
 * The numbers are the usage module's (modules/usage), which counts every
 * settled turn per hour and keeps each harness's limits; what waits and
 * runs is the places below.
 */
import { useTranslation } from "react-i18next";
import { useHarnessLabels } from "@/modules/agents/react";
import {
  useHarnessLimits,
  useUsagePattern,
  useUsageSeries,
} from "@/modules/usage/react";
import { deriveGlances, type Glance } from "@/utils/glances";
import { StatusGlyph } from "@/components/agent/status-glyph";
import { DayGlance } from "./day-glance";

const WEEK_DAYS = 7;

export function startOfDay(at: number): number {
  const day = new Date(at);
  day.setHours(0, 0, 0, 0);
  return day.getTime();
}

export interface DayCounts {
  waiting: number;
  running: number;
}

/** The header over today's usage and the harnesses' limits. */
export function DayHeader({ counts }: { counts: DayCounts }) {
  const now = Date.now();
  const from = startOfDay(now);
  // The next local midnight, not 24 hours on: a clock change makes a day
  // 23 or 25 hours long.
  const to = new Date(from).setDate(new Date(from).getDate() + 1);
  const pattern = useUsagePattern({
    from,
    to,
    groupBy: "harness",
  });
  const week = useUsageSeries({
    from: new Date(from).setDate(new Date(from).getDate() - (WEEK_DAYS - 1)),
    to,
    grain: "day",
    groupBy: "harness",
  });
  const limits = useHarnessLimits();
  const turnsByHour = pattern.hours.map((hour) => hour.turns);
  return (
    <DayHeaderView
      now={now}
      prompts={Math.round(turnsByHour.reduce((sum, turns) => sum + turns, 0))}
      counts={counts}
      // Picked once the week is read, so the pick isn't made on a day alone.
      glances={
        week.loading
          ? null
          : deriveGlances({ limits, turnsByHour, week: week.points, now })
      }
      labelOf={useHarnessLabels()}
    />
  );
}

export function DayHeaderView({
  now,
  prompts,
  counts,
  glances,
  labelOf,
}: {
  now: number;
  /** Prompts sent today. */
  prompts: number;
  counts: DayCounts;
  /** Null while the usage rows load. */
  glances: Glance[] | null;
  labelOf: (harnessId: string) => string;
}) {
  const { i18n } = useTranslation();
  const format = (options: Intl.DateTimeFormatOptions) =>
    new Intl.DateTimeFormat(i18n.language, options).format(now);
  return (
    <header data-day-header className="flex shrink-0 flex-col px-2 pb-1 pt-1">
      <div className="flex min-w-0 items-baseline gap-2">
        <span className="text-[0.9375rem] font-semibold">
          {format({ weekday: "long" })}
        </span>
        <span className="min-w-0 flex-1 truncate text-[0.65625rem] text-muted-foreground/80">
          {format({ month: "short", day: "numeric" })}
        </span>
      </div>
      <DayStats
        waiting={counts.waiting}
        prompts={prompts}
        running={counts.running}
      />
      <DayGlance glances={glances} now={now} labelOf={labelOf} />
    </header>
  );
}

/** What the day has added up to, led by what waits on the user (in the
 *  warning colour). */
function DayStats({
  waiting,
  prompts,
  running,
}: {
  waiting: number;
  prompts: number;
  running: number;
}) {
  const { t } = useTranslation();
  const stats = [
    prompts > 0 && t("everythingPrompts", { count: prompts }),
    running > 0 && t("everythingRunning", { count: running }),
  ].filter(Boolean);
  return (
    <span className="mt-0.5 flex min-w-0 items-center gap-1.5 text-[0.65625rem] text-muted-foreground">
      {waiting > 0 && (
        <span className="flex shrink-0 items-center gap-1 font-medium text-warning">
          <StatusGlyph state="attention-error" />
          {t("everythingWaiting", { count: waiting })}
        </span>
      )}
      {waiting > 0 && stats.length > 0 && <span aria-hidden="true">·</span>}
      <span className="min-w-0 truncate">
        {stats.length > 0
          ? stats.join(" · ")
          : waiting === 0 && t("everythingQuietDay")}
      </span>
    </span>
  );
}
