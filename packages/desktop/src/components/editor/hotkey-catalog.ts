/**
 * The shortcuts the app ships, as a list the settings UI can render.
 *
 * This is documentation, not the source of truth: each `useHotkey()` call site
 * still owns its own binding literal. The shape is chosen so that making this
 * the registry those call sites read from — the next step, when shortcuts
 * become user-editable — is a rewire of the call sites rather than a rewrite of
 * this file.
 */
import { dictationHoldKey, holdKeyLabel } from "@notefig/dictation";
import { CONTROL_CHORDS } from "@notefig/widgets/block-controls/controls";

export type HotkeyGroup = "general" | "tabs" | "editing";

export interface HotkeyEntry {
  id: string;
  /** Chord in `@tanstack/react-hotkeys` notation, for `formatForDisplay`. */
  binding: string;
  /**
   * Last chord of a contiguous range, when one row stands for several
   * bindings (⌘1 through ⌘9). Rendered as `<binding> – <bindingEnd>`.
   */
  bindingEnd?: string;
  /** Shown as is instead of the formatted binding: a key held on its own
   *  (one side's modifier) has no chord notation. */
  display?: string;
  /** i18n key under `hotkeyLabels`. */
  labelKey: string;
  group: HotkeyGroup;
}

export const HOTKEY_GROUPS: { id: HotkeyGroup; labelKey: string }[] = [
  { id: "general", labelKey: "hotkeyGroups.general" },
  { id: "tabs", labelKey: "hotkeyGroups.tabs" },
  { id: "editing", labelKey: "hotkeyGroups.editing" },
];

export const HOTKEY_CATALOG: HotkeyEntry[] = [
  // src/components/editor/command-palette.tsx
  {
    id: "commandPalette",
    binding: "Mod+K",
    labelKey: "commandPalette",
    group: "general",
  },
  {
    id: "quickSwitcher",
    binding: "Mod+P",
    labelKey: "quickSwitcher",
    group: "general",
  },
  // src/components/editor/settings-modal.tsx
  {
    id: "openSettings",
    binding: "Mod+Shift+,",
    labelKey: "openSettings",
    group: "general",
  },
  // src/components/editor/sidebar.tsx
  {
    id: "toggleSidebar",
    binding: "Mod+\\",
    labelKey: "toggleSidebar",
    group: "general",
  },
  // src/hooks/use-workspace-commands.ts
  {
    id: "sessionsSidebar",
    binding: "Mod+Shift+A",
    labelKey: "sessionsSidebar",
    group: "general",
  },
  // src/components/editor/settings-modal.tsx
  {
    id: "openUsage",
    binding: "Mod+Shift+U",
    labelKey: "openUsage",
    group: "general",
  },
  // src/modules/feedback/react.tsx
  {
    id: "sendFeedback",
    binding: "Mod+Shift+M",
    labelKey: "sendFeedback",
    group: "general",
  },

  // src/hooks/use-dockable-tabs.ts
  { id: "closeTab", binding: "Mod+W", labelKey: "closeTab", group: "tabs" },
  { id: "nextTab", binding: "Control+Tab", labelKey: "nextTab", group: "tabs" },
  {
    id: "prevTab",
    binding: "Control+Shift+Tab",
    labelKey: "prevTab",
    group: "tabs",
  },
  {
    id: "selectTabByNumber",
    binding: "Mod+1",
    bindingEnd: "Mod+9",
    labelKey: "selectTabByNumber",
    group: "tabs",
  },
  {
    id: "previousPane",
    binding: "Mod+[",
    labelKey: "previousPane",
    group: "tabs",
  },
  {
    id: "nextPane",
    binding: "Mod+]",
    labelKey: "nextPane",
    group: "tabs",
  },
  {
    id: "focusPaneUp",
    binding: "Mod+Alt+ArrowUp",
    labelKey: "focusPaneUp",
    group: "tabs",
  },
  {
    id: "focusPaneDown",
    binding: "Mod+Alt+ArrowDown",
    labelKey: "focusPaneDown",
    group: "tabs",
  },
  {
    id: "focusPaneLeft",
    binding: "Mod+Alt+ArrowLeft",
    labelKey: "focusPaneLeft",
    group: "tabs",
  },
  {
    id: "focusPaneRight",
    binding: "Mod+Alt+ArrowRight",
    labelKey: "focusPaneRight",
    group: "tabs",
  },

  // src/hooks/use-workspace-commands.ts
  {
    id: "newScratchpad",
    binding: "Mod+N",
    labelKey: "newScratchpad",
    group: "editing",
  },
  {
    id: "searchInFile",
    binding: "Mod+F",
    labelKey: "searchInFile",
    group: "editing",
  },
  // src/components/editor/use-prompt-widget-navigation.ts
  {
    id: "nextPromptWidget",
    binding: "Alt+ArrowDown",
    labelKey: "nextPromptWidget",
    group: "editing",
  },
  {
    id: "previousPromptWidget",
    binding: "Alt+ArrowUp",
    labelKey: "previousPromptWidget",
    group: "editing",
  },
  // src/components/editor/use-pin-session-hotkey.ts
  {
    id: "pinSession",
    binding: "Alt+P",
    labelKey: "pinSession",
    group: "editing",
  },
  // packages/widgets/src/prompt/seat.ts: the pinned session's changes
  {
    id: "nextPromptChange",
    binding: "Alt+Shift+ArrowDown",
    labelKey: "nextPromptChange",
    group: "editing",
  },
  {
    id: "previousPromptChange",
    binding: "Alt+Shift+ArrowUp",
    labelKey: "previousPromptChange",
    group: "editing",
  },
  {
    id: "lastPromptWidget",
    binding: "Mod+Shift+ArrowDown",
    labelKey: "lastPromptWidget",
    group: "editing",
  },
  {
    id: "firstPromptWidget",
    binding: "Mod+Shift+ArrowUp",
    labelKey: "firstPromptWidget",
    group: "editing",
  },
  // @notefig/widgets block-controls: a selected widget's or block's buttons
  {
    id: "runBlockControl",
    binding: CONTROL_CHORDS.controls.first,
    bindingEnd: CONTROL_CHORDS.controls.last,
    labelKey: "runBlockControl",
    group: "editing",
  },
  {
    id: "pickWidgetChoice",
    binding: CONTROL_CHORDS.choices.first,
    bindingEnd: CONTROL_CHORDS.choices.last,
    labelKey: "pickWidgetChoice",
    group: "editing",
  },
  {
    id: "searchInAllFiles",
    binding: "Mod+Shift+F",
    labelKey: "searchInAllFiles",
    group: "editing",
  },
  { id: "undo", binding: "Mod+Z", labelKey: "undo", group: "editing" },
  { id: "redo", binding: "Mod+Shift+Z", labelKey: "redo", group: "editing" },
  // @notefig/dictation (hold to talk, release to insert)
  {
    id: "dictate",
    binding: dictationHoldKey() === "AltRight" ? "Alt" : "Control",
    display: `Hold ${holdKeyLabel(dictationHoldKey())}`,
    labelKey: "dictate",
    group: "editing",
  },
];
