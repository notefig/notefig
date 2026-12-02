/**
 * A change drawn as a card: the prompt widget's settled frame, a compact
 * header naming the file (a link when it is one of the workspace's) with
 * the lines added and removed, and the diff itself, by `@pierre/diffs` —
 * the library the code viewer is built on, highlighting with the Shiki
 * document code blocks share.
 *
 * A collapsible card starts as its header alone, and makes Pierre's diff
 * only once it is opened (and drops it when closed): a transcript's many
 * edits cost their headers until someone looks.
 *
 * Side by side where the change has both sides and its lines fit beside
 * each other; one unified column otherwise. Wrapped, never scrolled sideways. It follows the
 * app's theme with no code: Pierre's colours are `light-dark()` pairs,
 * picked by the page's `color-scheme` (dark under `html.dark`), once its
 * host stops asking for the OS's.
 */
import { useEffect, useRef, useState, type MouseEvent, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Braces, ChevronRight, FileDiff as FileDiffIcon } from "lucide-react";
import { FileDiff, type FileDiffMetadata } from "@pierre/diffs";
import { cn } from "@notefig/ui/utils";
import { OpenInNewTabContextMenu } from "@notefig/ui/open-in-new-tab-item";
import { openIntentOf, type OpenIntent } from "@notefig/ui/open-intent";
import { ControlButton } from "../block-controls/control-button";
import { diffStats } from "./patch";

/** What a side needs besides its code: gutter, indicator, padding. */
const SIDE_CHROME_PX = 56;
/** A code character at the card's size, near enough for a layout choice. */
const CHAR_PX = 7.8;
/** Lines longer than this wrap side by side as they would in one column. */
const FIT_COLUMNS = 80;

/**
 * Into the shadow root's `@layer unsafe`. The colour scheme is the page's
 * (Pierre's own `light dark` follows the OS), the background the card's
 * (Pierre mixes every tint against it), and the code is sized against the
 * card as a code block's is against its `<pre>`. With Pierre's header off
 * the code starts under the card's, so it drops the gap Pierre leaves for
 * a header-less diff, as it does under its own.
 */
const CSS = `
:host {
  color-scheme: inherit;
  --diffs-light-bg: hsl(var(--card));
  --diffs-dark-bg: hsl(var(--card));
  --diffs-font-size: 0.8571429em;
  --diffs-line-height: 1.6667em;
}
[data-code] {
  padding-top: 0;
}
`;

/** The file a change is to, as the host resolved it. */
export interface DiffFile {
  /** How to name it: workspace-relative where it is in one. */
  label: string;
  /** Opens it — in place of the tab in front unless the gesture asks for
   *  a new tab (`openIntentOf`); absent when it isn't a file of the
   *  workspace. */
  open?: (intent?: OpenIntent) => void;
}

export function DiffCard({
  diff,
  file,
  icon,
  onEdit,
  collapsible = false,
  className,
}: {
  diff: FileDiffMetadata;
  file: DiffFile;
  /** The file's type icon; a generic diff glyph without one. */
  icon?: ReactNode;
  /** Shows the block's source, where it has one to edit. */
  onEdit?: () => void;
  /** Starts closed, its header opening and closing it. */
  collapsible?: boolean;
  className?: string;
}) {
  const [open, setOpen] = useState(!collapsible);
  // The header toggles it, but for its own controls (the file link).
  const toggleFrom = (event: MouseEvent) => {
    if (!(event.target as Element).closest("button")) setOpen(!open);
  };
  const { added, removed } = diffStats(diff);
  const slash = file.label.lastIndexOf("/");
  return (
    <div
      className={cn("not-prose w-full select-text overflow-hidden rounded-lg border border-border/60 bg-card/80 text-xs", className)}
      data-diff-card
    >
      <div
        className={cn(
          "flex h-6 items-center gap-1.5 pl-1.5 pr-1 text-[0.6875rem] text-muted-foreground",
          open && "border-b border-border/60",
          collapsible && "cursor-pointer",
        )}
        onClick={collapsible ? toggleFrom : undefined}
      >
        {collapsible && <Toggle open={open} onToggle={() => setOpen(!open)} />}
        <FileLabel open={file.label ? file.open : undefined} icon={icon ?? <FileDiffIcon className="size-3 shrink-0" />} name={file.label}>
          {file.label && (
            <>
              <span>{file.label.slice(0, slash + 1)}</span>
              <span className="font-medium text-foreground">{file.label.slice(slash + 1)}</span>
            </>
          )}
        </FileLabel>
        {added > 0 && <span className="shrink-0 tabular-nums text-success">+{added}</span>}
        {removed > 0 && <span className="shrink-0 tabular-nums text-destructive">−{removed}</span>}
        {onEdit && <EditButton onEdit={onEdit} />}
      </div>
      {open && <DiffBody diff={diff} />}
    </div>
  );
}

/** Opens and closes a collapsible card. */
function Toggle({ open, onToggle }: { open: boolean; onToggle: () => void }) {
  const { t } = useTranslation();
  const label = t(open ? "diffBlockHide" : "diffBlockShow");
  return (
    <ControlButton
      title={label}
      aria-expanded={open}
      aria-label={label}
      data-diff-toggle
      onClick={onToggle}
    >
      <ChevronRight className={cn("transition-transform", open && "rotate-90")} />
    </ControlButton>
  );
}

function EditButton({ onEdit }: { onEdit: () => void }) {
  const { t } = useTranslation();
  return (
    <ControlButton
      title={t("diffBlockEdit")}
      aria-label={t("diffBlockEdit")}
      data-diff-edit
      className="ml-auto"
      onClick={onEdit}
    >
      <Braces />
    </ControlButton>
  );
}

/** The file's icon and name: the way to it, where it is a workspace file. */
function FileLabel({
  open,
  icon,
  name,
  children,
}: {
  open?: (intent?: OpenIntent) => void;
  icon: ReactNode;
  /** The file, as its tooltip names it. */
  name: string;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  const className = "min-w-0 truncate text-left";
  if (!open) {
    return (
      <>
        {icon}
        <span className={className}>{children}</span>
      </>
    );
  }
  return (
    <OpenInNewTabContextMenu label={t("openInNewTab")} onOpenInNewTab={() => open("new-tab")}>
      <ControlButton
        title={name}
        shape="label"
        className="min-w-0 shrink"
        onClick={(event) => open(openIntentOf(event))}
      >
        {icon}
        <span className={className}>{children}</span>
      </ControlButton>
    </OpenInNewTabContextMenu>
  );
}

/** Pierre's diff, its own header off: the card's is the header. */
function DiffBody({ diff }: { diff: FileDiffMetadata }) {
  const host = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const container = host.current!;
    const changed = (side: "additionLines" | "deletionLines") => diff.hunks.some((hunk) => hunk[side] > 0);
    const canSplit = changed("additionLines") && changed("deletionLines");
    const longest = Math.min(
      FIT_COLUMNS,
      Math.max(0, ...[...diff.additionLines, ...diff.deletionLines].map((line) => line.trimEnd().length)),
    );
    const fits = (width: number) => width / 2 - SIDE_CHROME_PX >= longest * CHAR_PX;
    const styleAt = (width: number): "split" | "unified" => (canSplit && fits(width) ? "split" : "unified");
    const options = { overflow: "wrap", disableFileHeader: true, unsafeCSS: CSS } as const;
    let style = styleAt(container.clientWidth);
    const view = new FileDiff({ ...options, diffStyle: style });
    view.render({ fileDiff: diff, containerWrapper: container });
    const resizes = new ResizeObserver(([entry]) => {
      const next = styleAt(entry.contentRect.width);
      if (next === style) return;
      style = next;
      view.setOptions({ ...options, diffStyle: style });
      view.rerender();
    });
    if (canSplit) resizes.observe(container);
    return () => {
      resizes.disconnect();
      view.cleanUp();
    };
  }, [diff]);
  return <div ref={host} />;
}
