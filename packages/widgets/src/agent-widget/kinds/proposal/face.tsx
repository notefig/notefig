/**
 * A proposal (MET-322): what the agent is about to do outside the
 * workspace, as values the user can change before saying yes. It reads as
 * the prompt widget's question does: the title as the heading, the values
 * under it as label and value, the answers as the same chips its options
 * are (⌥⇧ and a digit), and the reply row last, for a note that goes with
 * the answer. Accept or Decline sends the session the reply (./answer.ts);
 * the agent acts only on an Accepted one, with the values it lists.
 *
 * The edits are written into the widget's state as they're made, so they
 * are in the file: a reload, or another machine, shows them.
 */
import { Fragment, useEffect, useId, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { X } from "lucide-react";
import { cn } from "@notefig/ui/utils";
import {
  AGENT_WIDGET_LIMITS,
  type ProposalData,
  type ProposalField,
  type ProposalState,
  type ProposalValue,
} from "@notefig/shared/agent";
import { ControlButton } from "../../../block-controls/control-button";
import { ChoiceChip, pickedChipClass } from "../../../prompt/ui/choice-chip";
import { choiceChipBaseClass, choiceChipClass } from "../../../prompt/ui/widget-response-view";
import { usePromptWidgetHost } from "../../../prompt/host-context";
import type { AgentWidgetFaceProps } from "../../face";
import { composing, WIDGET_ENTRY, WIDGET_FIELD, WIDGET_ITEM } from "../../caret";
import { composeProposalReply, formatProposalValue, proposalValues } from "./answer";

type Props = AgentWidgetFaceProps<ProposalData, ProposalState>;

export function ProposalFace(props: Props) {
  return props.state?.decision ? <AnsweredProposal {...props} decision={props.state.decision} /> : <OpenProposal {...props} />;
}

/** Waiting on the user: the values to edit, the answers, the reply row. */
function OpenProposal({ data, state, update, act, live, header, note, composer }: Props) {
  const { t } = useTranslation();
  const values = proposalValues(data.fields, state);
  const edit = (index: number, value: ProposalValue) => {
    const next = values.slice();
    next[index] = value;
    update({ ...state, values: next });
  };
  const answer = (accepted: boolean) => {
    if (live) act(answeredState(values, accepted, note), composeProposalReply({ fields: data.fields, values, accepted, note }));
  };
  const onKeyDown = (event: React.KeyboardEvent) => {
    if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      answer(true);
    }
  };
  return (
    <div className="flex flex-col" data-proposal="open" onKeyDown={onKeyDown}>
      {header(<ProposalTitle title={data.title} />)}
      <div className="flex flex-col gap-1.5 px-2 pb-1">
        {data.summary && <p className="text-xs text-muted-foreground">{data.summary}</p>}
        <ProposalFields fields={data.fields} values={values} readOnly={!live} onEdit={edit} />
        {live && (
          // A caret stop of its own, between the fields and the reply row:
          // ArrowLeft/Right between the answers, Enter picks one.
          <div className="flex flex-wrap items-center gap-1.5 pt-0.5" {...{ [WIDGET_FIELD]: "" }}>
            <ChoiceChip control className={CHIP_FOCUS} {...ITEM} data-proposal-answer="decline" onClick={() => answer(false)}>
              {t("proposalDecline")}
            </ChoiceChip>
            <ChoiceChip
              control
              proposed
              className={CHIP_FOCUS}
              {...ITEM}
              {...{ [WIDGET_ENTRY]: "" }}
              data-proposal-answer="accept"
              onClick={() => answer(true)}
            >
              {data.action ?? t("proposalAccept")}
            </ChoiceChip>
          </div>
        )}
      </div>
      {composer}
    </div>
  );
}

/** Answered: how, its values a click away, the note that went with it,
 *  what became of the reply, and the reply row. */
function AnsweredProposal({
  data,
  state,
  header,
  composer,
  reply,
  decision,
}: Props & { decision: NonNullable<ProposalState["decision"]> }) {
  const { t } = useTranslation();
  const [expanded, setExpanded] = useState(false);
  const declined = decision === "declined";
  return (
    <div className="flex flex-col" data-proposal={decision}>
      {header(<ProposalTitle title={data.title} outcome={t(declined ? "proposalDeclined" : "proposalAccepted")} />, {
        tone: declined ? "declined" : "accepted",
        extra: (
          <ControlButton shape="label" aria-expanded={expanded} data-proposal-toggle="" onClick={() => setExpanded(!expanded)}>
            {expanded ? t("proposalHideValues") : t("proposalShowValues")}
          </ControlButton>
        ),
      })}
      {expanded && (
        <div className="px-2 pb-1">
          <ProposalFields fields={data.fields} values={proposalValues(data.fields, state)} readOnly onEdit={() => {}} />
        </div>
      )}
      {state?.note && (
        <p className="px-2 pb-1 text-xs text-muted-foreground">
          {t("proposalYourNote")} <span className="text-foreground/80">{state.note}</span>
        </p>
      )}
      {reply}
      {composer}
    </div>
  );
}

/** What answering records: the values sent, the decision, the note. */
function answeredState(values: ProposalValue[], accepted: boolean, note: string): ProposalState {
  const typed = note.trim();
  return { values, decision: accepted ? "accepted" : "declined", ...(typed ? { note: typed } : {}) };
}

/** The heading: the title, and once answered, how. */
function ProposalTitle({ title, outcome }: { title: string; outcome?: string }) {
  return (
    <span className="flex min-w-0 flex-1 items-baseline gap-1.5 text-xs">
      <span className="min-w-0 truncate font-medium text-foreground">{title}</span>
      {outcome && <span className="shrink-0 text-muted-foreground">{outcome}</span>}
    </span>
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
    <div className="grid grid-cols-[fit-content(8rem)_minmax(0,1fr)] gap-x-3 gap-y-0.5">
      {fields.map((field, index) => {
        const value = values[index];
        const fieldId = `${id}-${index}`;
        return (
          <Fragment key={`${index}-${field.label}`}>
            <label
              htmlFor={fieldId}
              title={field.label}
              className="flex h-6 min-w-0 items-center self-start text-xs text-muted-foreground"
            >
              <span className="truncate">{field.label}</span>
            </label>
            <div
              className="min-w-0"
              data-proposal-field={field.label}
              {...(readOnly ? {} : { [WIDGET_FIELD]: "" })}
              data-proposal-type={field.type ?? "text"}
            >
              {readOnly ? (
                <ReadOnlyValue field={field} value={value} />
              ) : (
                <FieldControl id={fieldId} field={field} value={value} onChange={(next) => onEdit(index, next)} />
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
  onChange: (value: Value) => void;
};

/** Markdown in the block's type: list markers and tight gaps set here, as
 *  the block sits outside the editor's prose styles. The read-only value
 *  and the editor share it, so editing doesn't move a line. */
const BLOCK_MARKDOWN = cn(
  "text-xs leading-[1.125rem] text-foreground/85",
  "[&_p]:my-1 [&_ul]:my-1 [&_ol]:my-1 [&_li]:my-0 [&_li_p]:my-0",
  "[&_ul]:list-disc [&_ol]:list-decimal [&_ul]:pl-[1.125rem] [&_ol]:pl-[1.125rem]",
  "[&_h1]:my-1 [&_h2]:my-1 [&_h3]:my-1 [&_h1]:text-xs [&_h2]:text-xs [&_h3]:text-xs [&_h1]:font-semibold [&_h2]:font-semibold [&_h3]:font-semibold",
  "[&_code]:rounded [&_code]:bg-muted [&_code]:px-1 [&_code]:text-[0.6875rem]",
  "[&_pre]:my-1 [&_pre]:py-1 [&>*:first-child]:mt-0 [&>*:last-child]:mb-0",
);

/** The box a typed value sits in: text at rest, a hairline on hover, the
 *  field's border and ground while the caret is in it. One border, never a
 *  ring on top of it. */
const FIELD_SHELL = cn(
  "w-full rounded-md border border-transparent px-1.5 text-xs text-foreground outline-none transition-colors",
  "hover:border-border/60 focus:border-border focus:bg-background focus-within:border-border focus-within:bg-background",
);

/** A chip the keys can be on: ringed, as a question's focused option is. */
const CHIP_FOCUS = "outline-none focus-visible:ring-1 focus-visible:ring-ring";
/** One of a stop's items, which ArrowLeft/Right go between (../../caret.ts). */
const ITEM = { [WIDGET_ITEM]: "" };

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
function TextControl({ id, value, onChange }: ControlProps<string>) {
  return (
    <textarea
      id={id}
      rows={1}
      spellCheck={false}
      value={value}
      maxLength={AGENT_WIDGET_LIMITS.value}
      onChange={(event) => onChange(event.target.value.replace(/\n/g, " "))}
      onKeyDown={(event) => {
        if (event.key === "Enter" && !event.metaKey && !event.ctrlKey) event.preventDefault();
      }}
      className={cn(FIELD_SHELL, "block min-h-6 resize-none py-[3px] leading-[1.125rem] [field-sizing:content]")}
    />
  );
}

/** Longer text that may hold markdown, edited as it reads: the app's
 *  markdown editor, rendered while typed into. */
function MarkdownControl({ id, field, value, onChange }: ControlProps<string>) {
  const { MarkdownEditor } = usePromptWidgetHost().slots;
  return (
    <div className={cn(FIELD_SHELL, "max-h-72 overflow-y-auto py-[3px]")}>
      <MarkdownEditor
        id={id}
        label={field.label}
        value={value}
        // Past what the widget's state holds, the rest isn't kept.
        onChange={(next) => onChange(next.slice(0, AGENT_WIDGET_LIMITS.value))}
        className={BLOCK_MARKDOWN}
      />
    </div>
  );
}

/** Short labels as chips, the question's chips, and a dashed chip after
 *  them that takes a new one: Enter or a comma adds what is typed. The
 *  arrows go from chip to chip; Backspace or Delete takes the chip the keys
 *  are on off, as Backspace in the empty input takes the last; × too. */
function TagsControl({ id, value, onChange }: ControlProps<string[]>) {
  const { t } = useTranslation();
  const [typed, setTyped] = useState("");
  const add = (text: string) => {
    setTyped("");
    const next = [...value];
    for (const part of text.split(",")) {
      const tag = part.trim().slice(0, AGENT_WIDGET_LIMITS.chip);
      if (tag && !next.includes(tag) && next.length < AGENT_WIDGET_LIMITS.tags) next.push(tag);
    }
    if (next.length > value.length) onChange(next);
  };
  const remove = (tag: string, chip: HTMLElement) => {
    // The keys stay in the field: on the chip before it, else the input.
    const items = [...(chip.parentElement?.querySelectorAll<HTMLElement>(`[${WIDGET_ITEM}]`) ?? [])];
    const at = items.indexOf(chip);
    const landing = items[at - 1] ?? items[at + 1];
    onChange(value.filter((each) => each !== tag));
    requestAnimationFrame(() => (landing?.isConnected ? landing : chip.parentElement?.querySelector("input"))?.focus());
  };
  return (
    <div className="flex min-h-6 flex-wrap items-center gap-1 py-0.5">
      {value.map((tag) => (
        <span
          key={tag}
          tabIndex={-1}
          {...ITEM}
          data-proposal-tag={tag}
          className={cn(choiceChipBaseClass, CHIP_FOCUS, "h-5 gap-0.5 py-0 pl-2 pr-0.5")}
          onKeyDown={(event) => {
            if (event.key !== "Backspace" && event.key !== "Delete") return;
            event.preventDefault();
            remove(tag, event.currentTarget);
          }}
        >
          {tag}
          <button
            type="button"
            tabIndex={-1}
            aria-label={t("proposalRemoveTag", { tag })}
            className="flex size-4 items-center justify-center rounded text-muted-foreground hover:text-foreground"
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
        {...ITEM}
        {...{ [WIDGET_ENTRY]: "" }}
        value={typed}
        maxLength={AGENT_WIDGET_LIMITS.chip}
        disabled={value.length >= AGENT_WIDGET_LIMITS.tags}
        placeholder={t("proposalAddTag")}
        onChange={(event) => {
          const text = event.target.value;
          if (text.includes(",")) add(text);
          else setTyped(text);
        }}
        onBlur={() => add(typed)}
        onKeyDown={(event) => {
          if (composing(event.nativeEvent)) return;
          if (event.key === "Enter" && !event.metaKey && !event.ctrlKey) {
            event.preventDefault();
            add(typed);
          } else if (event.key === "Backspace" && typed === "" && value.length > 0) {
            onChange(value.slice(0, -1));
          }
        }}
        className={cn(
          choiceChipBaseClass,
          "h-5 min-w-12 border-dashed bg-transparent py-0 outline-none [field-sizing:content] placeholder:text-muted-foreground",
          "focus:border-solid focus:border-border focus:bg-background",
        )}
      />
    </div>
  );
}

/** A number, with its unit after it. What is typed stays as typed until it
 *  reads as a number; a change from outside replaces it. */
function NumberControl({ id, field, value, onChange }: ControlProps<number>) {
  const [typed, setTyped] = useState(String(value));
  useEffect(() => {
    setTyped((current) => (Number(current) === value ? current : String(value)));
  }, [value]);
  return (
    <div className={cn(FIELD_SHELL, "flex h-6 w-fit min-w-16 items-center gap-1")}>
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
        // Left empty or not a number, it shows the value it still holds.
        onBlur={() => setTyped(String(value))}
        className="min-w-2 max-w-28 bg-transparent text-xs tabular-nums outline-none [field-sizing:content]"
      />
      {field.unit && <span className="text-xs text-muted-foreground">{field.unit}</span>}
    </div>
  );
}

/** One step of an ordered scale, low to high, as the question's chips: the
 *  picked one wears a picked option's look. The arrows go from step to
 *  step, as between a question's options; Enter or Space picks. */
function ScaleControl({ id, field, value, onChange }: ControlProps<string>) {
  return (
    <div id={id} role="radiogroup" aria-label={field.label} className="flex min-h-6 flex-wrap items-center gap-1 py-0.5">
      {(field.steps ?? []).map((step) => {
        const picked = step === value;
        return (
          <button
            key={step}
            type="button"
            role="radio"
            aria-checked={picked}
            tabIndex={picked ? 0 : -1}
            {...ITEM}
            data-proposal-step={step}
            onClick={() => onChange(step)}
            className={cn(choiceChipClass, "h-5 py-0 tabular-nums", CHIP_FOCUS, picked && pickedChipClass)}
          >
            {step}
          </button>
        );
      })}
    </div>
  );
}

/** A value as the answered block shows it: markdown rendered, tags as
 *  chips, the rest as text. */
function ReadOnlyValue({ field, value }: { field: ProposalField; value: ProposalValue }): ReactNode {
  const { Markdown } = usePromptWidgetHost().slots;
  if (field.type === "markdown") {
    return (
      <div className="px-1.5 py-[3px]">
        <Markdown text={String(value)} className={BLOCK_MARKDOWN} />
      </div>
    );
  }
  if (Array.isArray(value)) {
    return (
      <div className="flex min-h-6 flex-wrap items-center gap-1 py-0.5">
        {value.map((tag) => (
          <span key={tag} className={cn(choiceChipBaseClass, "h-5 py-0")}>
            {tag}
          </span>
        ))}
      </div>
    );
  }
  return (
    <span className="block px-1.5 py-[3px] text-xs leading-[1.125rem] text-foreground/85">
      {formatProposalValue(field, value)}
    </span>
  );
}
