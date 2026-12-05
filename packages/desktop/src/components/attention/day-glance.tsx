/**
 * The card under the day header: one glance at the day (utils/glances.ts)
 * at a time — by hour, the week, the cache, the spend, or a limit close to
 * running out — with a dot for each the rows have something to say for.
 * Which one is shown is the view's own choice, not kept: a limit close to
 * running out when there is one, else one at random each time the view
 * mounts, until the user picks another.
 */
import { useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { cn } from "@notefig/ui/utils";
import {
  duration,
  Meter,
  until,
  utilizationColor,
} from "@/components/agent/usage-settings";
import type { Glance, GlanceKind } from "@/utils/glances";
import { formatCost, formatTokens } from "@/utils/usage-format";

const GLANCE_KEYS: Record<GlanceKind, string> = {
  limit: "glanceLimit",
  day: "glanceDay",
  week: "glanceWeek",
  cache: "glanceCache",
  spend: "glanceSpend",
};

export function DayGlance({
  glances,
  now,
  labelOf,
}: {
  glances: Glance[];
  now: number;
  /** A harness's name. */
  labelOf: (harnessId: string) => string;
}) {
  const [chosen, choose] = useState<GlanceKind | null>(null);
  // Drawn once; the glances it lands on can grow as the usage rows load.
  const [draw] = useState(Math.random);
  const glance =
    glances.find((candidate) => candidate.kind === chosen) ??
    glances.find((candidate) => candidate.kind === "limit") ??
    glances[Math.floor(draw * glances.length)];
  if (!glance) return null;
  return (
    <div
      data-glance={glance.kind}
      className="mt-2.5 flex flex-col gap-2 rounded-lg border border-border/60 px-2.5 pb-2 pt-2"
    >
      <div className="flex min-w-0 items-center gap-2">
        <GlanceTitle glance={glance} labelOf={labelOf} />
        <Pager glances={glances} shown={glance.kind} onChoose={choose} />
      </div>
      <GlanceBody glance={glance} now={now} />
    </div>
  );
}

function GlanceTitle({
  glance,
  labelOf,
}: {
  glance: Glance;
  labelOf: (harnessId: string) => string;
}) {
  const { t } = useTranslation();
  const limit = glance.kind === "limit";
  const title = limit
    ? t(glance.status === "blocked" ? "glanceLimitReached" : "glanceLimit", {
        name: labelOf(glance.harnessId),
      })
    : t(GLANCE_KEYS[glance.kind]);
  return (
    <span
      className={cn(
        "min-w-0 flex-1 truncate text-[0.625rem] font-medium",
        limit ? "text-warning" : "text-muted-foreground",
      )}
    >
      {title}
    </span>
  );
}

/** A dot per glance; the shown one filled. */
function Pager({
  glances,
  shown,
  onChoose,
}: {
  glances: Glance[];
  shown: GlanceKind;
  onChoose: (kind: GlanceKind) => void;
}) {
  const { t } = useTranslation();
  if (glances.length < 2) return null;
  return (
    <span className="flex shrink-0 items-center">
      {glances.map(({ kind }) => (
        <button
          key={kind}
          type="button"
          aria-label={t(
            kind === "limit" ? "glanceLimitPage" : GLANCE_KEYS[kind],
          )}
          aria-pressed={kind === shown}
          onClick={() => onChoose(kind)}
          className="flex size-3.5 items-center justify-center"
        >
          <span
            className={cn(
              "size-[5px] rounded-full transition-colors",
              kind === shown ? "bg-foreground/80" : "bg-foreground/20",
            )}
          />
        </button>
      ))}
    </span>
  );
}

function GlanceBody({ glance, now }: { glance: Glance; now: number }) {
  switch (glance.kind) {
    case "limit":
      return <LimitBody glance={glance} now={now} />;
    case "day":
      return <HourBars now={now} turnsByHour={glance.turnsByHour} />;
    case "week":
      return <WeekBars days={glance.days} />;
    case "cache":
      return <CacheBody glance={glance} />;
    case "spend":
      return <SpendBody glance={glance} />;
  }
}

/** A large figure and what it is out of. */
function Figure({ value, note }: { value: string; note?: ReactNode }) {
  return (
    <span className="flex min-w-0 items-baseline gap-2">
      <span className="text-[1.125rem] font-semibold leading-none tabular-nums">
        {value}
      </span>
      {note && (
        <span className="min-w-0 truncate text-[0.625rem] text-muted-foreground">
          {note}
        </span>
      )}
    </span>
  );
}

function LimitBody({
  glance,
  now,
}: {
  glance: Extract<Glance, { kind: "limit" }>;
  now: number;
}) {
  const { t } = useTranslation();
  const { window } = glance;
  if (!window) {
    return (
      <span className="text-[0.65625rem] text-muted-foreground">
        {t(
          glance.status === "blocked"
            ? "usageLimitBlocked"
            : "usageLimitWarning",
        )}
      </span>
    );
  }
  const note = [
    window.durationMs
      ? t("usageWindow", { duration: duration(window.durationMs) })
      : null,
    window.resetsAt
      ? t("usageResetsIn", { time: until(window.resetsAt, now) })
      : null,
  ]
    .filter(Boolean)
    .join(" · ");
  return (
    <>
      <Figure value={`${Math.round(window.utilization * 100)}%`} />
      <Meter
        fraction={window.utilization}
        color={utilizationColor(window.utilization)}
      />
      <span className="truncate text-[0.625rem] text-muted-foreground">
        {note}
      </span>
    </>
  );
}

function CacheBody({ glance }: { glance: Extract<Glance, { kind: "cache" }> }) {
  const { t } = useTranslation();
  const percent = (rate: number) => `${Math.round(rate * 100)}%`;
  return (
    <>
      <Figure
        value={percent(glance.rate)}
        note={
          glance.weekRate !== null &&
          t("glanceCacheWeek", { rate: percent(glance.weekRate) })
        }
      />
      <Meter fraction={glance.rate} color="var(--success)" />
      <span className="text-[0.625rem] text-muted-foreground">
        {t("glanceCacheRead", {
          read: formatTokens(glance.read),
          input: formatTokens(glance.input),
        })}
      </span>
    </>
  );
}

function SpendBody({ glance }: { glance: Extract<Glance, { kind: "spend" }> }) {
  const { t } = useTranslation();
  return (
    <Figure
      value={formatCost(glance.today)}
      note={
        glance.average &&
        t("glanceSpendAverage", { amount: formatCost(glance.average) })
      }
    />
  );
}

/** The bars' tallest, in px; an empty one keeps a sliver. */
const BAR_PX = 22;
const EMPTY_PX = 2;

function barHeight(value: number, peak: number): number {
  return value > 0 ? Math.max(EMPTY_PX + 1, (value / peak) * BAR_PX) : EMPTY_PX;
}

/** Bars scaled to the tallest; the current one dark, later ones faint. */
function Bars({
  values,
  current,
  titleOf,
}: {
  values: number[];
  current: number;
  titleOf: (index: number) => string;
}) {
  const peak = Math.max(1, ...values);
  return (
    <div
      aria-hidden="true"
      className="flex items-end gap-[2px]"
      style={{ height: BAR_PX }}
    >
      {values.map((value, index) => (
        <span
          key={index}
          title={titleOf(index)}
          className={cn(
            "flex-1 rounded-[1.5px]",
            index === current
              ? "bg-foreground"
              : index > current
                ? "bg-border/50"
                : "bg-border",
          )}
          style={{ height: barHeight(value, peak) }}
        />
      ))}
    </div>
  );
}

/** Labels under bars, each centred on its bar. */
function Axis({
  labels,
}: {
  labels: { at: number; of: number; text: string }[];
}) {
  return (
    <div className="relative -mt-1 h-3 text-[0.59375rem] text-muted-foreground/60">
      {labels.map(({ at, of, text }) => (
        <span
          key={at}
          className="absolute -translate-x-1/2"
          style={{ left: `${((at + 0.5) / of) * 100}%` }}
        >
          {text}
        </span>
      ))}
    </div>
  );
}

/** Today hour by hour. */
function HourBars({
  now,
  turnsByHour,
}: {
  now: number;
  turnsByHour: number[];
}) {
  const { t, i18n } = useTranslation();
  const hourLabel = (hour: number) =>
    new Intl.DateTimeFormat(i18n.language, { hour: "numeric" }).format(
      new Date(now).setHours(hour, 0, 0, 0),
    );
  return (
    <>
      <Bars
        values={turnsByHour}
        current={new Date(now).getHours()}
        titleOf={(hour) =>
          `${hourLabel(hour)} · ${t("everythingPrompts", { count: Math.round(turnsByHour[hour]!) })}`
        }
      />
      <Axis
        labels={[6, 12, 18].map((hour) => ({
          at: hour,
          of: 24,
          text: hourLabel(hour),
        }))}
      />
    </>
  );
}

/** The last seven days, today last. */
function WeekBars({ days }: { days: { start: number; turns: number }[] }) {
  const { t, i18n } = useTranslation();
  const weekday = (start: number, style: "narrow" | "long") =>
    new Intl.DateTimeFormat(i18n.language, { weekday: style }).format(start);
  return (
    <>
      <Bars
        values={days.map((day) => day.turns)}
        current={days.length - 1}
        titleOf={(index) =>
          `${weekday(days[index]!.start, "long")} · ${t("everythingPrompts", { count: days[index]!.turns })}`
        }
      />
      <Axis
        labels={days.map((day, index) => ({
          at: index,
          of: days.length,
          text: weekday(day.start, "narrow"),
        }))}
      />
    </>
  );
}
