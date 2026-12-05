import { useState } from "react";
import { OrbLoader, type OrbState } from "@notefig/ui/orb-loader";
import { cn } from "@notefig/ui/utils";
import type { AgentTaskRow, AgentTurnStatus } from "@/modules/agents/react";
import type { StatusMark } from "@/adapters/platform-adapter.interface";
import type { AttentionKind } from "@/utils/attention";

/**
 * The sidebar's rendering of `StatusMark` — one vocabulary for "what state
 * is this agent thing in", wherever a row lists a session, a prompt round
 * or something waiting on the user: the sessions panel, the Everything view
 * and the platform's outside-the-window view all draw from it, so a spinner
 * means the same thing in each. Deliberately quiet — a hairline ring for
 * anything settled, a filled dot for anything asking, a thin orb for
 * anything moving — so a list of them reads as text, not
 * as an icon strip.
 */
export type StatusGlyphState = StatusMark;

type GlyphSpec =
  | { shape: "orb"; orb: OrbState; tone: string; size?: string; pace?: number }
  | { shape: "ring" | "dot"; tone: string; news?: true };

const GLYPHS: Record<StatusGlyphState, GlyphSpec> = {
  // The thinking orb: "connecting" while the harness spawns and shakes
  // hands, then the sweeping globe ("searching") once a turn is running —
  // calmer in a list than the prompt widget's own "working" orbits.
  starting: { shape: "orb", orb: "connecting", tone: "text-muted-foreground" },
  // The globe fills its square where the orbits don't: drawn a size down
  // to sit level with the rings and dots around it, and at half speed —
  // what runs is no business of the user's, so it shouldn't catch the
  // eye before what asks for them does.
  running: {
    shape: "orb",
    orb: "searching",
    tone: "text-foreground",
    size: "0.5625rem",
    pace: 0.5,
  },
  queued: { shape: "ring", tone: "text-warning" },
  idle: { shape: "ring", tone: "text-muted-foreground/70" },
  done: { shape: "ring", tone: "text-muted-foreground/70" },
  cancelled: { shape: "ring", tone: "text-muted-foreground/70" },
  // News — what waits on the user, and a reply not yet read — sends a
  // ring out every few seconds for as long as it is news (`news`): it,
  // not what runs, should catch the eye.
  error: { shape: "dot", tone: "text-warning", news: true },
  unavailable: { shape: "dot", tone: "text-warning", news: true },
  auth: { shape: "dot", tone: "text-warning", news: true },
  "attention-bau": { shape: "dot", tone: "text-success", news: true },
  "attention-error": { shape: "dot", tone: "text-warning", news: true },
};

export function StatusGlyph({
  state,
  className,
}: {
  state: StatusGlyphState;
  className?: string;
}) {
  const spec = GLYPHS[state];
  const settled = useSettled(state);
  if (spec.shape === "orb") {
    return (
      <span
        aria-hidden="true"
        data-status-glyph={state}
        className={cn(
          "flex size-3 shrink-0 items-center justify-center",
          spec.tone,
          className,
        )}
      >
        <OrbLoader
          state={spec.orb}
          size={spec.size ?? "0.75rem"}
          pace={spec.pace}
        />
      </span>
    );
  }
  return (
    <span
      aria-hidden="true"
      data-status-glyph={state}
      className={cn(
        "relative size-1.5 shrink-0 rounded-full",
        spec.shape === "dot" ? "bg-current" : "border border-current",
        spec.tone,
        className,
      )}
    >
      {(spec.news || settled > 0) && (
        <span
          // Keyed by the settle, so each one plays it again.
          key={settled}
          className={cn(
            "absolute inset-0 rounded-full opacity-0 motion-reduce:hidden",
            // News rings on, in its own colour; a settle rings once, in the
            // text colour — a settled ring's muted grey would barely show.
            spec.news
              ? "animate-attention-pulse bg-current"
              : "animate-settle-pulse bg-foreground",
          )}
        />
      )}
    </span>
  );
}

/** How many times this glyph has stopped moving — gone from an orb to a
 *  ring or a dot — since it mounted: a turn finishing pulses once, even
 *  when it was read as it finished (a ring, not news). What was already
 *  settled when the list mounted doesn't. */
function useSettled(state: StatusGlyphState): number {
  const [previous, setPrevious] = useState(state);
  const [settled, setSettled] = useState(0);
  if (previous !== state) {
    setPrevious(state);
    if (GLYPHS[previous].shape === "orb" && GLYPHS[state].shape !== "orb")
      setSettled((count) => count + 1);
  }
  return settled;
}

const TASK_GLYPH: Record<AgentTaskRow["status"], StatusGlyphState> = {
  starting: "starting",
  running: "running",
  idle: "idle",
  // A restored session is a normal (idle-equivalent) session whose runtime
  // revives on first interaction (MET-54).
  restored: "idle",
  cancelled: "cancelled",
  error: "error",
  unavailable: "unavailable",
};

/** A session's glyph: sign-in blocks everything else, then the status. */
export function taskGlyphState(
  task: Pick<AgentTaskRow, "status" | "authRequired">,
): StatusGlyphState {
  return task.authRequired ? "auth" : TASK_GLYPH[task.status];
}

const TURN_GLYPH: Record<AgentTurnStatus, StatusGlyphState> = {
  running: "running",
  queued: "queued",
  completed: "done",
  cancelled: "cancelled",
  error: "error",
};

export function turnGlyphState(status: AgentTurnStatus): StatusGlyphState {
  return TURN_GLYPH[status];
}

export function attentionGlyphState(kind: AttentionKind): StatusGlyphState {
  return `attention-${kind}`;
}
