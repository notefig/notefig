import i18n from "i18next";
import { initReactI18next } from "react-i18next";
import LanguageDetector from "i18next-browser-languagedetector";

i18n
  .use(LanguageDetector)
  .use(initReactI18next)
  .init({
    debug: true,
    fallbackLng: "en",
    interpolation: {
      escapeValue: false, // not needed for react as it escapes by default
    },
    resources: {
      en: {
        translation: {
          // Welcome
          welcomeDescription:
            "A better place to write notes, plans and workflows with AI.",
          welcomeTitle: "Welcome to",
          welcomeTitleHighlight: "Notefig.",
          newDocument: "Open Workspace",
          createBlankDocument: "Open a blank workspace",
          modified: "Modified",
          noRecentProjects: "No recent projects",
          startByCreatingNew: "Start by creating a new document",
          recentWorkspaces: "Recent",
          openWorkspaceHint: "Choose a folder to work in",
          harnessNoneConfigured: "No harnesses configured",
          releaseNotesLink: "Release notes",
          openFolder: "Open Folder",
          opening: "Opening...",
          loading: "Loading...",
          loadingWorkspace: "Loading workspace files...",
          chooseFolderHint: "Choose a folder to browse your files",
          clickFileHint: "Click any file to start editing",
          pickDirectory: "Select Directory",

          // Workspace Access Recovery
          fsAccessLostTitle: "Folder access lost",
          fsAccessLostBodyWeb:
            "Your browser paused access to this folder. Grant access again to keep editing — if that fails, reset the site's file permissions (lock icon in the address bar).",
          fsAccessLostBodyDesktop:
            "The operating system denied access to this folder. On macOS, enable this app under Privacy & Security → Files and Folders, then retry.",
          fsRestoreAccess: "Restore access",
          fsReconnectTitle: "Folder no longer connected",
          fsReconnectBody:
            "The connection to this folder was lost. Choose the folder again to reconnect.",
          fsChooseFolderAgain: "Choose folder again",
          fsOpenSystemSettings: "Open System Settings",
          fsSitePermissionsHelp: "How to change site permissions",
          backToHome: "Back to home",
          pickerPermissionDenied:
            "Browser denied folder access — check the site's file permissions.",
          openProjectFailed: "Couldn't open {{name}}.",

          // Theme
          light: "Light",
          dark: "Dark",
          system: "System",

          // File Actions
          rename: "Rename",
          delete: "Delete",
          cancel: "Cancel",
          deleteConfirmTitle: 'Delete "{{name}}"?',
          deleteDirectoryConfirm:
            "This will permanently delete the folder and all its contents. This action cannot be undone.",
          deleteFileConfirm:
            "This will permanently delete the file. This action cannot be undone.",
          // Each system's own name for showing a file in its file manager.
          revealInFinder: "Reveal in Finder",
          showInExplorer: "Show in File Explorer",
          showInFolder: "Show in folder",

          // File Controls
          newScratchpad: "New scratchpad",
          newFile: "New file",
          newFolder: "New folder",
          sort: "Sort",
          sortFiles: "Sort files",
          closeWorkspaceAction: "Close workspace",
          closeWorkspaceTitle: "Close workspace?",
          closeWorkspaceBody_one:
            "\u201C{{name}}\u201D has {{count}} running agent task. Closing interrupts it \u2014 the session becomes restorable and can be revived when you reopen the workspace.",
          closeWorkspaceBody_other:
            "\u201C{{name}}\u201D has {{count}} running agent tasks. Closing interrupts them \u2014 the sessions become restorable and can be revived when you reopen the workspace.",
          closeWorkspaceConfirm: "Close workspace",
          sortNameAsc: "Name (A \u2192 Z)",
          sortNameDesc: "Name (Z \u2192 A)",
          sortDateModified: "Date modified",
          expandSidebar: "Expand sidebar",
          collapseSidebar: "Collapse sidebar",

          // Tab Bar
          closeTab: "Close tab",
          newTab: "New tab",
          openInNewTab: "Open in new tab",

          // Status Bar
          saved: "Saved",
          saving: "Saving",
          checked: "Checked",
          unchecked: "Unchecked",
          word: "word",
          words: "words",
          characters: "characters",

          // Workspace
          noFileSelected:
            "No file selected. Open a file from the sidebar or create a new one.",
          untitled: "Untitled",

          // Debug Panel
          debugRouteInfo: "🐛 DEBUG ROUTE INFO:",
          currentUrl: "Current URL:",
          basePathParam: "basePath param:",
          filePathParam: "filePath param (*):",
          currentDirectory: "currentDirectory:",
          selectedFilePath: "selectedFilePath:",
          isEditRoute: "isEditRoute:",
          searchParams: "searchParams:",

          // Settings Modal
          settings: "Settings",
          close: "Close",
          options: "Options",
          generalSettings: "General Settings",
          general: "General",
          editor: "Editor",
          filesAndLinks: "Files and links",
          appearance: "Appearance",
          hotkeys: "Hotkeys",
          keychain: "Keychain",
          corePlugins: "Core plugins",
          communityPlugins: "Community plugins",
          backlinks: "Backlinks",
          canvas: "Canvas",
          commandPalette: "Command palette",
          dailyNotes: "Daily notes",
          fileRecovery: "File recovery",
          noteComposer: "Note composer",
          pagePreview: "Page preview",
          quickSwitcher: "Quick switcher",
          sync: "Sync",
          templates: "Templates",

          // General Settings
          version: "Version",
          updaterIdle: "Click to check for updates.",
          updaterChecking: "Checking for updates...",
          updaterUpToDate: "You're on the latest version.",
          updaterUpToDateShort: "Up to date",
          updaterAvailable: "Version {{version}} is available.",
          updaterDownloading: "Downloading update...",
          updaterReady: "Update downloaded. Restart to apply.",
          updaterCheckForUpdates: "Check for updates",
          updaterDownload: "Download",
          updaterRefresh: "Refresh",
          updaterRestart: "Restart",
          updaterGenericError: "Something went wrong. Please try again.",
          updaterToastAvailableTitle: "Update {{version}} is available",
          updaterToastAvailableDescription:
            "Download now and restart when it's ready.",
          updaterToastAvailableDescriptionRefresh:
            "Refresh now to load the latest version.",
          updaterToastDownloading: "Downloading update...",
          updaterToastDownloaded: "Update downloaded.",
          updaterToastReadyToRestart:
            "Update is ready. Restart to apply changes.",
          installerVersion: "Installer version:",
          newVersionReady: "A new version is ready to be installed.",
          readChangelog: "Read the changelog.",
          releaseNotesTitle: "Release Notes",
          releaseNotesEmpty: "No release notes yet.",
          relaunch: "Relaunch",
          scratchpadOnStartup: "Scratchpad on startup",
          scratchpadOnStartupDesc:
            "Open a scratchpad when you enter a project with nothing open.",
          dictation: "Dictation",
          dictationDesc:
            "Hold {{key}} while you talk to type into a document or a prompt. Audio never leaves your device.",
          dictationFailed: "Dictation didn't work: {{reason}}",
          automaticUpdates: "Automatic updates",
          automaticUpdatesDesc:
            "Download updates in the background and notify you when they're ready to install.",
          language: "Language",
          languageDesc: "Change the display language.",
          learnAddLanguage: "Learn how to add a new language.",
          textDirection: "Text direction",
          textDirectionDesc:
            "Control the layout direction of the entire application.",
          leftToRight: "Left to Right",
          rightToLeft: "Right to Left",
          help: "Help",
          helpDesc:
            "Learn how to use the editor and get help from the community.",
          open: "Open",
          account: "Account",
          yourAccount: "Your account",
          notLoggedIn:
            "You're not logged in right now. An account is only needed for Sync, Publish, and early access versions.",
          logIn: "Log in",
          signUp: "Sign up",
          commercialLicense: "Commercial license",
          commercialLicenseDesc: "Help keep the editor 100% user-supported.",
          learnMore: "Learn more",
          activate: "Activate",
          purchase: "Purchase",
          advanced: "Advanced",
          notifySlowStartup: "Notify if startup takes longer than expected",
          notifySlowStartupDesc:
            "Diagnose issues with your app by seeing what is causing the app to load slowly.",

          // Editor Settings
          spellcheck: "Spellcheck",
          spellcheckDesc: "Enable spellcheck in the editor.",
          showLineNumbers: "Show line numbers",
          showLineNumbersDesc: "Display line numbers in the editor gutter.",
          fontSize: "Font size",
          fontSizeDesc: "Set the editor font size.",

          // Appearance Settings
          theme: "Theme",
          themeDesc: "Choose a color theme for the interface.",
          accentColor: "Accent color",
          accentColorDesc:
            "Choose an accent color for highlights and interactive elements.",

          // Languages
          english: "English",
          spanish: "Spanish",
          french: "French",
          german: "German",
          japanese: "Japanese",
          arabic: "Arabic",
          hebrew: "Hebrew",

          // Colors
          purple: "Purple",
          blue: "Blue",
          green: "Green",
          orange: "Orange",
          pink: "Pink",

          // Placeholder
          settingsWillAppear: "Settings for {{section}} will appear here.",

          // Command Palette
          commandPaletteTitle: "Command Palette",
          commandPaletteDesc: "Search for a command to run...",
          typeCommand: "Type a command or search...",
          noResults: "No results found.",
          quickResultsFor: 'Quick results for "{{query}}"',
          mentionFilesLabel: "Reference a file",
          codeLanguageLabel: "Code block language",
          codeLanguagePlain: "plain text",
          codeLanguageFilter: "Filter languages…",
          codeLanguageNoMatches: "No matches",

          // Command Groups
          file: "File",
          edit: "Edit",
          view: "View",
          navigation: "Navigation",
          tools: "Tools",

          // File Commands
          openFile: "Open File",
          saveFile: "Save File",
          closeFile: "Close File",
          closeWorkspace: "Close Workspace",

          // Edit Commands
          undo: "Undo",
          redo: "Redo",
          cut: "Cut",
          copy: "Copy",
          paste: "Paste",
          searchInFile: "Search in File",
          searchInAllFiles: "Search in All Files",
          findAndReplace: "Find and Replace",

          // View Commands
          toggleSidebar: "Toggle Sidebar",
          toggleFullscreen: "Toggle Fullscreen",
          zoomIn: "Zoom In",
          zoomOut: "Zoom Out",

          // Navigation Commands
          goToFile: "Go to File",
          goToLine: "Go to Line",
          showBookmarks: "Show Bookmarks",
          recentFiles: "Recent Files",

          // Error recovery
          retry: "Retry",

          // Settings Commands
          openSettings: "Open Settings",
          openUsage: "Open Usage",
          keyboardShortcuts: "Keyboard Shortcuts",
          toggleTheme: "Toggle Theme",

          // Hotkeys Settings
          hotkeysDescription:
            "The keyboard shortcuts this version ships with. Customizing them is coming in a future release.",
          hotkeyGroups: {
            general: "General",
            tabs: "Tabs",
            editing: "Editing",
          },
          hotkeyLabels: {
            commandPalette: "Open command palette",
            quickSwitcher: "Quick switcher",
            openSettings: "Open settings",
            openUsage: "Open usage",
            toggleSidebar: "Toggle sidebar",
            sessionsSidebar: "Open agent sessions",
            sendFeedback: "Send feedback",
            closeTab: "Close tab",
            nextTab: "Next tab",
            prevTab: "Previous tab",
            selectTabByNumber: "Select tab by number",
            previousPane: "Previous pane",
            nextPane: "Next pane",
            focusPaneUp: "Focus pane above",
            focusPaneDown: "Focus pane below",
            focusPaneLeft: "Focus pane left",
            focusPaneRight: "Focus pane right",
            newScratchpad: "New scratchpad",
            searchInFile: "Find in file",
            searchInAllFiles: "Find in all files",
            nextPromptWidget: "Next prompt widget",
            previousPromptWidget: "Previous prompt widget",
            firstPromptWidget: "First prompt widget",
            lastPromptWidget: "Last prompt widget",
            undo: "Undo",
            redo: "Redo",
            dictate: "Dictate",
          },

          // Command Keywords
          commandKeywords: {
            gitPush: ["git", "push", "upload", "remote"],
            gitPull: ["git", "pull", "download", "fetch", "remote"],
            gitUseToken: ["git", "token", "credentials", "access", "login"],
            gitUseCredentials: ["git", "credentials", "keychain", "login"],
            newScratchpad: [
              "new",
              "scratchpad",
              "note",
              "create",
              "quick",
              "untitled",
            ],
            newFile: [
              "new",
              "file",
              "create",
              "add",
              "in",
              "folder",
              "location",
            ],
            closeFile: ["close", "file", "tab"],
            newFolder: ["new", "folder", "directory", "create"],
            openFolder: ["open", "folder", "workspace", "directory"],
            openFromRemote: ["open", "clone", "remote", "git", "github", "gitlab", "repository", "sync"],
            closeWorkspace: ["close", "workspace", "home"],
            undo: ["undo", "revert", "back"],
            redo: ["redo", "forward", "again"],
            searchInFile: ["search", "find", "current", "file"],
            searchInAllFiles: ["search", "find", "global", "workspace"],
            toggleSidebar: ["sidebar", "panel", "toggle", "files"],
            toggleFullscreen: ["fullscreen", "maximize", "window"],
            openSettings: ["settings", "preferences", "options"],
            openUsage: [
              "usage",
              "tokens",
              "cost",
              "statistics",
              "settings",
              "billing",
            ],
            sendFeedback: [
              "feedback",
              "bug",
              "report",
              "idea",
              "help",
              "support",
            ],
            toggleTheme: [
              "theme",
              "appearance",
              "light",
              "dark",
              "system",
              "mode",
            ],
          },

          // Help Commands
          documentation: "Documentation",
          sendFeedback: "Send Feedback",

          // Feedback dialog
          feedbackMessage: "Message",
          feedbackIncludeDebug: "Include debug info",
          feedbackIncludeDebugDesc:
            "Attaches your workspace path, open file names and git status, kept private to the Notefig team",
          feedbackSettingTitle: "Feedback",
          feedbackSettingDesc: "Report a bug or suggest an idea.",
          feedbackPlaceholder:
            "What broke, or what would help? Markdown and pasted screenshots work. Your text may be shared publicly; screenshots stay private.",
          feedbackSending: "Sending feedback…",
          feedbackSent: "Feedback sent. Thank you!",
          feedbackFailed: "Couldn't send. Try again.",
          feedbackRateLimited: "One message a minute. Try again shortly.",
          feedbackTooLong: "Keep it under 5,000 characters.",
          feedbackTooManyImages: "Up to {{count}} images per message.",

          // Window controls (Windows titlebar)
          minimize: "Minimize",
          maximize: "Maximize",

          // Workspace rail + sidebar panels
          goToWelcomePage: "Go to Welcome Page",
          files: "Files",
          agentSessionsFull: "Agent Sessions",
          everything: "Everything",
          everythingHint: "Everything \u2014 all workspaces",
          addWorkspace: "Add workspace",
          openProject: "Open project",
          projects: "Projects",
          needsAttention: "Needs attention",
          showMore_one: "Show {{count}} more",
          showMore_other: "Show {{count}} more",
          showLess: "Show less",
          attentionPermission: "{{title}} is waiting for approval",
          attentionAuth: "{{title}} needs sign-in",
          promptRounds: "Prompts",
          everythingFiles: "Files",
          everythingScratchpads: "Scratchpads",
          recentDocuments: "Recent files",
          everythingEmpty:
            "Files, prompts and sessions you work with show up here.",
          roundQueued: "queued",
          roundCancelled: "stopped",
          scratchTag: "scratch",

          // Advanced settings
          debugMode: "Debug mode",
          debugModeDesc:
            "Show the debug panel with route state, URL editor, and console capture.",

          // Editor link bubble menu
          openInBrowser: "Open in browser \u2014 {{href}}",
          editLink: "Edit link",
          removeLink: "Remove link",
          linkFileNotFound: "File not found: {{href}}",
          linkCannotOpenInEditor: '"{{href}}" can\'t be opened in the editor',
          linkHeadingNotFound: "Heading not found: {{href}}",
          goToHeading: "Go to heading",

          // Editor table bubble menu
          insertRowAfter: "Insert row after",
          insertColumnAfter: "Insert column after",
          deleteRow: "Delete row",
          deleteColumn: "Delete column",
          deleteTable: "Delete table",

          // Frontmatter properties popover
          properties: "Properties",
          propertiesStoredInFile: "Stored as frontmatter in this file",
          noPropertiesYet: "No properties yet \u2014 name one to get started.",
          newPropertyName: "New property name",
          newPropertyValue: "New property value",
          propertyNamePlaceholder: "name",
          propertyValuePlaceholder: "value",

          // Command palette chrome
          closeCommandPalette: "Close command palette",

          // Search panel
          search: "Search",
          searchIn: "Search {{workspace}}",
          matchCase: "Match case",
          clearSearch: "Clear search",
          toggleFilters: "Toggle filters",
          fileFilterPlaceholder: "File filter (e.g. *.md)",
          searching: "searching",
          searchResultCount_one: "{{count}} result",
          searchResultCount_other: "{{count}} results",
          searchFileCount_one: "in {{count}} file",
          searchFileCount_other: "in {{count}} files",
          noResultsFound: "No results found",

          // Interactive blobs (approval)
          send: "Send",
          approve: "Approve",
          reject: "Reject",
          details: "Details",
          approvalChangedReload:
            "This approval was changed or removed \u2014 reload the document.",
          blobAnsweredConflict:
            "Someone else answered this \u2014 refresh to see the current state.",

          // Agent UI — sessions sidebar panel
          agentSessions: "Sessions",
          agentNewSession: "New session",
          agentNewSessionWith: "New session with {{harness}}",
          agentChooseHarness: "Choose harness",
          agentNoSessions:
            "No agent sessions yet. Start one with the + button above, or prompt from any document.",
          agentStopSession: "Stop session",
          agentTrustTitle: "Run an agent in this workspace?",
          agentTrustDescription:
            "This spawns {{harness}} as a local process with access to the files in this folder. Only continue for workspaces you trust.",
          agentTrustConfirm: "Trust & start",

          // Remote agent tunnel (pairing with `notefig agent`)
          tunnelPairTitle: "Connect to a machine",
          tunnelPairDescription:
            "Run `npx notefig agent` on your computer, then scan the QR code or paste the pairing code below.",
          tunnelPairCodePlaceholder: "Paste pairing code",
          tunnelPairConnect: "Connect",
          tunnelPairConnecting: "Connecting…",
          tunnelPairHint:
            "The code never reaches any server — it stays in the link fragment.",
          tunnelPairedTitle: "Connected machine",
          tunnelPairedWith: "Paired with {{host}}",
          tunnelPairDisconnect: "Disconnect",
          tunnelPairDone: "Done",
          tunnelConnectMachine: "Connect a machine",
          tunnelNoConnection: "Connect a machine to run agents on the web.",
          tunnelStatusConnected: "Paired with {{host}}",
          tunnelStatusConnecting: "Connecting…",
          tunnelStatusReconnect: "Disconnected — re-pair",

          // Agent UI — session meta labels (describeTaskMeta)
          agentNeedsSignIn: "needs sign-in",
          agentRunning: "running",
          agentRunningQueued: "running · {{count}} queued",
          agentQueuedCount: "{{count}} queued",
          agentFailed: "failed",
          agentSessionUnavailable: "unavailable",

          // Agent UI — restored sessions (MET-54)
          agentSessionUnavailableNotice:
            "This session is no longer available — the harness has no record of it.",
          agentDeleteSession: "Delete session",
          agentBlobAnswerOrphaned:
            "Answer saved to the document, but the session that asked is no longer available.",

          // Agent UI — chat tab
          agentSessionEnded: "Session ended.",
          agentSignInRequired: "Sign-in required",
          agentSignedInRetry: "I've signed in — retry",
          agentWorking: "Working…",
          agentCompacting: "Compacting…",
          agentCompacted: "Conversation compacted",
          agentCompactFailed: "Couldn't compact the conversation",
          agentCompactFailedWith: "Couldn't compact the conversation: {{error}}",
          agentCompact: "Compact",
          agentCompactDirective: "Free up context",
          agentCompactHint: "The context is {{percent}}% full. Compacting summarizes the conversation so far to free it.",
          agentTurnFailed: "Turn failed:",
          agentThinking: "Thinking…",
          agentQueuedBadge: "queued",
          agentRemoveFromQueue: "Remove from queue",
          agentScrollToEnd: "Scroll to end",
          agentPromptPlaceholder: "Ask anything, @models, /prompts …",
          agentPromptPlaceholderDictation:
            "Ask anything, @models, /prompts — or hold {{key}} to talk",
          agentLoadingSession: "Loading session…",
          agentChangeSetting: "Change {{name}}",
          agentSettingSwitchFailed: "Couldn't switch {{name}}: {{error}}",
          agentFilterSetting: "Filter {{name}}…",
          agentNoSettingMatches: "No matches",
          agentRefreshSession: "Refresh session",
          agentCopySessionId: "Copy session ID",
          agentCopyResumeCommand: "Copy resume command",
          agentSend: "Send (⏎)",
          agentQueue: "Queue (⏎)",
          agentStop: "Stop",
          copyMessage: "Copy message",
          copied: "Copied",
          agentTerminal: "Terminal {{id}}",
          agentContentOfType: "{{type}} content",

          // Agent UI — inline prompt blob (in the markdown editor)
          promptBlobPlaceholder: "Prompt to edit this doc, or any other…",
          promptBlobPlaceholderDictation:
            "Prompt to edit this doc, or hold {{key}} to talk",
          promptBlobQueued: "Queued",
          promptBlobCompacting: "Compacting…",
          promptBlobQueuedAhead: "Queued · {{count}} ahead",
          promptBlobReferenceRemove: "Remove reference",
          promptBlobEdit: "Edit prompt",
          diffBlockEdit: "Edit diff",
          diffBlockShow: "Show changes",
          diffBlockHide: "Hide changes",
          mermaidBlockEdit: "Edit diagram",
          mermaidBlockDiagram: "Diagram",
          promptBlobDone: "Done",
          promptBlobStopped: "Stopped",
          promptBlobFailed: "Failed.",
          promptBlobRetry: "Retry",
          promptChangesHighlight: "Highlight changes",
          promptBlobDismiss: "Dismiss",
          promptBlobStopToRemove: "Stop the agent to remove this prompt",
          promptBlobOpenChat: "Open chat",
          promptBlobReply: "Reply…",
          promptBlobReplyDictation: "Reply, or hold {{key}} to talk…",
          promptBlobAnswer: "↑ to pick, or type an answer…",
          promptBlobAnswerDictation:
            "↑ to pick, type, or hold {{key}} to answer…",
          promptBlobShowMore: "Show more",
          promptBlobShowLess: "Show less",
          promptBlobIssue: "Issue",
          promptBlobSessionGone:
            "That session is no longer available — your reply was kept. Sending again starts a new session.",
          promptBlobNewSessionWith: "New {{harness}} conversation",
          // The widget's footer about its session (MET-284): lowercase, a
          // quiet aside, joined with " · ".
          promptBlobSessionWorkingIn: "working in {{file}}",
          promptBlobSessionWorkingInChat: "working in chat",
          promptBlobSessionNeedsYouIn: "needs you in {{file}}",
          promptBlobSessionNeedsYouInChat: "needs you in chat",
          promptBlobSessionQueued: "{{count}} queued",
          promptBlobSessionNewer: "{{count}} newer",
          promptBlobTrustWarning:
            "Spawns {{name}} with access to this folder. Press Enter again to continue.",

          // Agent UI — harness settings (SettingsModal "Harnesses" section)
          agentSettings: "Agent",
          harnessSettingsTitle: "Harnesses",
          harnessSettingsDescription:
            "Agents Notefig can launch. Discovery checks which are installed on this machine; entries you customize stay available either way.",
          harnessRescan: "Rescan",
          harnessRescanFailed: "Couldn't scan this machine for harnesses.",
          harnessAdd: "Add harness",
          harnessEditTitle: "Edit harness",
          harnessOriginOverridden: "customized",
          harnessOriginCustom: "custom",
          harnessRowActions: "Harness actions",
          harnessMakeDefault: "Set as default",
          harnessEnable: "Enable",
          harnessDisable: "Disable",
          harnessEdit: "Edit",
          harnessCollapse: "Collapse",
          harnessDelete: "Delete",
          harnessDeleteConfirmTitle: "Delete {{label}}?",
          harnessDeleteConfirmDescription:
            "Removes this harness and its configuration. Existing sessions are unaffected.",
          harnessResetDefaults: "Reset to defaults",
          harnessResetConfirmTitle: "Reset {{label}} to defaults?",
          harnessResetConfirmDescription:
            "Removes your customizations; the built-in command, arguments, and environment apply again.",
          harnessSave: "Save",
          harnessLabelField: "Name",
          harnessLabelRequired: "A name is required.",
          harnessLabelPlaceholder: "My harness",
          harnessCommandField: "Command",
          harnessCommandRequired:
            "A command is required — reset to defaults to restore the built-in one.",
          harnessCommandPlaceholder: "/path/to/binary",
          harnessArgsField: "Arguments (one per line)",
          harnessArgsPlaceholder: "--flag\n${workspace}",
          harnessEnvField: "Environment variables",
          harnessEnvPlaceholder:
            "CLAUDE_CODE_USE_VERTEX=1\nANTHROPIC_VERTEX_PROJECT_ID=my-project",
          harnessEnvErrorNoEquals: "Line {{line}}: missing =",
          harnessEnvErrorBadKey: "Line {{line}}: invalid variable name",
          harnessEnvErrorDuplicate: "Line {{line}}: duplicate variable",
          harnessProbeField: "Probe command (optional)",
          harnessProbePlaceholder: "command -v <command>",
          harnessResumeField: "Resume command (optional)",
          harnessResumePlaceholder:
            "cd ${workspace} && <command> --resume ${sessionId}",
          harnessMcpField: "App tools (MCP)",
          harnessMcpNone: "No app tools",
          harnessMcpSessionNew: "Register via ACP session",
          harnessMcpOptInWarning:
            "This claims untested capabilities: the harness must support MCP servers passed through session/new, or tool calls will silently do nothing.",

          // Agent Tools (display names — AgentTool.title holds these keys,
          // never the literal text; resolved in mcp-server.ts's tools/list)
          agentToolWorkspaceListDocuments: "List Documents",
          agentToolWorkspaceReadDocument: "Read Document",
          agentToolDocumentReadRange: "Read Document Range",
          agentToolWorkspaceOpenFiles: "Open Files",
          agentToolSessionRename: "Name Session",
          agentToolWidgetRespond: "Respond in Widget",

          // Telemetry consent + Privacy settings
          telemetryConsentTitle: "Help improve Notefig",
          telemetryConsentBody:
            "Notefig can send anonymous reports to help us fix bugs and improve the app. Your documents, file paths, and workspace contents never leave your machine.",
          telemetryCrashLabel: "Crash reports",
          telemetryCrashDescription:
            "Anonymous error reports so we can fix bugs.",
          telemetryAnalyticsLabel: "Usage analytics",
          telemetryAnalyticsDescription:
            "Anonymous counts of feature use. Never your content.",
          telemetryConsentContinue: "Continue",
          telemetryConsentFootnote:
            "You can change this anytime in Settings → Privacy.",
          privacySettings: "Privacy",
          telemetryDisabledInBuild:
            "Telemetry is disabled in this build — no data is ever sent.",
          usageSettingsTitle: "Usage",
          git: "Git",
          gitPush: "Git: Push",
          gitPull: "Git: Pull",
          gitUseToken: "Git: Use a Token for This Remote",
          gitUseCredentials: "Git: Use My Git Credentials",
          gitPushing: "Pushing…",
          gitPushed: "Pushed {{branch}}",
          gitPulling: "Pulling…",
          gitPulled_one: "Pulled 1 file",
          gitPulled_other: "Pulled {{count}} files",
          gitUpToDate: "Already up to date",
          gitTokenTitle: "Token for {{where}}",
          gitTokenMessage: "It needs read and write access to this repository's contents. It's kept in your system keychain.",
          gitCredential_account: "Using your Git accounts sign-in ({{username}})",
          gitCredential_git: "Using your git credentials ({{username}})",
          gitCredential_github_cli: "Using the GitHub CLI's sign-in",
          gitCredential_stored: "Using the token you pasted",
          gitCredentialNone: "No git credentials found for this remote",
          syncTitle: "Sync",
          syncOff: "Sync",
          syncNotSyncing: "Not syncing",
          syncSynced: "Synced",
          "sync-committing": "Committing",
          "sync-pulling": "Pulling",
          "sync-pushing": "Pushing",
          syncOffline: "Offline",
          syncThrottled: "Rate limited",
          syncAuthError: "Sign-in needed",
          syncStopped: "Sync stopped",
          syncPaused: "Sync paused",
          syncOffDescription:
            "Your edits are pushed when you pause, and others' arrive as they push. Everyone who opens the project is asked to sync too.",
          syncAskDescription:
            "This project syncs with its remote. Sync it on this device? If not, your changes stay here as a local copy.",
          syncDeclinedDescription:
            "Not syncing on this device: your changes stay here, and others' don't arrive.",
          syncTurnOn: "Turn on sync",
          syncTurnOnHere: "Sync on this device",
          syncNotNow: "Not now",
          syncNow: "Sync now",
          syncStopHere: "Stop on this device",
          syncTurnOff: "Turn off for everyone",
          syncTurnOffButton: "Turn off…",
          syncTurnOffTitle: "Turn off sync for everyone?",
          syncTurnOffDescription:
            "This is committed to the project: every device stops syncing when it pulls the change. Files stay as they are.",
          syncMore: "More",
          syncRepository: "Repository",
          syncBranch: "Branch",
          syncPeers: "Also syncing now",
          syncUnnamedPeer: "Someone",
          syncSignIn: "Sign-in",
          syncGoOn: "Go on",
          syncNotARepository: "This folder isn't a git repository, so there's no remote to sync with.",
          syncUnsupported: "Sync needs the desktop app.",
          syncTakeRemote: "Use the remote's version",
          syncOverwritten_one: "A newer edit replaced this text of yours",
          syncOverwritten_other: "Newer edits replaced {{count}} pieces of your text",
          syncOverwrittenFile: "Your version of this file was replaced.",
          syncOverwrittenKept: "Kept on this device: git show {{recovery}}",
          syncOverwrittenDot: "Some of your text was replaced",
          syncDismiss: "Dismiss",
          syncRetry: "Try again",
          syncPausedSummary:
            "You have {{local}} local changes since {{when}}; the remote has {{remote}} from {{people}}. Sync when you're ready.",
          syncNever: "you started",
          syncSomeone: "others",
          syncLookingForCredentials: "Looking for your git credentials…",
          "syncCredential-account": "Signing in as {{username}}.",
          "syncCredential-git": "Using your git credentials ({{username}}).",
          "syncCredential-github-cli": "Using the GitHub CLI's sign-in.",
          "syncCredential-stored": "Using a token saved for this repository.",
          "syncCredential-ssh": "Using SSH (your ssh-agent).",
          syncUseAccount: "Use my accounts instead",
          syncForgetToken: "Forget this token",
          syncUseRepositoryToken: "Use a token for this repository",
          syncAccount: "Account",
          syncAccountDefault: "Default ({{login}})",
          syncPublishAccount: "{{host}} · {{login}}",
          syncNoCredentials: "Not signed in to {{host}}. Add an account under Git accounts.",
          syncSettingsTitle: "Sync",
          syncProject: "Sync this project",
          syncOnDescription: "Your edits are pushed when you pause, and others' arrive as they push.",
          syncAskTitle: "This project syncs with {{repo}}",
          syncAskToast: "Sync it on this device? You can change it later in its Sync settings.",
          syncPublishOn: "Account",
          syncPublishCreateHere: "Create",
          gitAccounts: "Git accounts",
          gitAccountsDescription:
            "The accounts Notefig signs in to GitHub and GitLab with. Each host's default signs in every project there, unless a project picks another in its Sync settings.",
          gitAccountsRefresh: "Check again",
          gitAccountsOtherHosts:
            "Other hosts sign in with git's credential helper, or a token saved for the repository in its Sync settings.",
          gitAccountNone:
            "No accounts. Add one with a token, or sign in with git's credential helper or gh auth login, then check again.",
          gitAccountRejected: "{{host}} refused this account's token. Remove it and add a new one.",
          "gitAccountFrom-account": "Added in Notefig",
          "gitAccountFrom-git": "From git's credential helper",
          "gitAccountFrom-github-cli": "From the GitHub CLI",
          gitAccountUnknownLogin: "Unknown account",
          gitAccountDefault: "Default",
          gitAccountAdd: "Add account",
          gitAccountAddEllipsis: "Add account…",
          gitAccountAddHint: "Paste a {{host}} token. Notefig checks whose it is, and keeps it in your keychain.",
          gitAccountMenu: "{{login}} options",
          gitAccountMakeDefault: "Make default",
          gitAccountRemove: "Remove",
          projectSettings: "Project",
          projectGeneralTitle: "General",
          projectLocation: "Location",
          projectReveal: "Show in folder",
          projectTextDirectionDesc: "The direction this project's documents are written in, for everyone who opens it.",
          cloneOpenGitAccounts: "Open Git accounts",
          syncTokenPlaceholder: "Token",
          syncSaveToken: "Save",
          syncCreateToken: "Create a token with only this access",
          syncUnpublishedDescription:
            "This folder has no remote yet. Publish it to a new, empty repository, and it syncs: everyone who opens it from there works on it with you.",
          syncPublishName: "Repository name",
          syncPublishCreate: "Create on {{host}}",
          syncPublishUrlPlaceholder: "Or an empty repository's address",
          syncPublishNext: "Next",
          syncPublishSummary_one: "{{count}} file goes to {{repo}}, on {{branch}}.",
          syncPublishSummary_other: "{{count}} files go to {{repo}}, on {{branch}}.",
          syncPublishLeftOut: "Left out: {{names}}.",
          syncPublishHistory_one:
            "Its 1 earlier commit goes too, with every file it held, even one deleted or left out since.",
          syncPublishHistory_other:
            "Its {{count}} earlier commits go too, with every file they held, even ones deleted or left out since.",
          syncPublish: "Publish",
          openFromRemote: "Open from Remote",
          openFromRemoteDescription: "Clone a project from GitHub, GitLab or any git host, and sync it.",
          cloneUrlPlaceholder: "https://github.com/owner/repo",
          cloneUrlOrSearch: "Paste an address, or search your repositories",
          clonePrivate: "Private",
          cloneReadingBranches: "Reading branches…",
          cloneEmptyRepository: "This repository is empty. Open a folder and publish it here instead.",
          cloneSavesTo: "Saves to {{path}}",
          cloneNoFolder: "Pick a folder to save it in",
          cloneChange: "Change…",
          cloneChooseParent: "Choose where to save the project",
          cloneOpen: "Open",
          cloneCloning: "Cloning {{repo}}",
          cloneDownloading: "Downloading…",
          cloneIndexing: "Unpacking…",
          cloneCheckingOut: "Writing files…",
          usageTokens: "Tokens",
          usageInput: "Input",
          usageCacheRead: "Cache read",
          usageCacheWrite: "Cache write",
          usageOutput: "Output",
          usageCost: "Cost",
          usageAllHarnesses: "All harnesses",
          usageByHarness: "By harness",
          usageByModel: "By model",
          usageUnknownModel: "Unknown model",
          usageContext: "Context",
          usageSessionTitle: "Session usage",
          usageTokensUnit: "tokens",
          usageMetric: "Metric",
          usageRange: "Range",
          usageGrain_day: "Day",
          usageGrain_week: "Week",
          usageRangeDays: "Last {{count}} days",
          usageNoUsageInRange: "No agent usage in this range.",
          usageNoCostData: "No cost data",
          usageOther: "Other",
          usageTotal: "Total",
          usageWeekOf: "Week of {{date}}",
          usageCacheTitle: "Cache hits",
          usageCacheHitRate: "hit rate",
          usageCacheDetail: "{{read}} of {{input}} input from cache",
          usageDailyPattern: "Daily pattern",
          usagePatternDesc:
            "Average {{metric}} per hour of day, last {{count}} days",
          usageHarness: "Harness",
          usageNoModelData: "No per-model data",
          usageCapCost: "Tokens + cost",
          usageCapCredits: "Tokens + credits",
          usageCapTokensOnly: "Tokens only",
          usageCapLimits: "Limits",
          usageCapNoLimits: "No limits",
          usageDetailDesc: "{{metric}} by model per {{grain}} · {{range}}",
          usageAllDesc: "{{metric}} by harness per {{grain}} · {{range}}",
          usageAllNoCost:
            "None of these harnesses reports cost, so there is no cost to chart.",
          usageDetailNoCost:
            "{{name}} reports tokens only, so there is no cost to chart.",
          usageNoModelNames: "{{name}} doesn’t say which models it used.",
          usageLimitsUnsupported: "{{name}} doesn’t report account limits.",
          usageLimitsNone: "No limits reported yet.",
          usageLimitsNoWindows: "No limit windows reported.",
          usageLimitWarning: "Close to the account’s limit.",
          usageLimitBlocked: "Account limit reached.",
          usageWindow: "{{duration}} window",
          usageResetsIn: "resets in {{time}}",
          usageWindowReset: "reset since the last report",
        },
      },
    },
  });

export default i18n;
