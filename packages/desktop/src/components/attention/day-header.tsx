/**
 * The top of the Everything view: today, what it has added up to — what
 * waits on the user, how many prompts, in how many projects, what runs and
 * what is new — and the day hour by hour, the current hour dark.
 *
 * The hours are the usage time series (modules/usage), which already
 * counts every settled turn per hour; the rest is the places below.
 */
import { useTranslation } from "react-i18next";
import { cn } from "@notefig/ui/utils";
import { useUsagePattern } from "@/modules/usage/react";

const DAY_MS = 24 * 3_600_000;

export function startOfDay(at: number): number {
  const day = new Date(at);
  day.setHours(0, 0, 0, 0);
  return day.getTime();
}

export interface DayCounts {
  waiting: number;
  running: number;
  fresh: number;
  /** Projects worked in today. */
  projects: number;
}

/** The header over the usage series for today. */
export function DayHeader({ counts }: { counts: DayCounts }) {
  const now = Date.now();
  const from = startOfDay(now);
  const pattern = useUsagePattern({
    from,
    to: from + DAY_MS,
    groupBy: "harness",
  });
  return (
    <DayHeaderView
      now={now}
      turnsByHour={pattern.hours.map((hour) => hour.turns)}
      counts={counts}
    />
  );
}

/** The bar's tallest hour, in px; an hour with nothing keeps a sliver. */
const BAR_PX = 22;
const EMPTY_PX = 2;

export function DayHeaderView({
  now,
  turnsByHour,
  counts,
}: {
  now: number;
  /** 24 local hours' prompts, midnight first. */
  turnsByHour: number[];
  counts: DayCounts;
}) {
  const { t, i18n } = useTranslation();
  const date = new Intl.DateTimeFormat(i18n.language, {
    weekday: "long",
    month: "short",
    day: "numeric",
  }).format(now);
  return (
    <header data-day-header className="flex shrink-0 flex-col px-2 pb-1 pt-1">
      <div className="flex items-baseline gap-2">
        <span className="text-[0.875rem] font-semibold">
          {t("everythingToday")}
        </span>
        <span className="truncate text-[0.65625rem] text-muted-foreground/80">
          {date}
        </span>
      </div>
      <DayStats
        counts={counts}
        prompts={Math.round(turnsByHour.reduce((sum, turns) => sum + turns, 0))}
      />
      <HourBar now={now} turnsByHour={turnsByHour} />
    </header>
  );
}

/** What waits on the user, in the warning colour, then what the day has
 *  added up to. */
function DayStats({ counts, prompts }: { counts: DayCounts; prompts: number }) {
  const { t } = useTranslation();
  const stats = [
    prompts > 0 && t("everythingPrompts", { count: prompts }),
    counts.projects > 0 && t("everythingProjects", { count: counts.projects }),
    counts.running > 0 && t("everythingRunning", { count: counts.running }),
    counts.fresh > 0 && t("everythingNew", { count: counts.fresh }),
  ].filter(Boolean);
  const waiting = counts.waiting > 0;
  return (
    <div className="mt-1 flex min-w-0 flex-wrap items-center gap-x-1.5 text-[0.65625rem] text-muted-foreground">
      {waiting && (
        <span className="flex items-center gap-1 font-medium text-warning">
          <span className="size-1.5 rounded-full bg-current" />
          {t("everythingWaiting", { count: counts.waiting })}
        </span>
      )}
      {waiting && stats.length > 0 && <span aria-hidden="true">·</span>}
      <span className="truncate">
        {stats.length > 0
          ? stats.join(" · ")
          : !waiting && t("everythingQuietDay")}
      </span>
    </div>
  );
}

function hourTone(hour: number, hourNow: number): string {
  if (hour === hourNow) return "bg-foreground";
  return hour > hourNow ? "bg-border/50" : "bg-border";
}

/** The day hour by hour, scaled to its busiest hour, the current one dark;
 *  later hours faint. */
function HourBar({ now, turnsByHour }: { now: number; turnsByHour: number[] }) {
  const { t, i18n } = useTranslation();
  const hourNow = new Date(now).getHours();
  const peak = Math.max(1, ...turnsByHour);
  const hourLabel = (hour: number) =>
    new Intl.DateTimeFormat(i18n.language, { hour: "numeric" }).format(
      new Date(now).setHours(hour, 0, 0, 0),
    );
  return (
    <>
      <div
        aria-hidden="true"
        className="mt-2.5 flex items-end gap-[2px]"
        style={{ height: BAR_PX }}
      >
        {turnsByHour.map((turns, hour) => (
          <span
            key={hour}
            title={`${hourLabel(hour)} · ${t("everythingPrompts", { count: Math.round(turns) })}`}
            className={cn("flex-1 rounded-[1.5px]", hourTone(hour, hourNow))}
            style={{
              height:
                turns > 0
                  ? Math.max(EMPTY_PX + 1, (turns / peak) * BAR_PX)
                  : EMPTY_PX,
            }}
          />
        ))}
      </div>
      <div className="relative mt-1 h-3 text-[0.59375rem] text-muted-foreground/60">
        {[6, 12, 18].map((hour) => (
          <span
            key={hour}
            className="absolute -translate-x-1/2"
            style={{ left: `${((hour + 0.5) / 24) * 100}%` }}
          >
            {hourLabel(hour)}
          </span>
        ))}
      </div>
    </>
  );
}
