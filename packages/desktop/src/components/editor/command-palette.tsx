import { useCallback, useEffect, useRef, useState } from "react";
import { remoteLabel } from "@notefig/git";
import {
  ArrowDownToLine,
  ArrowUpFromLine,
  ChartColumn,
  FilePlus,
  FileX,
  FolderOpen,
  FolderPlus,
  KeyRound,
  Maximize2,
  MessageSquareText,
  PanelLeft,
  Redo2,
  Search,
  Settings,
  SunMoon,
  TextSearch,
  Undo2,
} from "lucide-react";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandSeparator,
  defaultFilter,
} from "@notefig/ui/command";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from "@notefig/ui/dialog";
import { useHotkey, formatForDisplay } from "@tanstack/react-hotkeys";
import { useTheme } from "../theme-provider";
import { useAppSettings } from "@/hooks/use-app-settings";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import { toast } from "sonner";
import type { Core } from "@notefig/core";
import type { CredentialStatus } from "@/adapters/platform-adapter.interface";
import { ScratchpadIcon } from "@/components/editor/scratchpad-icon";
import { getLocalizedCommandKeywords } from "@/utils/command-keywords";
import { useOpenProjectFromPicker } from "@/hooks/use-open-project";
import type { MenuAction } from "@/modules/action-contexts";
import { canOpenFile } from "@/modules/editors";
import type { WorkspaceFileSearchResult } from "@/modules/files";
import { useFileSearch } from "@/modules/files/react";
import { CommandActionItems, runAction } from "@/components/menu-actions";
import { FileTypeIcon } from "./file-type-icon";
import { useCore } from "@notefig/core/react";
import { path as pathutil } from "@/utils/path";
import type { FeedbackApi } from "@/modules/feedback";
import { FEEDBACK_HOTKEY } from "@/modules/feedback/react";

interface CommandPaletteProps {
  open: boolean;
  workspacePath: string;
  /** The tab in front, whose actions the palette lists with the app's. */
  activeTabId?: string | null;
  onOpenChange: (open: boolean) => void;
  onNewScratchpad?: () => void;
  onNewFile?: () => void;
  onNewDirectory?: () => void;
  onCloseFile?: () => void;
  onUndo?: () => void;
  onRedo?: () => void;
  onOpenSettings?: () => void;
  onOpenUsageSettings?: () => void;
  onToggleSidebar?: () => void;
  onToggleFullscreen?: () => void | Promise<void>;
  onSearchInFile?: () => void;
  onSearchInFiles?: () => void;
  onFocusTab?: () => void;
  direction?: "ltr" | "rtl";
}

/** A palette command, labelled and found by its `utils/intl.ts` key; one
 *  whose handler the shell didn't pass is left out. */
function command(
  t: TFunction,
  id: string,
  labelKey: string,
  icon: MenuAction["icon"],
  onSelect: MenuAction["onSelect"] | undefined,
  { hotkey, movesFocus }: { hotkey?: string; movesFocus?: boolean } = {},
): MenuAction {
  return {
    id,
    label: t(labelKey),
    icon,
    keywords: getLocalizedCommandKeywords(t, `commandKeywords.${labelKey}`),
    onSelect: onSelect ?? (() => {}),
    disabled: !onSelect,
    shortcut: hotkey && formatForDisplay(hotkey),
    movesFocus,
  };
}

/** Push, pull and the credential they use, for the workspace's remote. */
function gitCommands(
  core: Core,
  workspacePath: string,
  t: TFunction,
): MenuAction[] {
  const { credentials, gitHttp, ui } = core.platform;
  if (!gitHttp.supported) return [];
  const remote = () => core.workspace(workspacePath).gitRemote;
  const errorText = (error: unknown) =>
    error instanceof Error ? error.message : String(error);

  const showCredential = (status: CredentialStatus | null) => {
    if (!status) toast.error(t("gitCredentialNone"));
    else
      toast.success(
        t(`gitCredential_${status.source.replace("-", "_")}`, {
          username: status.username,
        }),
      );
  };
  /** Change the remote's credential, reporting what's in use after. */
  const onCredential =
    (change: (url: string) => Promise<CredentialStatus | null | undefined>) =>
    async () => {
      try {
        for (const url of await remote().urls()) {
          const status = await change(url);
          if (status !== undefined) showCredential(status);
        }
      } catch (error) {
        toast.error(errorText(error));
      }
    };

  return [
    command(t, "git-push", "gitPush", ArrowUpFromLine, () => {
      toast.promise(remote().push(), {
        loading: t("gitPushing"),
        success: ({ branch, pushed }) =>
          pushed ? t("gitPushed", { branch }) : t("gitUpToDate"),
        error: errorText,
      });
    }),
    command(t, "git-pull", "gitPull", ArrowDownToLine, () => {
      toast.promise(remote().pull(), {
        loading: t("gitPulling"),
        success: (count) =>
          count === 0 ? t("gitUpToDate") : t("gitPulled", { count }),
        error: errorText,
      });
    }),
    command(
      t,
      "git-use-token",
      "gitUseToken",
      KeyRound,
      onCredential(async (url) => {
        const token = await ui.promptText({
          title: t("gitTokenTitle", { where: remoteLabel(url) }),
          message: t("gitTokenMessage"),
          secret: true,
        });
        return token?.trim()
          ? credentials.set(url, workspacePath, token)
          : undefined;
      }),
    ),
    command(
      t,
      "git-use-credentials",
      "gitUseCredentials",
      KeyRound,
      onCredential((url) => credentials.delete(url, workspacePath)),
    ),
  ];
}

/** "Send Feedback", in builds that ship with a support URL. */
function helpCommands(feedback: FeedbackApi, t: TFunction): MenuAction[] {
  if (!feedback.available) return [];
  return [
    command(
      t,
      "send-feedback",
      "sendFeedback",
      MessageSquareText,
      feedback.open,
      {
        hotkey: FEEDBACK_HOTKEY,
      },
    ),
  ];
}

/** Marks a file row's cmdk value, so the palette filter can pass it. */
const FILE_RESULT_VALUE = "file-result:";

/**
 * cmdk's default scorer for commands. File rows are already ranked by
 * useFileSearch for this same query, so they all score alike and keep
 * that order rather than being re-scored by cmdk's different scorer.
 */
function paletteFilter(value: string, search: string, keywords?: string[]) {
  if (value.startsWith(FILE_RESULT_VALUE)) return 1;
  return defaultFilter(value, search, keywords);
}

/**
 * The palette's Linear-style "quick results" tail: fuzzy file matches from
 * every open workspace, the active one winning ties, rendered after every
 * command group. Hidden outside a workspace tab surface (the editor test
 * harness) — there is nowhere to open a file there.
 *
 * The rows are exactly useFileSearch's ranking (paletteFilter keeps cmdk
 * from re-filtering them), ranked on the same keystroke as the commands
 * are filtered — no debounce, so the list never shows one half updated.
 * cmdk's group re-sorting is a no-op here because every group lives in
 * its own wrapper div, so commands always stay above these results.
 */
function FileQuickResults({
  workspacePath,
  query,
  onClose,
}: {
  workspacePath: string;
  query: string;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const { tabs } = useCore();
  const fileResults = useFileSearch(query, {
    filter: canOpenFile,
    preferWorkspace: workspacePath,
  });

  if (fileResults.length === 0) return null;

  // Name the workspace on every row once any result comes from elsewhere;
  // with everything local it would only repeat itself.
  const showWorkspace = fileResults.some(
    (result) => result.workspacePath !== workspacePath,
  );

  const handleSelect = (result: WorkspaceFileSearchResult) => {
    tabs.open(result.path, { intent: "replace" });
    onClose();
  };

  return (
    <div>
      <CommandSeparator />
      <CommandGroup heading={t("quickResultsFor", { query })}>
        {fileResults.map((result) => {
          const workspaceName = pathutil.basename(result.workspacePath);
          // relativePath is a tree path: "/"-separated on every OS.
          const folder = result.relativePath.slice(
            0,
            Math.max(result.relativePath.lastIndexOf("/"), 0),
          );
          return (
            <CommandItem
              key={result.path}
              value={`${FILE_RESULT_VALUE}${result.path}`}
              onSelect={() => handleSelect(result)}
              className="flex items-center gap-2 cursor-pointer"
            >
              <FileTypeIcon
                path={result.path}
                className="w-4 h-4 text-muted-foreground shrink-0"
              />
              <span className="truncate">{result.title}</span>
              {folder && (
                // Truncated from the start (rtl), so the folders nearest
                // the file stay in view; bdi keeps the path reading ltr.
                <span
                  className="ms-auto min-w-0 truncate text-xs text-muted-foreground"
                  dir="rtl"
                >
                  <bdi>{folder}</bdi>
                </span>
              )}
              {showWorkspace && (
                <span
                  className={`${folder ? "" : "ms-auto "}max-w-[35%] shrink-0 truncate text-xs text-muted-foreground/70`}
                >
                  {workspaceName}
                </span>
              )}
            </CommandItem>
          );
        })}
      </CommandGroup>
    </div>
  );
}

type PaletteCommandProps = Omit<
  CommandPaletteProps,
  "open" | "onOpenChange" | "onFocusTab" | "direction" | "activeTabId"
>;

/** The app's own commands, by the group that names them as a context
 *  ("View › Toggle sidebar"). */
function usePaletteCommands({
  workspacePath,
  onNewScratchpad,
  onNewFile,
  onNewDirectory,
  onCloseFile,
  onUndo,
  onRedo,
  onOpenSettings,
  onOpenUsageSettings,
  onToggleSidebar,
  onToggleFullscreen,
  onSearchInFile,
  onSearchInFiles,
}: PaletteCommandProps): [string, MenuAction[]][] {
  const { t } = useTranslation();
  const core = useCore();
  const { setTheme, theme } = useTheme();
  const { setTheme: persistTheme } = useAppSettings();
  const handleOpenFolder = useOpenProjectFromPicker();

  const swapTheme = () => {
    const next = theme === "system" || theme === "dark" ? "light" : "dark";
    setTheme(next);
    persistTheme(next);
  };
  // Each of these hands the focus to what it opens: a new document, a name
  // field, a search box.
  const movesFocus = true;
  return [
    [
      "file",
      [
        command(
          t,
          "new-scratchpad",
          "newScratchpad",
          ScratchpadIcon,
          onNewScratchpad,
          { hotkey: "Mod+N", movesFocus },
        ),
        command(t, "new-file", "newFile", FilePlus, onNewFile, { movesFocus }),
        command(t, "close-file", "closeFile", FileX, onCloseFile, {
          hotkey: "Mod+W",
        }),
        command(t, "new-directory", "newFolder", FolderPlus, onNewDirectory, {
          movesFocus,
        }),
        command(t, "open-folder", "openFolder", FolderOpen, handleOpenFolder),
      ],
    ],
    [
      "edit",
      [
        command(t, "undo", "undo", Undo2, onUndo, { hotkey: "Mod+Z" }),
        command(t, "redo", "redo", Redo2, onRedo, { hotkey: "Mod+Shift+Z" }),
        command(
          t,
          "search-in-file",
          "searchInFile",
          TextSearch,
          onSearchInFile,
          { hotkey: "Mod+F", movesFocus },
        ),
        command(
          t,
          "search-in-files",
          "searchInAllFiles",
          Search,
          onSearchInFiles,
          { hotkey: "Mod+Shift+F", movesFocus },
        ),
      ],
    ],
    [
      "view",
      [
        command(
          t,
          "toggle-sidebar",
          "toggleSidebar",
          PanelLeft,
          onToggleSidebar,
          { hotkey: "Mod+\\" },
        ),
        command(
          t,
          "toggle-fullscreen",
          "toggleFullscreen",
          Maximize2,
          onToggleFullscreen,
          { hotkey: "F11" },
        ),
      ],
    ],
    ["git", gitCommands(core, workspacePath, t)],
    [
      "settings",
      [
        command(t, "open-settings", "openSettings", Settings, onOpenSettings, {
          hotkey: "Mod+Shift+,",
        }),
        command(
          t,
          "open-usage",
          "openUsage",
          ChartColumn,
          onOpenUsageSettings,
          { hotkey: "Mod+Shift+U" },
        ),
        command(t, "toggle-theme", "toggleTheme", SunMoon, swapTheme),
      ],
    ],
    ["help", helpCommands(core.feedback, t)],
  ];
}

/**
 * The palette's list, mounted only while it is open. What the tab in front
 * and the workspace registered (`core.actionContexts`) is read once, as it
 * opens, and leads; then the app's commands by group; then files.
 */
function CommandPaletteGroups({
  contextIds,
  query,
  onRun,
  onClose,
  ...props
}: PaletteCommandProps & {
  contextIds: (string | null)[];
  query: string;
  onRun: (action: MenuAction) => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const { actionContexts } = useCore();
  const commands = usePaletteCommands(props);
  const [contexts] = useState(() =>
    contextIds.flatMap((id) => {
      const context = id === null ? undefined : actionContexts.get(id);
      return context
        ? [{ id, name: context.name, actions: context.actions() }]
        : [];
    }),
  );

  return (
    <CommandList>
      <CommandEmpty>{t("noResults")}</CommandEmpty>
      <CommandGroup>
        {contexts.map((context) => (
          <CommandActionItems
            key={context.id}
            context={context.name}
            actions={context.actions}
            onRun={onRun}
          />
        ))}
      </CommandGroup>
      {commands.map(
        ([group, actions]) =>
          actions.length > 0 && (
            // Its own wrapper, so cmdk never re-sorts the groups.
            <div key={group}>
              <CommandSeparator />
              <CommandGroup heading={t(group)}>
                <CommandActionItems actions={[actions]} onRun={onRun} />
              </CommandGroup>
            </div>
          ),
      )}
      <FileQuickResults
        workspacePath={props.workspacePath}
        query={query.trim()}
        onClose={onClose}
      />
    </CommandList>
  );
}

/** A key and what it does, in the palette's footer. */
function KeyHint({ keys, label }: { keys: string; label: string }) {
  return (
    <span className="flex items-center gap-1.5">
      <kbd className="font-sans text-muted-foreground/70">{keys}</kbd>
      {label}
    </span>
  );
}

export function CommandPalette(props: CommandPaletteProps) {
  const {
    open,
    workspacePath,
    activeTabId = null,
    onOpenChange,
    onFocusTab,
    direction = "ltr",
  } = props;
  const { t } = useTranslation();
  // cmdk's Command value/onValueChange track the *highlighted item*, not the
  // input — the query needs its own controlled state (it drives file search).
  const [query, setQuery] = useState("");
  const [highlighted, setHighlighted] = useState("");
  const skipFocusRestoreRef = useRef(false);

  useHotkey("Mod+K", () => {
    onOpenChange(!open);
  });

  useHotkey("Mod+P", () => {
    onOpenChange(true);
  });

  useEffect(() => {
    if (!open) {
      setQuery("");
      setHighlighted("");
    }
  }, [open]);

  const handleCloseAutoFocus = useCallback(
    (event: Event) => {
      event.preventDefault();
      const shouldRestore = !skipFocusRestoreRef.current;
      skipFocusRestoreRef.current = false;
      if (!shouldRestore) return;
      onFocusTab?.();
    },
    [onFocusTab],
  );

  const run = useCallback(
    (action: MenuAction) => {
      if (action.movesFocus) skipFocusRestoreRef.current = true;
      runAction(action);
      onOpenChange(false);
    },
    [onOpenChange],
  );

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogHeader className="sr-only">
        <DialogTitle>{t("commandPaletteTitle")}</DialogTitle>
        <DialogDescription>{t("commandPaletteDesc")}</DialogDescription>
      </DialogHeader>
      <DialogContent
        className="overflow-hidden p-0 max-w-lg gap-0 texture-surface"
        dir={direction}
        onCloseAutoFocus={handleCloseAutoFocus}
        showCloseButton={false}
      >
        <Command
          filter={paletteFilter}
          value={highlighted}
          onValueChange={setHighlighted}
          className={`bg-transparent [&_[cmdk-group-heading]]:text-muted-foreground **:data-[slot=command-input-wrapper]:h-12 [&_[cmdk-group-heading]]:px-2 [&_[cmdk-group-heading]]:font-medium [&_[cmdk-group]]:px-2 [&_[cmdk-group]:not([hidden])_~[cmdk-group]]:pt-0 [&_[cmdk-input-wrapper]_svg]:h-5 [&_[cmdk-input-wrapper]_svg]:w-5 [&_[cmdk-input]]:h-12 [&_[cmdk-item]]:px-2 [&_[cmdk-item]]:py-1.5 ${
            highlighted.trim().length > 0
              ? "[&_[cmdk-item]]:opacity-60 [&_[cmdk-item][data-selected=true]]:opacity-100"
              : ""
          }`}
        >
          <CommandInput
            placeholder={t("typeCommand")}
            autoComplete="off"
            autoCorrect="off"
            autoCapitalize="off"
            spellCheck={false}
            value={query}
            onValueChange={setQuery}
          />
          <CommandPaletteGroups
            // Read afresh for another tab: a reopen during the close
            // animation keeps the list mounted.
            key={`${activeTabId}|${workspacePath}`}
            {...props}
            contextIds={[activeTabId, workspacePath]}
            query={query}
            onRun={run}
            onClose={() => onOpenChange(false)}
          />
          <div className="flex items-center gap-4 border-t px-4 py-2 text-xs text-muted-foreground">
            <KeyHint keys="↑↓" label={t("paletteNavigate")} />
            <KeyHint keys="↵" label={t("paletteSelect")} />
            <KeyHint keys="esc" label={t("paletteClose")} />
          </div>
        </Command>
      </DialogContent>
    </Dialog>
  );
}
