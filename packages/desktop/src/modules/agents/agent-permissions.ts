/**
 * Which agent permission requests are granted without asking anyone. The
 * harness decides what to ask (its own mode, its own rules); everything it
 * asks reaches the user — Needs you, the notification — unless:
 *
 * - the session was told to grant on its own (`@permissions:auto`, kept on
 *   its row until `@permissions:ask`), or
 * - its project approves every session in it: a setting kept on this
 *   machine, per project. Not in the project's `.notefig/config.json`,
 *   which is committed — a cloned project must not approve its own
 *   agents' actions.
 */
import type { AgentTaskRow } from "@notefig/shared/agent";
import type { KvApi } from "@/modules/kv";
import { workspaceKey } from "@/utils/path";

/** The kv namespace of the projects that approve on their own, by
 *  workspace key; a project is in it only while it does. */
export const PROJECT_APPROVAL_NAMESPACE = "agentProjectApproval";

export function projectApproves(
  kv: Pick<KvApi, "collection">,
  workspacePath: string,
): boolean {
  return kv.collection(PROJECT_APPROVAL_NAMESPACE).get(workspaceKey(workspacePath))?.value === true;
}

/** Whether a session's requests are granted without asking. */
export function approvesOnItsOwn(
  kv: Pick<KvApi, "collection">,
  task: Pick<AgentTaskRow, "autoApprove" | "workspacePath"> | undefined,
): boolean {
  if (!task) return false;
  return task.autoApprove === true || projectApproves(kv, task.workspacePath);
}
