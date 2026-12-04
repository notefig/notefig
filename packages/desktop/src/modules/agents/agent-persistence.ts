/**
 * Persistence shape for agent task rows (MET-54, re-based on SQLite in
 * MET-124). The tasks collection is a persisted local-only collection
 * (agent-collections.ts) — SQLite *is* its source of truth, so there is no
 * mirror, no restore step, and no sync choreography. This module owns only the
 * pure parts: the persisted schema, validate-on-read, and the boot mapping that
 * turns a stored row back into a live one.
 */
import { z } from "zod";
import { SESSION_COLOR_SLOTS, SESSION_SHAPES, type SessionUsage } from "@notefig/shared/agent";
import type { AgentTaskRow } from "./agent-collections";

/** The collection id, and so the SQLite table this data lands in. */
export const AGENT_TASKS_COLLECTION_ID = "agent-tasks";

const TokenCountsSchema = z.object({
  input: z.number(),
  cacheRead: z.number(),
  cacheWrite: z.number(),
  output: z.number(),
  thought: z.number(),
});

const UsageSchema = z.object({
  tokens: TokenCountsSchema,
  cost: z
    .object({
      amount: z.number(),
      currency: z.string(),
      // Rows saved before costs were typed are all money.
      type: z.enum(["currency", "credits"]).default("currency"),
    })
    .nullable(),
});

// Typed on its output only: an older row's cost may lack `type`.
const SessionUsageSchema: z.ZodType<SessionUsage, z.ZodTypeDef, unknown> = z.object({
  total: UsageSchema,
  byModel: z.array(z.object({ model: z.string().nullable(), usage: UsageSchema })),
  turns: z.number(),
  context: z.object({ used: z.number(), size: z.number() }).nullable(),
});

/**
 * Full-row persistence: what's written is the collection row itself (plus
 * whatever runtime fields happened to be on it — tolerated on read via
 * passthrough, dropped by the boot mapping). Validate-on-read survives the move
 * off hand-editable kv.json: a row can still predate a schema change, and a
 * garbage row must be dropped rather than reach revival/spawn.
 */
/** One of a session's mark slots, 0 to `count - 1`; anything else reads as none. */
const slotSchema = (count: number) =>
  z.number().int().min(0).max(count - 1).optional().catch(undefined);

export const PersistedAgentTaskSchema = z
  .object({
    taskId: z.string().min(1),
    parentTaskId: z.string().min(1).optional(),
    workspacePath: z.string().min(1),
    title: z.string(),
    // Loose: an unknown value reads as "not named by the agent", which only
    // gives the agent its one rename back.
    titleSource: z.literal("agent").optional().catch(undefined),
    // Loose too: a slot out of range reads as none (the neutral mark).
    colorSlot: slotSchema(SESSION_COLOR_SLOTS),
    shapeSlot: slotSchema(SESSION_SHAPES),
    promptCount: z.number().int().min(0).optional().catch(undefined),
    // Default, not required: rows written before full-row persistence
    // (2026-07-15) carry no status — they load as plain restorable rows.
    status: z.string().default("restored"),
    harnessId: z.string().min(1),
    sessionId: z.string().min(1).optional(),
    createdAt: z.number(),
    updatedAt: z.number(),
    lastSettled: z
      .object({
        turnId: z.string().min(1),
        at: z.number(),
        status: z.enum(["completed", "error"]),
      })
      .optional(),
    // Loose and self-healing: usage is a summary, not identity — a row whose
    // usage predates a shape change (or was hand-edited) keeps the task and
    // only loses its totals.
    usage: SessionUsageSchema.optional().catch(undefined),
    // Loose: anything but true reads as "asks", the safe side.
    autoApprove: z.literal(true).optional().catch(undefined),
  })
  .passthrough();

export type PersistedAgentTask = z.infer<typeof PersistedAgentTaskSchema>;

/** A single stored row, or null if it is not one we can trust. */
export function parsePersistedAgentTask(
  value: unknown,
): PersistedAgentTask | null {
  const parsed = PersistedAgentTaskSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

/**
 * A stored row for a task with NO live runtime, as it should enter the
 * collection: status "restored" (live-but-unspawned — first interaction
 * revives it via session/load), runtime-only fields dropped. Null when the
 * task never got a session — there is nothing to revive.
 */
export function bootAgentTaskRow(row: PersistedAgentTask): AgentTaskRow | null {
  if (!row.sessionId) return null;
  return {
    taskId: row.taskId,
    ...(row.parentTaskId ? { parentTaskId: row.parentTaskId } : {}),
    workspacePath: row.workspacePath,
    title: row.title,
    ...(row.titleSource ? { titleSource: row.titleSource } : {}),
    ...(row.colorSlot !== undefined ? { colorSlot: row.colorSlot } : {}),
    ...(row.shapeSlot !== undefined ? { shapeSlot: row.shapeSlot } : {}),
    ...(row.promptCount !== undefined ? { promptCount: row.promptCount } : {}),
    status: "restored",
    harnessId: row.harnessId,
    sessionId: row.sessionId,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    // Not runtime-only: it is the durable half of the attention model.
    ...(row.lastSettled ? { lastSettled: row.lastSettled } : {}),
    // Durable too: a restored chat keeps what it has spent.
    ...(row.usage ? { usage: row.usage } : {}),
    // Durable too: what the user told the session holds across a restart.
    ...(row.autoApprove ? { autoApprove: true } : {}),
  };
}
