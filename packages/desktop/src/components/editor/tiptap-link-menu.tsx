import { BubbleMenu } from "@tiptap/react/menus";
import { useEditorState } from "@tiptap/react";
import { ExternalLink, FileText, Link, Unlink } from "lucide-react";
import type { Editor } from "@tiptap/core";
import { useTranslation } from "react-i18next";
import { useCore } from "@notefig/core/react";
import { followLinkAndReport, linkKind } from "./follow-link";
import { isActiveIn } from "./active-formats";

const preventFocusLoss = (e: React.MouseEvent) => e.preventDefault();

// Module scope: BubbleMenu dispatches an options transaction into the editor
// whenever `shouldShow` changes identity, so an inline arrow cost one per
// render.
const showOnLink = ({ editor }: { editor: Editor }) =>
  isActiveIn(editor.state, "link");

interface LinkBubbleMenuProps {
  editor: Editor;
  onEdit: () => void;
  basePath: string;
  filePath: string;
}

export function LinkBubbleMenu({
  editor,
  onEdit,
  basePath,
  filePath,
}: LinkBubbleMenuProps) {
  const { t } = useTranslation();
  const { tabs, editors, platform } = useCore();
  // Subscribe to editor state — a plain getAttributes() read at render time
  // goes stale because nothing re-renders this component on selection change.
  const href = useEditorState({
    editor,
    selector: ({ editor }) =>
      (editor.getAttributes("link").href as string) || "",
  });
  const kind = linkKind(href);
  // A heading link shows its "#anchor" alone: the text already says it.
  const OpenIcon = { external: ExternalLink, heading: null, file: FileText }[
    kind
  ];
  const openTitle = {
    external: t("openInBrowser", { href }),
    heading: t("goToHeading"),
    file: t("openInNewTab"),
  }[kind];

  return (
    <BubbleMenu
      editor={editor}
      shouldShow={showOnLink}
    >
      <div className="flex items-center gap-0.5 rounded-md border bg-background p-1 shadow-md">
        <button
          className="flex items-center gap-1 rounded px-2 py-1 text-xs text-muted-foreground hover:bg-muted hover:text-foreground"
          onClick={() =>
            void followLinkAndReport(
              { fs: platform.fs, ui: platform.ui, tabs, editors },
              href,
              { filePath, basePath },
            )
          }
          onMouseDown={preventFocusLoss}
          title={openTitle}
        >
          {/* Show the full href: stripping the scheme would disguise an
              external "https://notes.md" as an internal-looking filename. */}
          {OpenIcon && <OpenIcon className="h-3.5 w-3.5 shrink-0" />}
          <span className="max-w-[10rem] truncate">{href}</span>
        </button>
        <button
          className="rounded px-2 py-1 text-xs text-muted-foreground hover:bg-muted hover:text-foreground"
          onClick={onEdit}
          onMouseDown={preventFocusLoss}
          title={t("editLink")}
        >
          <Link className="h-3.5 w-3.5" />
        </button>
        <button
          className="rounded px-2 py-1 text-xs text-muted-foreground hover:bg-muted hover:text-foreground"
          onClick={() => {
            editor.chain().focus().extendMarkRange("link").unsetLink().run();
          }}
          onMouseDown={preventFocusLoss}
          title={t("removeLink")}
        >
          <Unlink className="h-3.5 w-3.5" />
        </button>
      </div>
    </BubbleMenu>
  );
}
