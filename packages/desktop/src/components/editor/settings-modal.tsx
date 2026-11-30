import React from "react";
import { useEffect, useRef, useState } from "react";
import { Dialog, DialogContent, DialogTitle } from "@notefig/ui/dialog";
import { Switch } from "@notefig/ui/switch";
import { Checkbox } from "@notefig/ui/checkbox";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@notefig/ui/select";
import { Button } from "@notefig/ui/button";
import { ScrollArea } from "@notefig/ui/scroll-area";
import { cn } from "@notefig/ui/utils";
import { useHotkey, formatForDisplay } from "@tanstack/react-hotkeys";
import {
  Settings,
  Palette,
  Keyboard,
  Download,
  CheckCircle2,
  AlertCircle,
  Loader2,
  Sparkles,
  Shield,
  BarChart3,
  KeyRound,
  Cloud,
  FolderCog,
} from "lucide-react";
import {
  updateTelemetryConsent,
  telemetryAvailable,
} from "@/telemetry/telemetry";
import { HarnessSettings } from "@/components/agent/harness-settings";
import { UsageSettings } from "@/components/agent/usage-settings";
import { GitAccountsSettings } from "@/components/git/git-accounts-settings";
import { GIT_ACCOUNTS_SECTION, PROJECT_SECTION, SYNC_SECTION } from "@/components/editor/settings-section-ids";
import { ProjectGeneralSettings } from "@/components/project/project-general-settings";
import { SyncSettings } from "@/components/sync/sync-settings";
import { path as pathutil } from "@/utils/path";
import { SettingRow, SettingsSection } from "./settings-section";
import { useTranslation } from "react-i18next";
import { useTheme } from "../theme-provider";
import { useAppSettings } from "@/hooks/use-app-settings";
import {
  useSearchParamFlag,
  useSearchParamValue,
} from "@/hooks/use-search-param-flag";
import { useScrollSpy } from "./use-scroll-spy";
import {
  HOTKEY_CATALOG,
  HOTKEY_GROUPS,
  type HotkeyEntry,
} from "./hotkey-catalog";
import { useCore } from "@notefig/core/react";
import { RELEASE_NOTES_TAB_ID } from "@/modules/tabs";
import { useFocusedWorkspace, useOpenWorkspacePaths } from "@/modules/workspaces/react";
import { dictationHoldKey, holdKeyLabel } from "@notefig/dictation";
import { useQueryClient } from "@tanstack/react-query";
import {
  useAppUpdater,
  relaunchApp,
  startDownloadWithToastPromise,
} from "@/components/app-updater";

interface SettingsModalProps {
  /** The focused project's text direction, which the modal is laid out in. */
  direction: "ltr" | "rtl";
  onFocusTab: () => void;
}

interface SettingsSectionDefinition {
  id: string;
  label: string;
  icon: React.ElementType;
}

/**
 * Every app-wide section, in the order they stack inside the one scroll
 * container. The left rail is an index into this list, not a router.
 */
const SETTINGS_SECTIONS: SettingsSectionDefinition[] = [
  // `label` holds an i18n key, resolved where the rail renders.
  { id: "general", label: "general", icon: Settings },
  { id: "appearance", label: "appearance", icon: Palette },
  { id: "hotkeys", label: "hotkeys", icon: Keyboard },
  { id: "harnesses", label: "harnessSettingsTitle", icon: Sparkles },
  { id: "usage", label: "usageSettingsTitle", icon: BarChart3 },
  { id: GIT_ACCOUNTS_SECTION, label: "gitAccounts", icon: KeyRound },
  { id: "privacy", label: "privacySettings", icon: Shield },
];

/**
 * One open project's sections, after the app's: what is set for that
 * project rather than for the app. A picker heads them in the index, as
 * VS Code's settings pick a folder of a multi-root workspace: the focused
 * project first, any other open one a pick away, so the scroll holds one
 * project at a time. Each renders for the project's path; a new project
 * setting is a new entry here.
 */
const PROJECT_SECTIONS: (SettingsSectionDefinition & {
  title: string;
  Section: React.ComponentType<{ workspacePath: string }>;
})[] = [
  { id: PROJECT_SECTION, label: "general", title: "projectGeneralTitle", icon: FolderCog, Section: ProjectGeneralSettings },
  { id: SYNC_SECTION, label: "syncSettingsTitle", title: "syncSettingsTitle", icon: Cloud, Section: SyncSettings },
];

export const DEFAULT_SETTINGS_SECTION = SETTINGS_SECTIONS[0].id;

/**
 * `?settings=<section>` carries both facts: absent means the modal is closed,
 * present names the open section. An unknown value still opens, on General;
 * a project's section does too while no project is focused.
 */
function resolveSection(param: string | null, hasProject: boolean) {
  const known = [...SETTINGS_SECTIONS, ...(hasProject ? PROJECT_SECTIONS : [])];
  return known.some((section) => section.id === param)
    ? (param as string)
    : DEFAULT_SETTINGS_SECTION;
}

interface SettingsState {
  language: string;
}

/** The project whose settings show: the focused one, or another open one
 *  picked; each opening starts on the focused one again. */
function useShownProject(isSettingsOpen: boolean) {
  const focused = useFocusedWorkspace();
  const projects = useOpenWorkspacePaths();
  const [picked, setPicked] = useState<string | null>(null);
  useEffect(() => {
    if (!isSettingsOpen) setPicked(null);
  }, [isSettingsOpen]);
  const project = picked && projects.includes(picked) ? picked : focused;
  return { project, projects, pick: setPicked };
}

/** The open section and the URL's `?settings=` follow each other. */
function useSectionInUrl({
  isSettingsOpen,
  sectionParam,
  setSectionParam,
  targetSection,
  activeId,
  scrollToSection,
}: {
  isSettingsOpen: boolean;
  sectionParam: string | null;
  setSectionParam: (value: string | null) => void;
  targetSection: string;
  activeId: string | null;
  scrollToSection: ReturnType<typeof useScrollSpy>["scrollToSection"];
}) {
  // URL -> scroll, on entry only: opening the modal, or a section arriving in
  // the URL from outside, jumps there. Deliberately not re-run on `activeId`:
  // a smooth scroll reports every section it passes, and re-scrolling to the
  // target on each of those would restart the animation forever.
  const appliedSection = useRef<string | null>(null);
  useEffect(() => {
    if (!isSettingsOpen) {
      appliedSection.current = null;
      return;
    }
    if (appliedSection.current === targetSection) return;
    // The first scroll of a freshly opened dialog is a jump, not a glide.
    const behavior = appliedSection.current === null ? "auto" : "smooth";
    if (scrollToSection(targetSection, behavior)) {
      appliedSection.current = targetSection;
    }
  }, [isSettingsOpen, targetSection, scrollToSection]);

  // Scroll -> URL: the section you are reading is the section in the URL.
  // `replace` so a scroll through the page leaves no history to walk back.
  // Claiming `appliedSection` here is what keeps this from feeding back into
  // the effect above as if the URL had changed from outside.
  useEffect(() => {
    if (!isSettingsOpen || !activeId || activeId === sectionParam) return;
    appliedSection.current = activeId;
    setSectionParam(activeId);
  }, [isSettingsOpen, activeId, sectionParam, setSectionParam]);
}

export function SettingsModal({
  direction,
  onFocusTab,
}: SettingsModalProps) {
  const { t } = useTranslation();
  const { value: sectionParam, setValue: setSectionParam } =
    useSearchParamValue("settings", { replace: true });
  const isSettingsOpen = sectionParam !== null;
  const { project, projects, pick } = useShownProject(isSettingsOpen);
  const targetSection = resolveSection(sectionParam, project !== null);

  const handleCloseAutoFocus = (event: Event) => {
    event.preventDefault();
    onFocusTab();
  };
  const [settings, setSettings] = useState<SettingsState>({
    language: "english",
  });

  const { setContainer, activeId, scrollToSection } = useScrollSpy();

  const pickProject = (path: string) => {
    pick(path);
    requestAnimationFrame(() => scrollToSection(PROJECT_SECTION));
  };

  useHotkey({ key: ",", mod: true, shift: true }, () => {
    setSectionParam(isSettingsOpen ? null : DEFAULT_SETTINGS_SECTION);
  });

  useHotkey({ key: "u", mod: true, shift: true }, () => {
    setSectionParam("usage");
  });

  useSectionInUrl({ isSettingsOpen, sectionParam, setSectionParam, targetSection, activeId, scrollToSection });

  return (
    <Dialog
      open={isSettingsOpen}
      onOpenChange={(open) =>
        setSectionParam(open ? DEFAULT_SETTINGS_SECTION : null)
      }
    >
      <DialogContent
        className="max-w-6xl w-[95vw] h-[85vh] p-0 gap-0 overflow-hidden bg-card border-border texture-surface focus:outline-none focus-visible:outline-none"
        onCloseAutoFocus={handleCloseAutoFocus}
      >
        <DialogTitle className="sr-only">{t("settings")}</DialogTitle>

        <div dir={direction} className="flex h-full overflow-hidden">
          <div className="w-56 shrink-0 border-e border-border bg-sidebar">
            <ScrollArea className="h-full p-0">
              <div className="space-y-0.5 px-2 py-4">
                {SETTINGS_SECTIONS.map((section) => (
                  <SettingsIndexItem
                    key={section.id}
                    section={section}
                    active={activeId === section.id}
                    onSelect={() => scrollToSection(section.id)}
                  />
                ))}
                {project && (
                  <ProjectIndex
                    projects={projects}
                    project={project}
                    onPick={pickProject}
                    activeId={activeId}
                    onSelect={scrollToSection}
                  />
                )}
              </div>
            </ScrollArea>
          </div>

          <ScrollArea ref={setContainer} className="flex-1 min-w-0 px-6">
            <SettingsSection id="general" title={t("general")}>
              <GeneralSettings
                settings={settings}
                setSettings={setSettings}
              />
            </SettingsSection>

            <SettingsSection id="appearance" title={t("appearance")}>
              <AppearanceSettings />
            </SettingsSection>

            <SettingsSection id="hotkeys">
              <HotkeysSettings />
            </SettingsSection>

            <SettingsSection id="harnesses">
              <HarnessSettings />
            </SettingsSection>

            <SettingsSection id="usage" title={t("usageSettingsTitle")}>
              <UsageSettings />
            </SettingsSection>

            <SettingsSection id={GIT_ACCOUNTS_SECTION} title={t("gitAccounts")}>
              <GitAccountsSettings />
            </SettingsSection>

            <SettingsSection id="privacy" last={!project}>
              <PrivacySettings />
            </SettingsSection>

            {project && <ProjectSections project={project} />}
          </ScrollArea>
        </div>
      </DialogContent>
    </Dialog>
  );
}

/** The index's project part: the picker, then the project's sections. */
function ProjectIndex({
  projects,
  project,
  onPick,
  activeId,
  onSelect,
}: {
  projects: string[];
  project: string;
  onPick: (path: string) => void;
  activeId: string | null;
  onSelect: (id: string) => void;
}) {
  return (
    <>
      <ProjectPicker projects={projects} project={project} onPick={onPick} />
      {PROJECT_SECTIONS.map((section) => (
        <SettingsIndexItem
          key={section.id}
          section={section}
          active={activeId === section.id}
          onSelect={() => onSelect(section.id)}
        />
      ))}
    </>
  );
}

/** One project's sections, its name heading the first. */
function ProjectSections({ project }: { project: string }) {
  const { t } = useTranslation();
  return (
    <>
      {PROJECT_SECTIONS.map(({ id, title, Section }, index) => (
        <SettingsSection
          key={`${project} ${id}`}
          id={id}
          title={t(title)}
          level="sub"
          heading={
            index === 0 && (
              <div data-settings-project={project} className="flex items-center gap-2 pb-2 pt-2">
                <FolderCog className="h-4 w-4 shrink-0 text-muted-foreground" />
                <span className="truncate text-lg font-semibold" title={project}>
                  {pathutil.basename(project)}
                </span>
              </div>
            )
          }
          last={index === PROJECT_SECTIONS.length - 1}
        >
          <Section workspacePath={project} />
        </SettingsSection>
      ))}
    </>
  );
}

/** The index's project heading: which open project's settings show,
 *  picked from every open one; just its name while only one is open. */
function ProjectPicker({ projects, project, onPick }: { projects: string[]; project: string; onPick: (path: string) => void }) {
  const { t } = useTranslation();
  const label = (
    <span className="text-xs font-medium uppercase tracking-wide text-muted-foreground">{t("projectSettings")}</span>
  );
  if (projects.length < 2) {
    return (
      <div className="space-y-0.5 px-2 pb-1 pt-4">
        {label}
        <div className="truncate text-sm font-medium" title={project}>
          {pathutil.basename(project)}
        </div>
      </div>
    );
  }
  return (
    <div className="space-y-1 px-2 pb-1 pt-4">
      {label}
      <Select value={project} onValueChange={onPick}>
        <SelectTrigger data-settings-project-picker="" aria-label={t("projectSettings")} className="h-8 w-full" title={project}>
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {projects.map((path) => (
            <SelectItem key={path} value={path} title={path}>
              {pathutil.basename(path)}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}

function SettingsIndexItem({
  section,
  active,
  onSelect,
}: {
  section: SettingsSectionDefinition;
  active: boolean;
  onSelect: () => void;
}) {
  const { t } = useTranslation();
  const ref = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (active) ref.current?.scrollIntoView({ block: "nearest" });
  }, [active]);

  return (
    <button
      ref={ref}
      onClick={onSelect}
      aria-current={active ? "true" : undefined}
      className={cn(
        "w-full flex items-center gap-2 px-2 py-1.5 text-sm rounded-md transition-colors",
        "focus:outline-none focus-visible:outline-none",
        active
          ? "bg-accent text-accent-foreground"
          : "text-foreground/80 hover:bg-accent/50",
      )}
    >
      <section.icon className="h-4 w-4 shrink-0" />
      <span className="truncate">{t(section.label)}</span>
    </button>
  );
}

/**
 * One anchor in the settings document. `title` is optional: sections whose
 * heading carries its own controls (harnesses, with its rescan button) render
 * their own.
 */
function GeneralSettings({
  settings,
  setSettings,
}: {
  settings: SettingsState;
  setSettings: React.Dispatch<React.SetStateAction<SettingsState>>;
}) {
  const { t } = useTranslation();
  return (
    <div className="space-y-2">
      <UpdateSection />

      <SettingRow title={t("language")} description={t("languageDesc")}>
        <Select
          value={settings.language}
          onValueChange={(value) =>
            setSettings((prev) => ({ ...prev, language: value }))
          }
        >
          <SelectTrigger className="w-32">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="english">{t("english")}</SelectItem>
            <SelectItem value="spanish">{t("spanish")}</SelectItem>
            <SelectItem value="french">{t("french")}</SelectItem>
            <SelectItem value="german">{t("german")}</SelectItem>
            <SelectItem value="japanese">{t("japanese")}</SelectItem>
            <SelectItem value="arabic">{t("arabic")}</SelectItem>
            <SelectItem value="hebrew">{t("hebrew")}</SelectItem>
          </SelectContent>
        </Select>
      </SettingRow>

      <ScratchpadOnStartupToggle />
      <DictationToggle />

      <div className="pt-4">
        <h2 className="text-lg font-semibold mb-1">{t("advanced")}</h2>
        <DebugModeToggle />
        <FeedbackSettingRow />
      </div>
    </div>
  );
}

function AppearanceSettings() {
  const { t: translate } = useTranslation();
  const { setTheme, theme } = useTheme();
  const { setTheme: persistTheme } = useAppSettings();

  const handleThemeChange = (value: string) => {
    const t = value as "dark" | "light" | "system";
    setTheme(t);
    persistTheme(t);
  };

  return (
    <div className="space-y-2">
      <SettingRow
        title={translate("theme")}
        description={translate("themeDesc")}
      >
        <Select value={theme} onValueChange={handleThemeChange}>
          <SelectTrigger className="w-32">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="dark">{translate("dark")}</SelectItem>
            <SelectItem value="light">{translate("light")}</SelectItem>
            <SelectItem value="system">{translate("system")}</SelectItem>
          </SelectContent>
        </Select>
      </SettingRow>
    </div>
  );
}

function UpdateSection() {
  const { t } = useTranslation();
  const { settings, setSetting, isReady } = useAppSettings();
  const { tabs } = useCore();
  // The welcome screen has no dock to open a tab into.
  const hasDock = useFocusedWorkspace() !== null;

  // One navigation for close-modal + open-tab: a single history entry.
  const openWhatsNew = () => {
    tabs.open(RELEASE_NOTES_TAB_ID, {
      intent: "new-tab",
      params: (params) => params.delete("settings"),
    });
  };

  return (
    <div>
      <div className="flex items-center justify-between gap-4 py-2">
        <div className="min-w-0 flex-1">
          <h3 className="text-sm font-medium">Version {__APP_VERSION__}</h3>
          {hasDock && (
            <button
              onClick={openWhatsNew}
              className="cursor-pointer text-sm text-primary hover:underline"
            >
              {t("releaseNotesTitle")}
            </button>
          )}
        </div>

        <div className="shrink-0">
          <UpdaterButton />
        </div>
      </div>

      <label className="flex cursor-pointer items-start gap-3 py-2 has-[:disabled]:cursor-not-allowed has-[:disabled]:opacity-70">
        <Checkbox
          className="mt-0.5"
          checked={settings.autoUpdateEnabled}
          disabled={!isReady}
          onCheckedChange={(checked) =>
            setSetting("autoUpdateEnabled", checked === true)
          }
        />
        <span className="min-w-0">
          <span className="block text-sm font-medium">
            {t("automaticUpdates")}
          </span>
          <span className="block text-sm text-muted-foreground">
            {t("automaticUpdatesDesc")}
          </span>
        </span>
      </label>
    </div>
  );
}

/** Opens the feedback dialog in place of Settings. */
function FeedbackSettingRow() {
  const { t } = useTranslation();
  const { feedback } = useCore();
  const { setValue: setSectionParam } = useSearchParamValue("settings", {
    replace: true,
  });
  if (!feedback.available) return null;
  return (
    <SettingRow
      title={t("feedbackSettingTitle")}
      description={t("feedbackSettingDesc")}
    >
      <Button
        variant="secondary"
        size="sm"
        onClick={() => {
          setSectionParam(null);
          feedback.open();
        }}
      >
        {t("sendFeedback")}
      </Button>
    </SettingRow>
  );
}

/** The single updater action button; its face reflects every updater state. */
function UpdaterButton() {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const { updates } = useCore().platform;
  const updater = useAppUpdater();
  const { status, progress, error, flow } = updater;

  const check = () => {
    updater.checkForUpdate();
  };

  switch (status) {
    case "checking":
      return (
        <Button variant="secondary" size="sm" disabled>
          <Loader2 className="h-4 w-4 mr-1.5 animate-spin" />
          {t("updaterChecking")}
        </Button>
      );
    case "up-to-date":
      return (
        <Button variant="secondary" size="sm" onClick={check}>
          <CheckCircle2 className="h-4 w-4 mr-1.5 text-success" />
          {t("updaterUpToDateShort")}
        </Button>
      );
    case "error":
      return (
        <Button
          variant="secondary"
          size="sm"
          title={error ?? t("updaterGenericError")}
          onClick={check}
        >
          <AlertCircle className="h-4 w-4 mr-1.5 text-destructive" />
          {t("updaterCheckForUpdates")}
        </Button>
      );
    case "available":
      return (
        <Button
          size="sm"
          onClick={() => {
            startDownloadWithToastPromise({ queryClient, updates });
          }}
        >
          <Download className="h-4 w-4 mr-1.5" />
          {flow === "refresh" ? t("updaterRefresh") : t("updaterDownload")}
        </Button>
      );
    case "downloading": {
      const percent =
        progress.total && progress.total > 0
          ? Math.round((progress.downloaded / progress.total) * 100)
          : null;
      return (
        <Button size="sm" disabled>
          <Loader2 className="h-4 w-4 mr-1.5 animate-spin" />
          {percent !== null ? `${percent}%` : t("updaterDownloading")}
        </Button>
      );
    }
    case "ready":
      return (
        <Button
          size="sm"
          onClick={() => {
            void relaunchApp({ queryClient, updates });
          }}
        >
          {t("updaterRestart")}
        </Button>
      );
    default:
      return (
        <Button variant="secondary" size="sm" onClick={check}>
          {t("updaterCheckForUpdates")}
        </Button>
      );
  }
}

/**
 * Read-only reference for the shortcuts this version ships with. Rebinding
 * lands in a later release, when `HOTKEY_CATALOG` becomes the registry the
 * `useHotkey()` call sites read from.
 */
function HotkeysSettings() {
  const { t } = useTranslation();

  return (
    <div className="space-y-4">
      <div>
        <h2 className="text-lg font-semibold">{t("keyboardShortcuts")}</h2>
        <p className="text-sm text-muted-foreground">
          {t("hotkeysDescription")}
        </p>
      </div>

      {HOTKEY_GROUPS.map((group) => {
        const entries = HOTKEY_CATALOG.filter(
          (entry) => entry.group === group.id,
        );
        if (entries.length === 0) return null;

        return (
          <div key={group.id} className="space-y-1.5">
            <h3 className="text-xs font-medium uppercase tracking-wider text-muted-foreground">
              {t(group.labelKey)}
            </h3>
            <div className="divide-y divide-border rounded-lg border border-border">
              {entries.map((entry) => (
                <HotkeyRow key={entry.id} entry={entry} />
              ))}
            </div>
          </div>
        );
      })}
    </div>
  );
}

function HotkeyRow({ entry }: { entry: HotkeyEntry }) {
  const { t } = useTranslation();
  const chord =
    entry.display ??
    (entry.bindingEnd
      ? `${formatForDisplay(entry.binding)} – ${formatForDisplay(entry.bindingEnd)}`
      : formatForDisplay(entry.binding));

  return (
    <div className="flex items-center justify-between gap-4 px-3 py-2">
      <span className="min-w-0 truncate text-sm">
        {t(`hotkeyLabels.${entry.labelKey}`)}
      </span>
      <kbd className="shrink-0 rounded border border-border bg-muted px-1.5 py-0.5 font-mono text-xs text-muted-foreground">
        {chord}
      </kbd>
    </div>
  );
}

function PrivacySettings() {
  const { t } = useTranslation();
  const { settings, setSetting } = useAppSettings();
  const available = telemetryAvailable();

  const applyConsent = (
    key: "crashReportingEnabled" | "analyticsEnabled",
    checked: boolean,
  ) => {
    const next = {
      crashEnabled:
        key === "crashReportingEnabled"
          ? checked
          : settings.crashReportingEnabled,
      analyticsEnabled:
        key === "analyticsEnabled" ? checked : settings.analyticsEnabled,
    };
    let installId = settings.telemetryInstallId;
    if ((next.crashEnabled || next.analyticsEnabled) && !installId) {
      installId = crypto.randomUUID();
      setSetting("telemetryInstallId", installId);
    }
    setSetting(key, checked);
    void updateTelemetryConsent({ ...next, installId });
  };

  return (
    <div className="space-y-2">
      <h2 className="text-lg font-semibold">{t("privacySettings")}</h2>

      {!available && (
        <p className="text-sm text-muted-foreground">
          {t("telemetryDisabledInBuild")}
        </p>
      )}

      <SettingRow
        title={t("telemetryCrashLabel")}
        description={t("telemetryCrashDescription")}
      >
        <Switch
          checked={available && settings.crashReportingEnabled}
          disabled={!available}
          onCheckedChange={(checked) =>
            applyConsent("crashReportingEnabled", checked)
          }
        />
      </SettingRow>

      <SettingRow
        title={t("telemetryAnalyticsLabel")}
        description={t("telemetryAnalyticsDescription")}
      >
        <Switch
          checked={available && settings.analyticsEnabled}
          disabled={!available}
          onCheckedChange={(checked) =>
            applyConsent("analyticsEnabled", checked)
          }
        />
      </SettingRow>
    </div>
  );
}

function ScratchpadOnStartupToggle() {
  const { t } = useTranslation();
  const { settings, setSetting, isReady } = useAppSettings();

  return (
    <SettingRow
      title={t("scratchpadOnStartup")}
      description={t("scratchpadOnStartupDesc")}
    >
      <Switch
        checked={settings.scratchpadOnStartup}
        disabled={!isReady}
        onCheckedChange={(checked) =>
          setSetting("scratchpadOnStartup", checked)
        }
      />
    </SettingRow>
  );
}

function DictationToggle() {
  const { t } = useTranslation();
  const { settings, setSetting, isReady } = useAppSettings();
  return (
    <SettingRow
      title={t("dictation")}
      description={t("dictationDesc", { key: holdKeyLabel(dictationHoldKey()) })}
    >
      <Switch
        checked={settings.dictationEnabled}
        disabled={!isReady}
        onCheckedChange={(checked) => setSetting("dictationEnabled", checked)}
      />
    </SettingRow>
  );
}

function DebugModeToggle() {
  const { t } = useTranslation();
  const { isOn: isDebugActive, setFlag: handleToggle } = useSearchParamFlag(
    "debug",
    { replace: true },
  );

  return (
    <SettingRow title={t("debugMode")} description={t("debugModeDesc")}>
      <Switch checked={isDebugActive} onCheckedChange={handleToggle} />
    </SettingRow>
  );
}
