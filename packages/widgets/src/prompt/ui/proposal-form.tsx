/**
 * A proposal (MET-322): what the agent is about to do, as fields the user
 * can edit before saying yes. The agent's round ends on it, like a choice
 * question; Accept or Decline sends the answer as the session's next
 * prompt (composeProposalAnswer), and the agent acts only on an Accepted
 * one, with the values it lists. The draft row below still takes a note,
 * which rides the answer — or, sent alone, is a free reply.
 *
 * The edits live in the prompt service (`proposalEdits`), not here: the
 * dock unmounts unselected tabs, and an edit must survive that.
 */
import { Fragment, useCallback, useEffect, useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { cn } from "@notefig/ui/utils";
import type { ProposalField, ProposalValue } from "@notefig/shared/agent";
import {
  composeProposalAnswer,
  formatProposalValue,
  proposalValues,
  sameProposalValue,
} from "../state";
import { usePromptWidgetHost } from "../host-context";
import type { PromptWidget, PromptWidgetsApi } from "../widgets-service";
import { ChoiceChip } from "./choice-chip";

/** The open proposal as the face shows it. */
export type ProposalDisplay = {
  fields: readonly ProposalField[];
  /** Each field's value now: the user's edit, else the agent's. */
  values: ProposalValue[];
  /** The accept button's label, the agent's; null for the default. */
  action: string | null;
};

/** The open proposal of a widget's round and how it is answered; `display`
 *  is null when the round isn't waiting on one. */
export function useProposalAnswer(
  prompts: PromptWidgetsApi,
  blobId: string,
  widget: PromptWidget,
  sendReply: (compose: (draft: string) => string) => Promise<void>,
) {
  const response = widget.outcome?.response ?? null;
  const asking =
    widget.state.name === "asking" && widget.state.ask.kind === "question";
  const fields =
    asking && response?.kind === "proposal" ? (response.fields ?? null) : null;
  const edits =
    widget.proposalEdits && widget.proposalEdits.turnId === widget.boundTurnId
      ? widget.proposalEdits.values
      : null;
  const values = fields ? proposalValues(fields, edits) : null;

  const edit = useCallback(
    (index: number, value: ProposalValue) => {
      if (!values) return;
      const next = values.slice();
      next[index] = value;
      prompts.editProposal(blobId, next);
    },
    [prompts, blobId, values],
  );
  const reset = useCallback(
    () => prompts.editProposal(blobId, null),
    [prompts, blobId],
  );
  const answer = useCallback(
    (accepted: boolean) => {
      if (!fields || !values) return;
      void sendReply((note) =>
        composeProposalAnswer({ fields, values, accepted, note }),
      );
    },
    [fields, values, sendReply],
  );
  const display: ProposalDisplay | null =
    fields && values
      ? { fields, values, action: response?.action ?? null }
      : null;
  return { display, edit, reset, answer };
}

export type ProposalAnswer = ReturnType<typeof useProposalAnswer>;

/** The proposal's fields, a label beside each value, then its answer:
 *  how many the user changed (and the way back), Decline and Accept — the
 *  block's choice controls, Accept proposed, as a permission's Allow is.
 *  ⌘/Ctrl+Enter in a field accepts. Dense on purpose: a ticket can carry a
 *  dozen fields and a long description, and the widget sits in prose. */
export function ProposalForm({
  proposal,
  onEdit,
  onReset,
  onAnswer,
}: {
  proposal: ProposalDisplay;
  onEdit: (index: number, value: ProposalValue) => void;
  onReset: () => void;
  onAnswer: (accepted: boolean) => void;
}) {
  const { t } = useTranslation();
  const id = useId();
  const { fields, values } = proposal;
  const edited = fields.filter(
    (field, index) => !sameProposalValue(values[index], field.value),
  ).length;
  const onKeyDown = (event: React.KeyboardEvent) => {
    if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      onAnswer(true);
    }
  };
  return (
    <div className="flex flex-col gap-1 pt-0.5" data-proposal="">
      <div
        className="grid grid-cols-[4.75rem_minmax(0,1fr)] gap-x-2"
        onKeyDown={onKeyDown}
      >
        {fields.map((field, index) => {
          const changed = !sameProposalValue(values[index], field.value);
          const fieldId = `${id}-${index}`;
          return (
            <Fragment key={`${index}-${field.label}`}>
              <label
                htmlFor={fieldId}
                className="flex h-[1.375rem] min-w-0 items-center gap-1 text-[0.6875rem] text-muted-foreground"
                title={field.label}
              >
                <span
                  aria-hidden
                  className={cn(
                    "size-1 shrink-0 rounded-full",
                    changed ? "bg-foreground" : "bg-transparent",
                  )}
                />
                <span className="truncate">{field.label}</span>
              </label>
              <div
                className="min-w-0"
                data-proposal-field={field.label}
                data-proposal-type={field.type ?? "text"}
                data-proposal-edited={changed || undefined}
              >
                <FieldControl
                  id={fieldId}
                  field={field}
                  value={values[index]}
                  changed={changed}
                  onChange={(value) => onEdit(index, value)}
                />
              </div>
            </Fragment>
          );
        })}
      </div>
      <div className="flex flex-wrap items-center gap-1.5">
        {edited > 0 && (
          <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
            {t("proposalEdited", { count: edited })}
            <button
              type="button"
              className="underline underline-offset-2 hover:text-foreground"
              onClick={onReset}
            >
              {t("proposalReset")}
            </button>
          </span>
        )}
        <div className="ml-auto flex items-center gap-1.5">
          <ChoiceChip control data-proposal-answer="decline" onClick={() => onAnswer(false)}>
            {t("proposalDecline")}
          </ChoiceChip>
          <ChoiceChip
            control
            proposed
            data-proposal-answer="accept"
            onClick={() => onAnswer(true)}
          >
            {proposal.action ?? t("proposalAccept")}
          </ChoiceChip>
        </div>
      </div>
    </div>
  );
}

type ControlProps<Value extends ProposalValue = ProposalValue> = {
  id: string;
  field: ProposalField;
  value: Value;
  changed: boolean;
  onChange: (value: Value) => void;
};

/** Markdown at the form's density: tight lines and gaps, and list markers
 *  set here, since the widget's chrome sits outside the editor's prose. */
const DENSE_MARKDOWN = cn(
  "text-xs leading-snug text-foreground/90",
  "[&_p]:my-1 [&_ul]:my-1 [&_ol]:my-1 [&_li]:my-0 [&_li_p]:my-0",
  "[&_ul]:list-disc [&_ol]:list-decimal [&_ul]:pl-4 [&_ol]:pl-4",
  "[&_h1]:my-1 [&_h2]:my-1 [&_h3]:my-1 [&_h1]:text-xs [&_h2]:text-xs [&_h3]:text-xs",
  "[&_pre]:my-1 [&_pre]:py-1 [&>*:first-child]:mt-0 [&>*:last-child]:mb-0",
);

/** The shell every text control shares: borderless until hovered or
 *  focused, tinted once the user has changed it. */
function boxClass(changed: boolean): string {
  return cn(
    "w-full rounded-md border px-1.5 text-xs text-foreground outline-none transition-colors",
    "focus:border-border focus:bg-background",
    changed
      ? "border-border bg-accent"
      : "border-transparent bg-transparent hover:bg-accent/60",
  );
}

function FieldControl(props: ControlProps) {
  const { value } = props;
  switch (props.field.type ?? "text") {
    case "markdown":
      return <MarkdownControl {...props} value={String(value)} />;
    case "tags":
      return <TagsControl {...props} value={Array.isArray(value) ? value : []} />;
    case "number":
      return <NumberControl {...props} value={Number(value)} />;
    case "scale":
      return <ScaleControl {...props} value={String(value)} />;
    case "text":
      return (
        <input
          id={props.id}
          type="text"
          spellCheck={false}
          value={String(value)}
          onChange={(event) => props.onChange(event.target.value)}
          className={cn(boxClass(props.changed), "h-[1.375rem]")}
        />
      );
  }
}

/** Longer text that may hold markdown: read rendered, written raw. A click
 *  or Tab on it opens the source; leaving it renders it again. Both stay
 *  under a height cap and scroll, so a long body doesn't push the answer
 *  out of view. */
function MarkdownControl({ id, value, changed, onChange }: ControlProps<string>) {
  const { Markdown } = usePromptWidgetHost().slots;
  const [editing, setEditing] = useState(false);
  if (editing) {
    return (
      <textarea
        id={id}
        autoFocus
        value={value}
        rows={Math.min(12, Math.max(3, value.split("\n").length))}
        onChange={(event) => onChange(event.target.value)}
        onBlur={() => setEditing(false)}
        onKeyDown={(event) => {
          if (event.key === "Escape") setEditing(false);
        }}
        className={cn(boxClass(changed), "max-h-60 resize-none py-0.5 leading-snug")}
      />
    );
  }
  return (
    <button
      id={id}
      type="button"
      onFocus={() => setEditing(true)}
      onClick={() => setEditing(true)}
      className={cn(boxClass(changed), "block max-h-40 cursor-text overflow-y-auto py-0.5 text-left")}
    >
      <Markdown text={value} className={DENSE_MARKDOWN} />
    </button>
  );
}

/** Short labels as chips: × takes one off, Enter or a comma adds what is
 *  typed, Backspace in the empty input takes the last off. */
function TagsControl({ id, value, changed, onChange }: ControlProps<string[]>) {
  const { t } = useTranslation();
  const [typed, setTyped] = useState("");
  /** Add what is typed, split on commas, skipping repeats. */
  const add = (text: string) => {
    setTyped("");
    const next = [...value];
    for (const part of text.split(",")) {
      const tag = part.trim();
      if (tag && !next.includes(tag)) next.push(tag);
    }
    if (next.length > value.length) onChange(next);
  };
  return (
    <div
      className={cn(
        boxClass(changed),
        "flex min-h-[1.375rem] flex-wrap items-center gap-1 py-0.5 focus-within:border-border focus-within:bg-background",
      )}
    >
      {value.map((tag) => (
        <span
          key={tag}
          data-proposal-tag={tag}
          className="flex items-center gap-0.5 rounded border border-border bg-background px-1 text-[0.6875rem] leading-4 text-foreground/80"
        >
          {tag}
          <button
            type="button"
            aria-label={t("proposalRemoveTag", { tag })}
            className="text-muted-foreground hover:text-foreground"
            onClick={() => onChange(value.filter((each) => each !== tag))}
          >
            ×
          </button>
        </span>
      ))}
      <input
        id={id}
        type="text"
        spellCheck={false}
        value={typed}
        placeholder={value.length === 0 ? t("proposalAddTag") : ""}
        onChange={(event) => {
          const text = event.target.value;
          if (text.includes(",")) add(text);
          else setTyped(text);
        }}
        onBlur={() => add(typed)}
        onKeyDown={(event) => {
          if (event.key === "Enter" && !event.metaKey && !event.ctrlKey) {
            event.preventDefault();
            add(typed);
          } else if (event.key === "Backspace" && typed === "" && value.length > 0) {
            onChange(value.slice(0, -1));
          }
        }}
        className="h-4 min-w-12 flex-1 bg-transparent text-xs text-foreground outline-none placeholder:text-muted-foreground"
      />
    </div>
  );
}

/** A number, with its unit after it. What is typed stays as typed until it
 *  reads as a number; a reset from outside replaces it. */
function NumberControl({ id, field, value, changed, onChange }: ControlProps<number>) {
  const [typed, setTyped] = useState(String(value));
  useEffect(() => {
    setTyped((current) => (Number(current) === value ? current : String(value)));
  }, [value]);
  return (
    <div className="flex items-center gap-1.5">
      <input
        id={id}
        type="text"
        inputMode="decimal"
        spellCheck={false}
        value={typed}
        onChange={(event) => {
          setTyped(event.target.value);
          const next = Number(event.target.value);
          if (event.target.value.trim() !== "" && Number.isFinite(next)) onChange(next);
        }}
        className={cn(boxClass(changed), "h-[1.375rem] w-16 tabular-nums")}
      />
      {field.unit && <span className="text-xs text-muted-foreground">{field.unit}</span>}
    </div>
  );
}

/** One step of an ordered scale, picked from a row of segments, low to
 *  high. The arrows move along it, as in any radio group. */
function ScaleControl({ id, field, value, changed, onChange }: ControlProps<string>) {
  const steps = field.steps ?? [];
  const at = steps.indexOf(value);
  return (
    <div
      id={id}
      role="radiogroup"
      tabIndex={-1}
      className="flex h-[1.375rem] w-fit max-w-full items-center overflow-x-auto rounded-md border border-border p-px"
      onKeyDown={(event) => {
        const step = event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0;
        const next = steps[at + step];
        if (step && next !== undefined) {
          event.preventDefault();
          onChange(next);
        }
      }}
    >
      {steps.map((step) => {
        const picked = step === value;
        return (
          <button
            key={step}
            type="button"
            role="radio"
            aria-checked={picked}
            tabIndex={picked ? 0 : -1}
            data-proposal-step={step}
            onClick={() => onChange(step)}
            className={cn(
              "h-full shrink-0 rounded-[5px] px-1.5 text-[0.6875rem] tabular-nums transition-colors",
              picked
                ? cn("bg-accent font-medium text-foreground", changed && "ring-1 ring-foreground/30")
                : "text-muted-foreground hover:text-foreground",
            )}
          >
            {step}
          </button>
        );
      })}
    </div>
  );
}

/** A proposal's fields as a record, not a control: the chat's card shows
 *  what was proposed; the answer is the session's next prompt. */
export function ReadOnlyProposal({
  fields,
}: {
  fields: readonly ProposalField[];
}) {
  const { Markdown } = usePromptWidgetHost().slots;
  return (
    <dl
      className="grid grid-cols-[4.75rem_minmax(0,1fr)] gap-x-2 gap-y-0.5 pt-0.5 text-xs"
      data-proposal-record=""
    >
      {fields.map((field, index) => (
        <Fragment key={`${index}-${field.label}`}>
          <dt className="truncate text-[0.6875rem] leading-relaxed text-muted-foreground">
            {field.label}
          </dt>
          <dd className="m-0 min-w-0 leading-relaxed text-foreground/80">
            {field.type === "markdown" ? (
              <Markdown text={String(field.value)} className={cn(DENSE_MARKDOWN, "max-h-40 overflow-y-auto")} />
            ) : (
              formatProposalValue(field, field.value)
            )}
          </dd>
        </Fragment>
      ))}
    </dl>
  );
}
