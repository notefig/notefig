import type {
  RequestPermissionRequest,
  RequestPermissionResponse,
} from "@notefig/shared/agent";
import { grantOption, type PermissionRequester } from "@notefig/agent";
import type { AgentStore } from "./agent-collections";

type Pending = {
  request: RequestPermissionRequest;
  consent: boolean;
  resolve: (response: RequestPermissionResponse) => void;
};

/**
 * Promise-per-request bridge between the ACP client and the permission UI.
 * The queue is published through the store's `permissionRequests` (the one
 * bus): `request()` inserts a pending row the UI renders via useLiveQuery, and
 * `respond()`/`cancelAll()` settle the awaited promise and update the row.
 * session/cancel must resolve every pending request as cancelled, per the ACP
 * spec.
 */
export class PermissionBroker implements PermissionRequester {
  private readonly pending = new Map<string, Pending>();
  private nextId = 0;

  constructor(
    private readonly taskId: string,
    private readonly requests: AgentStore["permissionRequests"],
  ) {}

  /** Ask the user. `consent`: the app's own gate, which auto never grants. */
  request(
    request: RequestPermissionRequest,
    { consent = false }: { consent?: boolean } = {},
  ): Promise<RequestPermissionResponse> {
    return new Promise((resolve) => {
      // Prefix with taskId so ids are unique across every task's broker (the
      // collection is keyed globally, not per task).
      const id = `${this.taskId}_perm_${++this.nextId}`;
      this.pending.set(id, { request, consent, resolve });
      this.requests.insert({
        id,
        taskId: this.taskId,
        sessionId: request.sessionId,
        title: request.toolCall.title ?? "The agent is requesting permission",
        options: request.options,
        status: "pending",
        requestedAt: Date.now(),
        ...(consent ? { consent: true as const } : {}),
      });
    });
  }

  respond(id: string, response: RequestPermissionResponse): void {
    const entry = this.pending.get(id);
    if (!entry) return;
    this.pending.delete(id);
    entry.resolve(response);
    this.settleRow(id, response);
  }

  /** Grant every pending request auto would have granted: one that offers
   *  an allow option, and isn't the app's own consent gate. */
  grantAll(): void {
    for (const [id, { request, consent }] of [...this.pending]) {
      const grant = grantOption(request);
      if (grant && !consent) {
        this.respond(id, { outcome: { outcome: "selected", optionId: grant.optionId } });
      }
    }
  }

  /** Resolve all pending requests as cancelled (turn was cancelled). */
  cancelAll(): void {
    for (const [id, entry] of this.pending) {
      const response: RequestPermissionResponse = {
        outcome: { outcome: "cancelled" },
      };
      entry.resolve(response);
      this.settleRow(id, response);
    }
    this.pending.clear();
  }

  /** Reflect the resolution onto the collection row so the UI drops it. */
  private settleRow(id: string, response: RequestPermissionResponse): void {
    if (!this.requests.get(id)) return;
    this.requests.update(id, (draft) => {
      draft.status = statusFor(response);
    });
  }
}

function statusFor(
  response: RequestPermissionResponse,
): "granted" | "denied" | "cancelled" {
  const outcome = response.outcome;
  if (outcome.outcome === "cancelled") return "cancelled";
  // "selected" — allow_* kinds grant, reject_* kinds deny. We don't have the
  // option kind here, so treat any explicit selection as granted; the UI only
  // needs "no longer pending".
  return "granted";
}
