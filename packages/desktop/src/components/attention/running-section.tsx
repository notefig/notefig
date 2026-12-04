/**
 * What is moving right now, listed open: each running session, how long
 * it has been at it, and the step it is on.
 * A row jumps to it (its widget when it is a widget's round). Nothing
 * running, nothing shown.
 */
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { useLiveQuery, eq } from "@tanstack/react-db";
import type { Core } from "@notefig/core";
import { useCore } from "@notefig/core/react";
import { StatusGlyph } from "@/components/agent/status-glyph";
import { jumpToTask } from "@/components/agent/jump-to-task";
import { useAgentTaskRowsById, type AgentTurn } from "@/modules/agents/react";
import { ProjectTag } from "./attention-item";
import { ARRIVE_CLASS, SectionTitle } from "./attention-sections";
import { workspaceKey } from "@/utils/path";

/** "0:38", "4:12", "1:05:00". */
function formatElapsed(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = String(total % 60).padStart(2, "0");
  return hours > 0
    ? `${hours}:${String(minutes).padStart(2, "0")}:${seconds}`
    : `${minutes}:${seconds}`;
}

/** Ticks once a second while mounted, for elapsed times. */
function useNow(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);
  return now;
}

/** The turn's newest tool call, as the agent titled it ("Edit attention.ts"). */
function currentStep(
  store: Pick<Core["agentStore"], "entriesForTask">,
  turn: Pick<AgentTurn, "taskId" | "turnId">,
): string | undefined {
  return (
    store
      .entriesForTask(turn.taskId)
      .filter(
        (entry) => entry.turnId === turn.turnId && entry.type === "tool_call",
      )
      .sort((a, b) => (a.id < b.id ? -1 : 1))
      .at(-1)?.toolCall?.title ?? undefined
  );
}

/** One running session, as its row shows it. */
export interface RunningRowData {
  key: string;
  title: string;
  workspaceKey?: string;
  /** The tool call it is on ("Edit attention.ts"), when there is one. */
  step?: string;
  startedAt: number;
  onOpen: () => void;
}

/** The turns running now, newest first. */
export function useRunningTurns(): AgentTurn[] {
  const core = useCore();
  const { data: turns = [] } = useLiveQuery((q) =>
    q
      .from({ turn: core.agentStore.turns })
      .where(({ turn }) => eq(turn.status, "running")),
  );
  return [...turns].sort((a, b) => b.startedAt - a.startedAt);
}

/** The running turns as rows, each ticking its elapsed time. */
export function RunningSection({ turns }: { turns: AgentTurn[] }) {
  const core = useCore();
  const now = useNow();
  const tasks = new Map(
    useAgentTaskRowsById(turns.map((turn) => turn.taskId)).map((task) => [
      task.taskId,
      task,
    ]),
  );
  const rows: RunningRowData[] = turns.map((turn) => {
    const task = tasks.get(turn.taskId);
    return {
      key: turn.turnId,
      title: task?.title ?? "",
      workspaceKey: task ? workspaceKey(task.workspacePath) : undefined,
      step: currentStep(core.agentStore, turn),
      startedAt: turn.startedAt,
      onOpen: () => jumpToTask(core, turn.taskId, { turnId: turn.turnId }),
    };
  });
  return <RunningSectionView rows={rows} now={now} />;
}

/** The section, from its rows: nothing when nothing is running. */
export function RunningSectionView({
  rows,
  now,
}: {
  rows: RunningRowData[];
  now: number;
}) {
  const { t } = useTranslation();
  if (rows.length === 0) return null;
  return (
    <section className="flex shrink-0 flex-col pt-1">
      <SectionTitle count={rows.length}>
        {t("attentionRunningTitle")}
      </SectionTitle>
      {rows.map((row) => (
        <button
          key={row.key}
          type="button"
          onClick={row.onOpen}
          className={`flex w-full cursor-pointer items-start gap-2.5 rounded-md px-2 py-2 text-start text-[0.71875rem] transition-colors hover:bg-accent/50 ${ARRIVE_CLASS}`}
        >
          <span className="flex h-4 w-3.5 shrink-0 items-center justify-center">
            <StatusGlyph state="running" />
          </span>
          <span className="flex min-w-0 flex-1 flex-col gap-1">
            <span className="flex min-w-0 items-baseline gap-2">
              <span className="min-w-0 flex-1 truncate">
                {row.title.trim() || t("attentionUntitled")}
              </span>
              <span className="shrink-0 tabular-nums text-[0.65625rem] text-muted-foreground/70">
                {formatElapsed(now - row.startedAt)}
              </span>
            </span>
            <span className="flex min-w-0 items-center gap-1.5 text-[0.65625rem] text-muted-foreground">
              {row.workspaceKey && (
                <ProjectTag workspaceKey={row.workspaceKey} />
              )}
              {row.step && (
                <span className="min-w-0 truncate text-muted-foreground/60">
                  · {row.step}
                </span>
              )}
            </span>
          </span>
        </button>
      ))}
    </section>
  );
}
