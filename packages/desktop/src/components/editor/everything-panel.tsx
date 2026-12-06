import { memo, useRef } from "react";
import { useFlip } from "@/hooks/use-flip";
import { useTranslation } from "react-i18next";
import { useLiveQuery, eq } from "@tanstack/react-db";
import { useCore } from "@notefig/core/react";
import { useAgentSessionList } from "@/modules/agents/react";
import { usePromptRounds } from "@/modules/prompt-rounds/react";
import { useRecentDocuments } from "@/modules/recent-documents/react";
import { useAttention } from "@/hooks/use-attention";
import { useSeen } from "@/modules/seen/react";
import { derivePlaces, type Place } from "@/utils/places";
import {
  AllCaughtUp,
  SectionTitle,
} from "@/components/attention/attention-sections";
import { DayHeader, startOfDay } from "@/components/attention/day-header";
import { isActivePlace, PlaceRow } from "@/components/attention/place-row";

/** Quiet places listed, and the recent documents fetched. */
const PLACES_SHOWN = 16;

interface EverythingPanelProps {
  activeTabId: string | null;
}

/**
 * The command-center view over every open workspace: today at a glance on
 * top (what waits on the user, what the day added up to, hour by hour),
 * then the places the user works in — documents and sessions — each with
 * what happened in it. What needs the user, runs or is new happens inside
 * its place, which rises to the top (utils/places.ts).
 */
// Memoized: the shell re-renders on every toggle and resize, and nothing
// here depends on those, only on its own live rows and the active tab.
export const EverythingPanel = memo(function EverythingPanel({
  activeTabId,
}: EverythingPanelProps) {
  const { t } = useTranslation();
  const places = usePlaces();
  // A place that rises (opened, asking, running) glides up, and the rest
  // glide down to make room, instead of the list jumping.
  const list = useRef<HTMLDivElement>(null);
  useFlip(
    list,
    [...places.today, ...places.earlier].map((place) => place.key),
  );

  return (
    <div
      ref={list}
      className="flex min-h-0 flex-1 flex-col overflow-y-auto px-1.5 py-3"
    >
      <DayHeader
        counts={{ waiting: places.waiting, running: places.running }}
      />
      {places.today.length + places.earlier.length === 0 ? (
        <AllCaughtUp />
      ) : (
        <>
          <PlaceList places={places.today} activeTabId={activeTabId} />
          {places.earlier.length > 0 && (
            <section className="flex shrink-0 flex-col pt-4">
              <SectionTitle>{t("everythingEarlier")}</SectionTitle>
              <PlaceList places={places.earlier} activeTabId={activeTabId} />
            </section>
          )}
        </>
      )}
    </div>
  );
});

function PlaceList({
  places,
  activeTabId,
}: {
  places: Place[];
  activeTabId: string | null;
}) {
  return (
    <div className="flex shrink-0 flex-col gap-1 pt-2">
      {places.map((place) => (
        <PlaceRow
          key={place.key}
          place={place}
          active={isActivePlace(place, activeTabId)}
        />
      ))}
    </div>
  );
}

/** `derivePlaces` over the live rows. */
function usePlaces() {
  const core = useCore();
  const attention = useAttention();
  const documents = useRecentDocuments(PLACES_SHOWN);
  // Every round (the module keeps a bounded few): an old one may still wait.
  const rounds = usePromptRounds(Number.POSITIVE_INFINITY);
  // Every session: one opened a while after its last turn ranks by the
  // open, which the session list's own order (last turn) doesn't know.
  const sessions = useAgentSessionList(Number.POSITIVE_INFINITY);
  const seen = useSeen();
  const { data: runningTurns = [] } = useLiveQuery((q) =>
    q
      .from({ turn: core.agentStore.turns })
      .where(({ turn }) => eq(turn.status, "running")),
  );
  return derivePlaces({
    documents,
    rounds,
    sessions,
    runningTurns,
    items: attention.items,
    seen,
    startOfToday: startOfDay(Date.now()),
    limit: PLACES_SHOWN,
  });
}
