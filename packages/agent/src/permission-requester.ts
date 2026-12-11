import type {
  RequestPermissionRequest,
  RequestPermissionResponse,
} from "@notefig/shared/agent";

/**
 * The requesting surface of the app's permission broker — the only part the
 * protocol layer calls (mcp-server's `dispatchToolCall` gate, acp-client's
 * no-allow-option fallback). Responding and cancelling are app concerns and
 * stay on the concrete broker in desktop.
 */
export interface PermissionRequester {
  /** Ask the user. `consent`: the app's own gate (a tool that
   *  `requiresPermission`), which `@permissions:auto` never grants. */
  request(
    request: RequestPermissionRequest,
    options?: { consent?: boolean },
  ): Promise<RequestPermissionResponse>;
}

/** The option a request is granted with when nobody is asked: `allow_once`
 *  first, as a lasting grant stays with the harness, where
 *  `@permissions:ask` can't take it back. */
export function grantOption(
  request: RequestPermissionRequest,
): RequestPermissionRequest["options"][number] | undefined {
  return (
    request.options.find((o) => o.kind === "allow_once") ??
    request.options.find((o) => o.kind === "allow_always")
  );
}
