/**
 * Context compaction, as the agent subsystem tells it apart from the rest
 * of a session: what ACP's own `compaction_update` says, and when a session
 * is full enough that the user should be offered it. How a harness compacts
 * — its command, a vendor notification, a compaction that outlives its turn
 * — is its adapter's (`HarnessAdapter.compaction`); past this point nothing
 * knows which harness compacted.
 */
import type {
  AgentTaskRow,
  CompactionUpdate,
  PromptCommand,
  PromptExtras,
} from "@notefig/shared/agent";
import type { CompactionSignal } from "@/modules/harness-adapters";

/** How full the context gets before the session offers to compact. */
export const COMPACT_SUGGESTED_AT = 0.7;

/** The commands a prompt runs: a compaction it asks for first, as the
 *  harness's own `command` (the only one a harness runs as a command; any
 *  further one is asked for in words), then its own. A compaction the
 *  harness has no command for is dropped. */
export function commandsToRun(
  command: string | undefined,
  { compact, commands = [] }: Pick<PromptExtras, "compact" | "commands">,
): PromptCommand[] {
  return compact && command ? [{ name: command }, ...commands] : commands;
}

/** What an ACP `compaction_update` says, or null for a status this client
 *  doesn't know. */
export function acpCompactionSignal(
  update: Pick<CompactionUpdate, "compactionId" | "status" | "error" | "summary">,
): CompactionSignal | null {
  const id = update.compactionId;
  switch (update.status) {
    case "in_progress":
    case "cancelled":
      return { id, status: update.status };
    case "completed": {
      const summary = (update.summary ?? [])
        .map((block) => (block.type === "text" ? block.text : ""))
        .join("")
        .trim();
      return { id, status: "completed", ...(summary ? { summary } : {}) };
    }
    case "failed":
      return { id, status: "failed", ...(update.error ? { error: update.error } : {}) };
    default:
      return null;
  }
}

/** Whether the session offers `command`, its harness's compaction. */
export function offersCompact(
  row: Pick<AgentTaskRow, "commands"> | undefined,
  command: string | null,
): boolean {
  return !!command && (row?.commands?.some(({ name }) => name === command) ?? false);
}

/** The share of the context window in use, 0–1; null before the harness
 *  reports a window. */
export function contextFill(row: Pick<AgentTaskRow, "usage"> | undefined): number | null {
  const context = row?.usage?.context;
  if (!context || !(context.size > 0)) return null;
  return Math.min(1, Math.max(0, context.used / context.size));
}
