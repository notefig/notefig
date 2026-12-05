/**
 * Under the day header, the width of the header: one glance at the day
 * (utils/glances.ts) — by hour, the week, the cache, the spend, or a limit
 * close to running out. Which one is the rows' to say, not the user's: one
 * that is news (a near limit, cache hits down) when there is one, else one
 * drawn at random each time the view mounts.
 *
 * Every glance is the same shape — a title with its figure, then a body
 * of one height — so the skeleton shown while the usage rows load takes
 * exactly the room the glance will.
 */
import { useMemo, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { cn } from "@notefig/ui/utils";
import {
  duration,
  Meter,
  until,
  utilizationColor,
} from "@/components/agent/usage-settings";
import { pickGlance, type Glance, type GlanceKind } from "@/utils/glances";
import { formatCost } from "@/utils/usage-format";

const GLANCE_KEYS: Record<GlanceKind, string> = {
  limit: "glanceLimit",
  day: "glanceDay",
  week: "glanceWeek",
  cache: "glanceCache",
  spend: "glanceSpend",
};

/** The body's height, whatever the glance: bars and their axis. */
const BODY_CLASS = "flex h-[2.375rem] flex-col justify-end gap-1";
const FRAME_CLASS = "mt-3 flex flex-col gap-1.5";
const TITLE_CLASS = "flex h-[0.9375rem] min-w-0 items-center gap-2";

export function DayGlance({
  glances,
  now,
  labelOf,
}: {
  /** Null while the usage rows load. */
  glances: Glance[] | null;
  now: number;
  /** A harness's name. */
  labelOf: (harnessId: string) => string;
}) {
  // Drawn once per mount.
  const [draw] = useState(Math.random);
  if (glances === null) return <GlanceSkeleton />;
  const glance = pickGlance(glances, draw);
  if (!glance) return null;
  return (
    <div data-glance={glance.kind} className={FRAME_CLASS}>
      <GlanceTitle glance={glance} labelOf={labelOf} />
      <div className={BODY_CLASS}>
        <GlanceBody glance={glance} now={now} />
      </div>
    </div>
  );
}

function GlanceSkeleton() {
  return (
    <div aria-hidden="true" data-glance-loading className={FRAME_CLASS}>
      <span className={TITLE_CLASS}>
        <span className="h-2 w-16 animate-pulse rounded-sm bg-foreground/[0.07]" />
      </span>
      <span
        className={cn(
          BODY_CLASS,
          "animate-pulse rounded-md bg-foreground/[0.05]",
        )}
      />
    </div>
  );
}

const percent = (rate: number) => `${Math.round(rate * 100)}%`;

/** What the glance is, and its figure on the right. */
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
        TITLE_CLASS,
        "text-[0.625rem]",
        limit ? "text-warning" : "text-muted-foreground",
      )}
    >
      <span className="min-w-0 flex-1 truncate font-medium">{title}</span>
      <GlanceFigure glance={glance} />
    </span>
  );
}

function GlanceFigure({ glance }: { glance: Glance }) {
  const { t } = useTranslation();
  switch (glance.kind) {
    case "limit":
      return glance.window ? (
        <Figure>{percent(glance.window.utilization)}</Figure>
      ) : null;
    case "cache":
      return (
        <Figure
          note={
            glance.weekRate !== null &&
            t("glanceCacheWeek", { rate: percent(glance.weekRate) })
          }
        >
          {percent(glance.rate)}
        </Figure>
      );
    case "spend":
      return <Figure>{formatCost(glance.today)}</Figure>;
    default:
      return null;
  }
}

function Figure({ children, note }: { children: ReactNode; note?: ReactNode }) {
  return (
    <span className="flex shrink-0 items-baseline gap-1.5 tabular-nums">
      {note && <span className="text-muted-foreground/70">{note}</span>}
      <span className="text-[0.75rem] font-semibold text-foreground">
        {children}
      </span>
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
      return (
        <DayBars
          days={glance.days.map(({ start, turns }) => ({
            start,
            value: turns,
          }))}
          format={(turns, t) => t("everythingPrompts", { count: turns })}
        />
      );
    case "cache":
      return (
        <DayBars
          days={glance.days.map(({ start, rate }) => ({
            start,
            value: rate ?? 0,
          }))}
          peak={1}
          format={percent}
        />
      );
    case "spend":
      return (
        <DayBars
          days={glance.days.map(({ start, amount }) => ({
            start,
            value: amount,
          }))}
          format={(amount) => formatCost({ ...glance.today, amount })}
        />
      );
  }
}

/** The fullest window's meter, its length and when it resets. */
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

/** A bar's share of the row's height; an empty one keeps a sliver, a
 *  small one a little more. */
function barHeight(value: number, peak: number): string {
  return value > 0 ? `max(3px, ${(value / peak) * 100}%)` : "2px";
}

/** Bars scaled to `peak` (else the tallest); the current one dark, later
 *  ones faint. */
function Bars({
  values,
  current,
  peak,
  titleOf,
}: {
  values: number[];
  current: number;
  peak?: number;
  titleOf: (index: number) => string;
}) {
  const top = peak ?? Math.max(1e-9, ...values);
  return (
    <div
      aria-hidden="true"
      className="flex h-[1.375rem] shrink-0 items-end gap-[2px]"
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
          style={{ height: barHeight(value, top) }}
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
    <div className="relative h-3 shrink-0 text-[0.59375rem] leading-3 text-muted-foreground/60">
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
  // One formatter for every bar: making one per label is what costs.
  const hours = useMemo(
    () => new Intl.DateTimeFormat(i18n.language, { hour: "numeric" }),
    [i18n.language],
  );
  const hourLabel = (hour: number) =>
    hours.format(new Date(now).setHours(hour, 0, 0, 0));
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

type Translate = (key: string, options?: Record<string, unknown>) => string;

/** The last seven days, today last, one value each. */
function DayBars({
  days,
  peak,
  format,
}: {
  days: { start: number; value: number }[];
  peak?: number;
  format: (value: number, t: Translate) => string;
}) {
  const { t, i18n } = useTranslation();
  const weekdays = useMemo(
    () => ({
      narrow: new Intl.DateTimeFormat(i18n.language, { weekday: "narrow" }),
      long: new Intl.DateTimeFormat(i18n.language, { weekday: "long" }),
    }),
    [i18n.language],
  );
  const weekday = (start: number, style: "narrow" | "long") =>
    weekdays[style].format(start);
  return (
    <>
      <Bars
        values={days.map((day) => day.value)}
        current={days.length - 1}
        peak={peak}
        titleOf={(index) =>
          `${weekday(days[index]!.start, "long")} · ${format(days[index]!.value, t)}`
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
