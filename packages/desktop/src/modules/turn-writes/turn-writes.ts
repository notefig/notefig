/**
 * Which prompt round wrote the content an editor is adopting — the app's
 * half of prompt change tracking. The widget package records and shows a
 * round's changes; all it needs from the app is a tag on the adoption
 * transaction naming the round (PROMPT_CHANGE_META), and this module is the
 * one place that decides it.
 *
 * Agent writes reach an open editor two ways, and neither says who wrote:
 * an ACP `fs/write_text_file` (adopted inside the write, while the tool
 * call is still running) or a harness writing to disk itself — Claude Code
 * does — adopted when the watcher catches up, usually after the tool call
 * has already reported done. So attribution is kept as two current-state
 * facts per document, fed by the agent service's `agent:tool-call` hook:
 *
 * - IN FLIGHT: a mutating tool call on the path that has not settled yet.
 *   It stays in flight until its settle has read the file back, so an
 *   adoption racing that read is still covered.
 * - WRITTEN: when a mutating tool call settles, the file's bytes are read
 *   and their hash recorded as that round's. Adopting exactly those bytes
 *   later is adopting that round's write, whenever the watcher delivers it.
 *
 * A turn that settles with tool calls still open (cancel, error) finishes
 * them the same way. Nothing here is persisted: a restart forgets every
 * round, the same as the widget's own state.
 */
import type { ToolCallUpdate } from "@notefig/shared/agent";
import {
  isMutatingToolCall,
  type PromptChangeAttribution,
  type PromptWidgetsApi,
} from "@notefig/widgets";
import type { FileSystemSurface } from "@/adapters/platform-adapter.interface";
import { calculateContentHash } from "@/utils/hash";
import { resolveWorkspacePath } from "@/utils/fs";
import { defineModule, type CoreHookMap, type Hooks } from "@notefig/core";
import { platformModule } from "@/core/services";
import { promptWidgetsModule } from "@/modules/prompt-widgets";

type Writer = { taskId: string; turnId: string };
type InFlightCall = Writer & { key: string; paths: string[] };

const SETTLED = new Set(["completed", "failed"]);

/** Absolute paths the call names — adoption looks files up by absolute
 *  path, and a diff item may carry a workspace-relative one. */
function toolCallPaths(
  toolCall: ToolCallUpdate,
  workspacePath: string,
): string[] {
  const named = [
    ...(toolCall.locations ?? []).map((location) => location.path),
    ...(toolCall.content ?? []).flatMap((item) =>
      item.type === "diff" ? [item.path] : [],
    ),
  ];
  const paths = named.map((path) => {
    const resolved = resolveWorkspacePath(workspacePath, path);
    return resolved.ok ? resolved.absolute : path;
  });
  return [...new Set(paths)];
}

/** `core.turnWrites`: which prompt round wrote what a file holds. */
export interface TurnWritesApi {
  /** The `agent:tool-call` listener; resolves once a settling call's
   *  read-back is recorded. */
  recordToolCall(detail: CoreHookMap["agent:tool-call"]): Promise<void>;
  /** The `agent:turn-settled` listener: close whatever the turn left open. */
  recordTurnSettled(
    detail: Pick<CoreHookMap["agent:turn-settled"], "turnId">,
  ): Promise<void>;
  /**
   * The round to credit with adopting `contentHash` into the editor for
   * `path` — null when no round wrote it, or the round that did is no
   * longer the one its widget is watching (a chat turn, or a widget that
   * has moved on to a new turn). Reads current state only; never consumes
   * it.
   */
  attribute(path: string, contentHash: string): PromptChangeAttribution | null;
  /** Files moved: what was being written, or was written, at a path is
   *  the new path's (a harness writes a scratchpad, then moves it). */
  recordMoved(detail: Pick<CoreHookMap["files:moved"], "moves">): void;
  /** Boot: the listeners. Returns the unsubscribe. */
  track(): () => void;
}

export function createTurnWrites({
  fs,
  hooks,
  prompts,
}: {
  fs: Pick<FileSystemSurface, "readFiles">;
  /** Where tool calls and settled turns are announced. */
  hooks: Pick<Hooks, "on">;
  /** Which widget watches a round (`core.promptWidgets`). */
  prompts: Pick<PromptWidgetsApi, "findByTask">;
}): TurnWritesApi {
  /** path → the unsettled mutating calls on it, keyed task:toolCallId. */
  const inFlight = new Map<string, Map<string, InFlightCall>>();
  /** path → the round whose write the file held when its call settled. */
  const written = new Map<string, Writer & { contentHash: string }>();

  const readHash = async (path: string): Promise<string | null> => {
    const result = await fs.readFiles([path]);
    const file = result.succeeded[0];
    return file ? calculateContentHash(file.content) : null;
  };

  /** Record what the call left on disk, then let it leave flight. */
  const settleCall = async (call: InFlightCall): Promise<void> => {
    try {
      await Promise.all(
        call.paths.map(async (path) => {
          const contentHash = await readHash(path).catch(() => null);
          if (contentHash) {
            written.set(path, {
              taskId: call.taskId,
              turnId: call.turnId,
              contentHash,
            });
          }
        }),
      );
    } finally {
      for (const path of call.paths) {
        const calls = inFlight.get(path);
        calls?.delete(call.key);
        if (calls?.size === 0) inFlight.delete(path);
      }
    }
  };

  /**
   * The exact bytes a settled call left win; failing that, a call still
   * mid-write on the path is the author. The in-flight answer cannot tell
   * a round's write from another process writing the same file in the same
   * moment — nothing observable can — so it is only the fallback. Several
   * rounds mid-write on one file: the latest call is the likelier author.
   */
  const writerOf = (path: string, contentHash: string): Writer | null => {
    const settled = written.get(path);
    if (settled?.contentHash === contentHash) return settled;
    const calls = [...(inFlight.get(path)?.values() ?? [])];
    return calls[calls.length - 1] ?? null;
  };

  const api: TurnWritesApi = {
    async recordToolCall(detail) {
      const { toolCall, taskId, turnId, workspacePath } = detail;
      if (!isMutatingToolCall(toolCall)) return;
      const paths = toolCallPaths(toolCall, workspacePath);
      if (paths.length === 0) return;
      const call: InFlightCall = {
        taskId,
        turnId,
        key: `${taskId}:${toolCall.toolCallId}`,
        paths,
      };
      for (const path of paths) {
        // A new write on the path supersedes whatever the last one left:
        // bytes matching an earlier round's hash from here on are this
        // call's doing.
        written.delete(path);
        let calls = inFlight.get(path);
        if (!calls) inFlight.set(path, (calls = new Map()));
        calls.set(call.key, call);
      }
      if (toolCall.status && SETTLED.has(toolCall.status)) {
        await settleCall(call);
      }
    },
    async recordTurnSettled(detail) {
      const open = new Map<string, InFlightCall>();
      for (const calls of inFlight.values()) {
        for (const call of calls.values()) {
          if (call.turnId === detail.turnId) open.set(call.key, call);
        }
      }
      await Promise.all([...open.values()].map(settleCall));
    },
    recordMoved({ moves }) {
      for (const { from, to } of moves) {
        const settled = written.get(from);
        if (settled) {
          written.delete(from);
          written.set(to, settled);
        }
        const calls = inFlight.get(from);
        if (!calls) continue;
        inFlight.delete(from);
        inFlight.set(to, calls);
        for (const call of calls.values()) {
          call.paths = call.paths.map((path) => (path === from ? to : path));
        }
      }
    },
    attribute(path, contentHash) {
      const writer = writerOf(path, contentHash);
      if (!writer) return null;
      const widget = prompts.findByTask(writer.taskId, writer.turnId);
      return widget ? { blobId: widget.blobId, turnId: writer.turnId } : null;
    },
    track() {
      const report = (error: unknown) =>
        console.error("Failed to attribute an agent write:", error);
      const stops = [
        hooks.on("agent:tool-call", (detail) => {
          void api.recordToolCall(detail).catch(report);
        }),
        hooks.on("agent:turn-settled", (detail) => {
          void api.recordTurnSettled(detail).catch(report);
        }),
        hooks.on("files:moved", (detail) => api.recordMoved(detail)),
      ];
      return () => stops.forEach((stop) => stop());
    },
  };
  return api;
}

declare module "@notefig/core" {
  interface CoreModules {
    turnWrites: TurnWritesApi;
  }
}

/** Attributes agent writes to the turn that made them. */
export const turnWritesModule = defineModule({
  name: "turnWrites",
  needs: [platformModule, promptWidgetsModule],
  register: (ctx) =>
    createTurnWrites({
      fs: ctx.use("platform").fs,
      hooks: ctx.hooks,
      prompts: ctx.use("promptWidgets"),
    }),
  boot: (turnWrites) => turnWrites.track(),
});
