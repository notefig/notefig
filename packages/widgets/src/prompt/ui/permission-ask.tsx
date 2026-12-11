/**
 * A permission request, drawn one way wherever it is answered — the prompt
 * widget, the session's chat, the sidebar: what the agent wants to do, and
 * the harness's own options as choice chips, Allow proposed. In the widget
 * the chips are its controls (`controls`): the "choice" family, so ⌥⇧ and
 * a digit answers, with their keycaps (../../block-controls/controls.ts).
 * Elsewhere they are the same chips without keys.
 * Where the host can set the session's permissions to auto (`onAuto`),
 * that chip stands in for the harness's "always allow": both stop the
 * asking, and auto is the app's, which `@permissions:ask` takes back.
 */
import { useTranslation } from "react-i18next";
import type {
  AgentPermissionRequestRow,
  PermissionOption,
} from "@notefig/shared/agent";
import { ChoiceChip } from "./choice-chip";

/** The labels for the kinds every harness offers; any other option keeps
 *  the harness's own name. */
const LABELS: Partial<Record<PermissionOption["kind"], string>> = {
  allow_once: "permissionAllow",
  allow_always: "permissionAllowAlways",
  reject_once: "permissionDeny",
  reject_always: "permissionDenyAlways",
};

export function PermissionChips({
  request,
  onAnswer,
  onAuto,
  controls = false,
  className,
}: {
  request: AgentPermissionRequestRow;
  onAnswer: (optionId: string) => void;
  /** Set the session's permissions to auto, this request granted with it. */
  onAuto?: () => void;
  /** Numbered as the block's choice controls (the widget). */
  controls?: boolean;
  /** For each chip: a host's size. */
  className?: string;
}) {
  const { t } = useTranslation();
  const offered = request.options as PermissionOption[];
  // Auto grants with an allow option, and never the app's own consent
  // gate; a request it can't grant keeps its own chips.
  const auto =
    onAuto && !request.consent && offered.some((o) => o.kind.startsWith("allow_"));
  const options = auto ? offered.filter((o) => o.kind !== "allow_always") : offered;
  // After the allow chips, where "always allow" stood.
  const autoAt = options.reduce(
    (at, o, index) => (o.kind.startsWith("allow_") ? index + 1 : at),
    0,
  );
  const chip = (option: PermissionOption) => (
    <ChoiceChip
      key={option.optionId}
      control={controls}
      proposed={option.kind === "allow_once"}
      data-permission-option={option.kind}
      // The harness's own wording, which the label shortens.
      title={option.name}
      className={className}
      onClick={(event) => {
        // Answering is not opening what the chips sit in.
        event.stopPropagation();
        onAnswer(option.optionId);
      }}
    >
      {t(LABELS[option.kind] ?? "", { defaultValue: option.name })}
    </ChoiceChip>
  );
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-1.5">
      {options.slice(0, autoAt).map(chip)}
      {auto && (
        <ChoiceChip
          control={controls}
          data-permission-auto
          title={t("permissionAuto") + ": " + t("permissionAutoHint")}
          className={className}
          onClick={(event) => {
            event.stopPropagation();
            onAuto?.();
          }}
        >
          {t("permissionAuto")}
        </ChoiceChip>
      )}
      {options.slice(autoAt).map(chip)}
    </div>
  );
}

/** The oldest pending request: what it is for, its chips, and how many
 *  more wait behind it. */
export function PermissionAsk({
  request,
  pending,
  onAnswer,
  onAuto,
  controls,
}: {
  request: AgentPermissionRequestRow;
  /** Requests waiting, this one included. */
  pending: number;
  onAnswer: (optionId: string) => void;
  onAuto?: () => void;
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
        onAuto={onAuto}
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
