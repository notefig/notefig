/**
 * A permission request, drawn one way wherever it is answered — the prompt
 * widget, the session's chat, the sidebar: what the agent wants to do, and
 * the harness's own options as choice chips, Allow proposed. In the widget
 * the chips are its controls (`controls`): the "choice" family, so ⌥⇧ and
 * a digit answers, with their keycaps (../../block-controls/controls.ts).
 * Elsewhere they are the same chips without keys.
 */
import { useTranslation } from "react-i18next";
import type {
  AgentPermissionRequestRow,
  PermissionOption,
} from "@notefig/shared/agent";
import { cn } from "@notefig/ui/utils";
import { ControlKey } from "../../block-controls/control-button";
import { CONTROL_ATTRIBUTE, type ControlFamily } from "../../block-controls/controls";
import { choiceChipClass } from "./widget-response-view";

/** The labels for the kinds every harness offers; any other option keeps
 *  the harness's own name. */
const LABELS: Partial<Record<PermissionOption["kind"], string>> = {
  allow_once: "permissionAllow",
  allow_always: "permissionAllowAlways",
  reject_once: "permissionDeny",
  reject_always: "permissionDenyAlways",
};

/** The option a user most often wants, marked like a picked choice. */
const PROPOSED = "border-foreground/30 bg-accent text-foreground";

export function PermissionChips({
  request,
  onAnswer,
  controls = false,
  className,
}: {
  request: AgentPermissionRequestRow;
  onAnswer: (optionId: string) => void;
  /** Numbered as the block's choice controls (the widget). */
  controls?: boolean;
  /** For each chip: a host's size. */
  className?: string;
}) {
  const { t } = useTranslation();
  const options = request.options as PermissionOption[];
  const control = controls
    ? { [CONTROL_ATTRIBUTE]: "choice" satisfies ControlFamily }
    : {};
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-1.5">
      {options.map((option) => (
        <button
          key={option.optionId}
          type="button"
          {...control}
          data-permission-option={option.kind}
          // The harness's own wording, which the label shortens.
          title={option.name}
          className={cn(
            choiceChipClass,
            option.kind === "allow_once" && PROPOSED,
            className,
          )}
          onClick={(event) => {
            // Answering is not opening what the chips sit in.
            event.stopPropagation();
            onAnswer(option.optionId);
          }}
        >
          {controls && <ControlKey />}
          {t(LABELS[option.kind] ?? "", { defaultValue: option.name })}
        </button>
      ))}
    </div>
  );
}

/** The oldest pending request: what it is for, its chips, and how many
 *  more wait behind it. */
export function PermissionAsk({
  request,
  pending,
  onAnswer,
  controls,
}: {
  request: AgentPermissionRequestRow;
  /** Requests waiting, this one included. */
  pending: number;
  onAnswer: (optionId: string) => void;
  controls?: boolean;
}) {
  const { t } = useTranslation();
  return (
    <div
      data-permission-card
      data-permission-id={request.id}
      data-permission-pending={pending}
      className="flex min-w-0 flex-col gap-1.5 text-xs"
    >
      <div className="break-words text-foreground/90">{request.title}</div>
      <PermissionChips
        request={request}
        onAnswer={onAnswer}
        controls={controls}
      />
      {pending > 1 && (
        <div className="text-[0.6875rem] text-muted-foreground">
          {t("permissionMore", { count: pending - 1 })}
        </div>
      )}
    </div>
  );
}
