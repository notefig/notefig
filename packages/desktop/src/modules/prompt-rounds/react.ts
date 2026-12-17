/**
 * Prompt rounds from React.
 */
import { useMemo } from "react";
import { eq, useLiveQuery } from "@tanstack/react-db";
import type { StoredRound } from "@notefig/widgets";
import { useOpenWorkspaces } from "@/modules/workspaces/react";
import { derivePromptRounds, storedRoundOf, type PromptRound } from "./prompt-rounds";
import { useCore } from "@notefig/core/react";

/**
 * The prompt rounds across every open workspace: live ones first, then the
 * most recent, capped at `limit`.
 */
export function usePromptRounds(limit: number): PromptRound[] {
  const { promptRounds, agentStore: store } = useCore();
  const rounds = promptRounds.collection;
  const { data: rows = [] } = useLiveQuery((q) => q.from({ round: rounds }));
  const { data: turns = [] } = useLiveQuery((q) =>
    q.from({ turn: store.turns }),
  );
  const openWorkspaces = useOpenWorkspaces();
  return useMemo(
    () => derivePromptRounds(rows, openWorkspaces, turns).slice(0, limit),
    [rows, openWorkspaces, turns, limit],
  );
}

/** A turn's recorded round, as it changes; one row, by key. */
export function useStoredRound(turnId: string | null): StoredRound | undefined {
  const { promptRounds } = useCore();
  // A sentinel id keeps the query unconditional, matching nothing.
  const key = turnId ?? " none";
  const { data: rows = [] } = useLiveQuery(
    (q) => q.from({ round: promptRounds.collection }).where(({ round }) => eq(round.turnId, key)),
    [key],
  );
  const row = rows[0];
  return useMemo(() => (row ? storedRoundOf(row) : undefined), [row]);
}

/** The newest round recorded under a widget's id, as it changes (none for
 *  a null id). */
export function useWidgetRound(widgetId: string | null): StoredRound | undefined {
  const { promptRounds } = useCore();
  const key = widgetId ?? " none";
  const { data: rows = [] } = useLiveQuery(
    (q) => q.from({ round: promptRounds.collection }).where(({ round }) => eq(round.blobId, key)),
    [key],
  );
  const newest = rows.reduce<(typeof rows)[number] | undefined>(
    (last, row) => (!last || row.startedAt > last.startedAt ? row : last),
    undefined,
  );
  return useMemo(() => (newest ? storedRoundOf(newest) : undefined), [newest]);
}
