/**
 * Auth-blocked task: sign-in methods off the task row.
 *
 * Its own module rather than part of the chat tab because the prompt widget
 * renders it too, as a host slot (@notefig/widgets), which must not pull the
 * whole transcript view in behind it.
 */
import { useCallback, useState } from "react";
import { useTranslation } from "react-i18next";
import { Loader2 } from "lucide-react";
import type { AuthMethod } from "@notefig/shared/agent";
import { ChoiceChip } from "@notefig/widgets";
import { cn } from "@notefig/ui/utils";
import type { AgentTaskRow } from "@/modules/agents/agent-collections";
import { useCore } from "@notefig/core/react";

/** The busy marker for the login button, beside the methods' ids. */
const LOGIN = "\u0000login";

export function AuthCard({
  task,
  bare = false,
  controls = false,
}: {
  task: AgentTaskRow;
  /** Skip the card's own border/bg/padding: for hosts (the prompt-blob
   *  widget) that already wrap it in an equivalently-tinted container. */
  bare?: boolean;
  /** Its ways in are the block's choice controls, with keycaps (the
   *  widget), as a permission request's options are. */
  controls?: boolean;
}) {
  const { t } = useTranslation();
  const { agents, harnesses } = useCore();
  const [instructions, setInstructions] = useState<string | null>(null);
  const [busyMethodId, setBusyMethodId] = useState<string | null>(null);
  const methods = task.authMethods ?? [];
  // The harness can sign in from a button (MET-304): its command opens the
  // browser and returns once the user is done there.
  const harness = harnesses.harness(task.harnessId).definition();
  const canLogIn = Boolean(harness?.loginCommand);

  const logIn = useCallback(async () => {
    setBusyMethodId(LOGIN);
    setInstructions(null);
    const result = await agents.task(task.taskId).logIn();
    setBusyMethodId(null);
    // Not signed in (no shell here, the browser closed): say how by hand.
    if (!result.ok) setInstructions(task.authHint ?? null);
  }, [agents, task.taskId, task.authHint]);

  const tryMethod = useCallback(
    async (method: AuthMethod) => {
      setBusyMethodId(method.id);
      setInstructions(null);
      const result = await agents.task(task.taskId).authenticate(method.id);
      setBusyMethodId(null);
      if (!result.ok) {
        // Out-of-band method: show how to sign in instead.
        setInstructions(method.description ?? task.authHint ?? null);
      }
    },
    [agents, task.taskId, task.authHint],
  );

  return (
    <div
      data-auth-card
      className={cn(
        "pointer-events-auto flex flex-col gap-2 text-xs",
        // The amber tint rides a gradient *image* over an opaque
        // bg-background: this card floats in the composer overlay above the
        // transcript, so a plain translucent bg would let entries underneath
        // show through it. `bare` hosts (the prompt-blob widget) already
        // wrap this in their own equivalently-tinted card, so they skip it.
        !bare &&
          "rounded-md border border-warning/40 bg-background bg-gradient-to-b from-warning/10 to-warning/10 p-3",
      )}
    >
      <span className="font-medium">{t("agentSignInRequired")}</span>
      {busyMethodId === LOGIN ? (
        <p>{t("agentFinishSignInInBrowser")}</p>
      ) : instructions ? (
        <p className="whitespace-pre-wrap">{instructions}</p>
      ) : (
        !canLogIn &&
        task.authHint && <p className="whitespace-pre-wrap">{task.authHint}</p>
      )}
      <div className="flex flex-wrap items-center gap-1.5">
        {canLogIn && (
          <ChoiceChip
            control={controls}
            proposed
            disabled={busyMethodId !== null}
            onClick={() => void logIn()}
          >
            {busyMethodId === LOGIN && (
              <Loader2 className="size-3 animate-spin" />
            )}
            {t("agentLogIn", { harness: harness?.label })}
          </ChoiceChip>
        )}
        {methods.map((method) => (
          <ChoiceChip
            key={method.id}
            control={controls}
            disabled={busyMethodId !== null}
            onClick={() => void tryMethod(method)}
          >
            {busyMethodId === method.id && (
              <Loader2 className="size-3 animate-spin" />
            )}
            {method.name ?? method.id}
          </ChoiceChip>
        ))}
        <ChoiceChip
          control={controls}
          proposed={!canLogIn}
          // A sign-in under way retries by itself once it lands.
          disabled={busyMethodId === LOGIN}
          onClick={() => agents.task(task.taskId).retryAfterAuth()}
        >
          {t("agentSignedInRetry")}
        </ChoiceChip>
      </div>
    </div>
  );
}
