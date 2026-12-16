/**
 * A proposal (MET-322): what the agent is about to do outside the
 * workspace, as values the user can change before saying yes. It reads as
 * part of the page — label and value in the document's own type, no field
 * boxes until one is hovered or edited — with one accent action. Accept or
 * Decline sends the session the reply (./answer.ts); the agent acts only
 * on an Accepted one, with the values it lists.
 *
 * The edits are written into the widget's state as they're made, so they
 * are in the file: a reload, or another machine, shows them.
 */
import { Fragment, useEffect, useId, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Check, RotateCcw, X } from "lucide-react";
import { cn } from "@notefig/ui/utils";
import type {
  ProposalData,
  ProposalField,
  ProposalState,
  ProposalValue,
} from "@notefig/shared/agent";
import { ControlButton } from "../../../block-controls/control-button";
import { ChoiceChip } from "../../../prompt/ui/choice-chip";
import { usePromptWidgetHost } from "../../../prompt/host-context";
import type { AgentWidgetFaceProps } from "../../face";
import { WIDGET_FIELD } from "../../caret";
import {
  composeProposalReply,
  editedCount,
  formatProposalValue,
  proposalValues,
  sameProposalValue,
} from "./answer";

export function ProposalFace({
  data,
  state,
  update,
  act,
  live,
  header,
  reply,
}: AgentWidgetFaceProps<ProposalData, ProposalState>) {
  const { t } = useTranslation();
  const [note, setNote] = useState("");
  const [expanded, setExpanded] = useState(false);
  const values = proposalValues(data.fields, state);
  const edited = editedCount(data.fields, values);
  const decision = state?.decision ?? null;
  const open = decision === null;

  const edit = (index: number, value: ProposalValue) => {
    const next = values.slice();
    next[index] = value;
    update({ ...state, values: next });
  };
  const answer = (accepted: boolean) => {
    if (live) act(answeredState(values, accepted, note), composeProposalReply({ fields: data.fields, values, accepted, note }));
  };
  const onKeyDown = (event: React.KeyboardEvent) => {
    if (open && event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      answer(true);
    }
  };

  return (
    <div className="flex flex-col gap-1.5" data-proposal={decision ?? "open"} onKeyDown={onKeyDown}>
      {header(open && edited > 0 ? <EditedCount count={edited} onReset={() => update({ ...state, values: undefined })} /> : null)}
      <ProposalHeading data={data} decision={decision} edited={edited} />
      {(open || expanded) && (
        <ProposalFields fields={data.fields} values={values} readOnly={!open || !live} onEdit={edit} />
      )}
      {open ? (
        <ProposalFooter
          live={live}
          note={note}
          onNote={setNote}
          action={data.action ?? t("proposalAccept")}
          onAnswer={answer}
        />
      ) : (
        <AnsweredRow note={state?.note} reply={reply} expanded={expanded} onToggle={() => setExpanded(!expanded)} />
      )}
    </div>
  );
}

/** What answering records: the values sent, the decision, the note. */
function answeredState(values: ProposalValue[], accepted: boolean, note: string): ProposalState {
  const typed = note.trim();
  return { values, decision: accepted ? "accepted" : "declined", ...(typed ? { note: typed } : {}) };
}

function EditedCount({ count, onReset }: { count: number; onReset: () => void }) {
  const { t } = useTranslation();
  return (
    <span className="flex items-center gap-1">
      <span className="text-foreground/80">{t("proposalEdited", { count })}</span>
      <ControlButton shape="label" data-proposal-reset="" onClick={onReset}>
        <RotateCcw />
        {t("proposalReset")}
      </ControlButton>
    </span>
  );
}

/** The title, with the outcome once answered, or what accepting does. */
function ProposalHeading({
  data,
  decision,
  edited,
}: {
  data: ProposalData;
  decision: ProposalState["decision"] | null;
  edited: number;
}) {
  const { t } = useTranslation();
  const outcome =
    decision === "declined"
      ? t("proposalDeclined")
      : edited > 0
        ? t("proposalAcceptedEdits", { count: edited })
        : t("proposalAccepted");
  return (
    <div className="flex flex-col">
      <div className="flex items-baseline gap-2">
        {decision === "accepted" && <Check aria-hidden className="size-3.5 self-center text-success" strokeWidth={2.4} />}
        {decision === "declined" && <X aria-hidden className="size-3.5 self-center text-muted-foreground" strokeWidth={2.4} />}
        <span className="text-[0.8125rem] font-semibold leading-5">{data.title}</span>
        {decision && <span className="text-xs text-muted-foreground">{outcome}</span>}
      </div>
      {!decision && data.summary && (
        <span className="text-xs leading-5 text-muted-foreground">{data.summary}</span>
      )}
    </div>
  );
}

/** Below an answered proposal: the note that went with it, what became of
 *  the reply (the node view's `reply`), and its values a click away. */
function AnsweredRow({
  note,
  reply,
  expanded,
  onToggle,
}: {
  note?: string;
  reply: ReactNode;
  expanded: boolean;
  onToggle: () => void;
}) {
  const { t } = useTranslation();
  return (
    <div className="flex flex-col gap-1 text-xs leading-5 text-muted-foreground">
      {note && (
        <span className="min-w-0">
          {t("proposalYourNote")} <span className="text-foreground/80">{note}</span>
        </span>
      )}
      <div className="flex min-w-0 items-start gap-1.5">
        {reply}
        <ControlButton shape="label" aria-expanded={expanded} data-proposal-toggle="" onClick={onToggle}>
          {expanded ? t("proposalHideValues") : t("proposalShowValues")}
        </ControlButton>
      </div>
    </div>
  );
}

function ProposalFooter({
  live,
  note,
  onNote,
  action,
  onAnswer,
}: {
  live: boolean;
  note: string;
  onNote: (note: string) => void;
  action: string;
  onAnswer: (accepted: boolean) => void;
}) {
  const { t } = useTranslation();
  return (
    <div className="-mx-1.5 mt-0.5 flex items-center gap-1 border-t border-border/60 pt-1.5">
      <input
        type="text"
        aria-label={t("proposalNoteLabel")}
        {...{ [WIDGET_FIELD]: "" }}
        placeholder={t("proposalNote")}
        value={note}
        disabled={!live}
        onChange={(event) => onNote(event.target.value)}
        className="h-6 min-w-0 flex-1 bg-transparent px-1.5 text-xs text-foreground outline-none placeholder:text-muted-foreground disabled:opacity-60"
      />
      {live ? (
        <>
          <ChoiceChip control data-proposal-answer="decline" onClick={() => onAnswer(false)}>
            {t("proposalDecline")}
          </ChoiceChip>
          <ChoiceChip control proposed data-proposal-answer="accept" onClick={() => onAnswer(true)}>
            {action}
          </ChoiceChip>
        </>
      ) : (
        <span className="text-xs text-muted-foreground" data-proposal-ended="">
          {t("proposalSessionEnded")}
        </span>
      )}
    </div>
  );
}

/** The fields, a label beside each value. Read-only once answered (shown
 *  on request) or when the session is gone. */
function ProposalFields({
  fields,
  values,
  readOnly,
  onEdit,
}: {
  fields: readonly ProposalField[];
  values: readonly ProposalValue[];
  readOnly: boolean;
  onEdit: (index: number, value: ProposalValue) => void;
}) {
  const id = useId();
  return (
    <div className="-mx-1.5 mt-0.5 grid grid-cols-[fit-content(8rem)_minmax(0,1fr)] gap-x-3 gap-y-0.5">
      {fields.map((field, index) => {
        const value = values[index];
        const changed = !sameProposalValue(value, field.value);
        const fieldId = `${id}-${index}`;
        return (
          <Fragment key={`${index}-${field.label}`}>
            <label
              htmlFor={fieldId}
              title={field.label}
              className="flex h-6 min-w-0 items-center gap-1.5 self-start pl-1.5 text-xs text-muted-foreground"
            >
              <span aria-hidden className={cn("size-[5px] shrink-0 rounded-full", changed ? "bg-foreground" : "bg-transparent")} />
              <span className="truncate">{field.label}</span>
            </label>
            <div
              className="min-w-0"
              data-proposal-field={field.label}
              {...(readOnly ? {} : { [WIDGET_FIELD]: "" })}
              data-proposal-type={field.type ?? "text"}
              data-proposal-edited={changed || undefined}
            >
              {readOnly ? (
                <ReadOnlyValue field={field} value={value} />
              ) : (
                <FieldControl
                  id={fieldId}
                  field={field}
                  value={value}
                  changed={changed}
                  onChange={(next) => onEdit(index, next)}
                />
              )}
            </div>
          </Fragment>
        );
      })}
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

/** Markdown in the block's type: list markers and tight gaps set here, as
 *  the block sits outside the editor's prose styles. */
const BLOCK_MARKDOWN = cn(
  "text-xs leading-[1.125rem] text-foreground/85",
  "[&_p]:my-1 [&_ul]:my-1 [&_ol]:my-1 [&_li]:my-0 [&_li_p]:my-0",
  "[&_ul]:list-disc [&_ol]:list-decimal [&_ul]:pl-[1.125rem] [&_ol]:pl-[1.125rem]",
  "[&_h1]:my-1 [&_h2]:my-1 [&_h3]:my-1 [&_h1]:text-xs [&_h2]:text-xs [&_h3]:text-xs [&_h1]:font-semibold [&_h2]:font-semibold [&_h3]:font-semibold",
  "[&_code]:rounded [&_code]:bg-muted [&_code]:px-1 [&_code]:text-[0.6875rem]",
  "[&_pre]:my-1 [&_pre]:py-1 [&>*:first-child]:mt-0 [&>*:last-child]:mb-0",
);

/** The shell every control shares: text until hovered or focused, tinted
 *  once the user has changed it. */
function shellClass(changed: boolean): string {
  return cn(
    "w-full rounded-md px-1.5 text-xs text-foreground outline-none transition-colors",
    "focus:bg-background focus:ring-1 focus:ring-border focus-within:bg-background focus-within:ring-1 focus-within:ring-border",
    changed ? "bg-accent" : "bg-transparent hover:bg-accent/60",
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
      return <TextControl {...props} value={String(value)} />;
  }
}

/** One line of text that wraps when it's long, so a long title reads whole. */
function TextControl({ id, value, changed, onChange }: ControlProps<string>) {
  return (
    <textarea
      id={id}
      rows={1}
      spellCheck={false}
      value={value}
      onChange={(event) => onChange(event.target.value.replace(/\n/g, " "))}
      onKeyDown={(event) => {
        if (event.key === "Enter" && !event.metaKey && !event.ctrlKey) event.preventDefault();
      }}
      className={cn(shellClass(changed), "block min-h-6 resize-none py-[3px] leading-[1.125rem] [field-sizing:content]")}
    />
  );
}

/** Longer text that may hold markdown: read rendered, written raw. A click
 *  or Tab on it opens the source; leaving it renders it again. */
function MarkdownControl({ id, value, changed, onChange }: ControlProps<string>) {
  const { Markdown } = usePromptWidgetHost().slots;
  const [editing, setEditing] = useState(false);
  if (editing) {
    return (
      <textarea
        id={id}
        autoFocus
        value={value}
        onChange={(event) => onChange(event.target.value)}
        onBlur={() => setEditing(false)}
        onKeyDown={(event) => {
          if (event.key !== "Escape") return;
          // Back to the rendered value, the caret on it: a second Escape
          // leaves the widget (../../caret.ts).
          event.stopPropagation();
          setEditing(false);
          requestAnimationFrame(() => document.getElementById(id)?.focus({ preventScroll: true }));
        }}
        className={cn(shellClass(changed), "block max-h-72 min-h-12 resize-none py-[3px] leading-[1.125rem] [field-sizing:content]")}
      />
    );
  }
  return (
    <button
      id={id}
      type="button"
      onClick={() => setEditing(true)}
      className={cn(shellClass(changed), "block max-h-72 cursor-text overflow-y-auto py-[3px] text-left")}
    >
      <Markdown text={value} className={BLOCK_MARKDOWN} />
    </button>
  );
}

/** Short labels as chips: × takes one off, Enter or a comma adds what is
 *  typed, Backspace in the empty input takes the last off. */
function TagsControl({ id, value, changed, onChange }: ControlProps<string[]>) {
  const { t } = useTranslation();
  const [typed, setTyped] = useState("");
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
    <div className={cn(shellClass(changed), "flex min-h-6 flex-wrap items-center gap-1 py-0.5")}>
      {value.map((tag) => (
        <span
          key={tag}
          data-proposal-tag={tag}
          className="flex h-5 items-center gap-0.5 rounded-full bg-muted pl-1.5 pr-0.5 text-xs text-foreground/80"
        >
          {tag}
          <button
            type="button"
            aria-label={t("proposalRemoveTag", { tag })}
            className="flex size-4 items-center justify-center text-muted-foreground hover:text-foreground"
            onClick={() => onChange(value.filter((each) => each !== tag))}
          >
            <X aria-hidden className="size-2.5" strokeWidth={2.6} />
          </button>
        </span>
      ))}
      <input
        id={id}
        type="text"
        spellCheck={false}
        value={typed}
        placeholder={t("proposalAddTag")}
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
        className="h-5 min-w-12 flex-1 bg-transparent px-1 text-xs text-foreground outline-none placeholder:text-muted-foreground/70"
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
    <div className={cn(shellClass(changed), "flex h-6 items-center gap-1")}>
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
        className="min-w-2 max-w-28 bg-transparent text-xs tabular-nums outline-none [field-sizing:content]"
      />
      {field.unit && <span className="text-xs text-muted-foreground">{field.unit}</span>}
    </div>
  );
}

/** One step of an ordered scale, low to high. The arrows move along it, as
 *  in any radio group. */
function ScaleControl({ id, field, value, changed, onChange }: ControlProps<string>) {
  const steps = field.steps ?? [];
  const at = steps.indexOf(value);
  return (
    <div
      id={id}
      role="radiogroup"
      aria-label={field.label}
      tabIndex={-1}
      className={cn(shellClass(changed), "flex min-h-6 flex-wrap items-center gap-0.5 py-0.5")}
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
              "h-5 rounded-[5px] border px-1.5 text-xs tabular-nums transition-colors",
              picked
                ? "border-border bg-background font-medium text-foreground shadow-xs"
                : "border-transparent text-muted-foreground hover:text-foreground",
            )}
          >
            {step}
          </button>
        );
      })}
    </div>
  );
}

/** A value as the answered block shows it. */
function ReadOnlyValue({ field, value }: { field: ProposalField; value: ProposalValue }): ReactNode {
  const { Markdown } = usePromptWidgetHost().slots;
  if (field.type === "markdown") {
    return (
      <div className="px-1.5 py-[3px]">
        <Markdown text={String(value)} className={BLOCK_MARKDOWN} />
      </div>
    );
  }
  return (
    <span className="block px-1.5 py-[3px] text-xs leading-[1.125rem] text-foreground/85">
      {formatProposalValue(field, value)}
    </span>
  );
}
