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
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@notefig/ui/dropdown-menu";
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
  ChevronDown,
} from "lucide-react";
import {
  updateTelemetryConsent,
  telemetryAvailable,
} from "@/telemetry/telemetry";
import { HarnessSettings } from "@/components/agent/harness-settings";
import { UsageSettings } from "@/components/agent/usage-settings";
import { SettingsSection } from "./settings-section";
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
import { useFocusedWorkspace } from "@/modules/workspaces/react";
import { dictationHoldKey, holdKeyLabel } from "@notefig/dictation";
import { isMuted, type ChimesMutedUntil } from "@/modules/chimes";
import { useQueryClient } from "@tanstack/react-query";
import {
  useAppUpdater,
  relaunchApp,
  startDownloadWithToastPromise,
} from "@/components/app-updater";

interface SettingsModalProps {
  direction: "ltr" | "rtl";
  onDirectionChange: (direction: "ltr" | "rtl") => void;
  onFocusTab: () => void;
}

interface SettingsSectionDefinition {
  id: string;
  label: string;
  icon: React.ElementType;
}

/**
 * Every section, in the order they stack inside the one scroll container. The
 * left rail is an index into this list, not a router.
 */
const SETTINGS_SECTIONS: SettingsSectionDefinition[] = [
  // `label` holds an i18n key, resolved where the rail renders.
  { id: "general", label: "general", icon: Settings },
  { id: "appearance", label: "appearance", icon: Palette },
  { id: "hotkeys", label: "hotkeys", icon: Keyboard },
  { id: "harnesses", label: "harnessSettingsTitle", icon: Sparkles },
  { id: "usage", label: "usageSettingsTitle", icon: BarChart3 },
  { id: "privacy", label: "privacySettings", icon: Shield },
];

export const DEFAULT_SETTINGS_SECTION = SETTINGS_SECTIONS[0].id;

/**
 * `?settings=<section>` carries both facts: absent means the modal is closed,
 * present names the open section. An unknown value still opens, on General.
 */
function resolveSection(param: string | null) {
  return SETTINGS_SECTIONS.some((section) => section.id === param)
    ? (param as string)
    : DEFAULT_SETTINGS_SECTION;
}

interface SettingsState {
  language: string;
}

export function SettingsModal({
  direction,
  onDirectionChange,
  onFocusTab,
}: SettingsModalProps) {
  const { t } = useTranslation();
  const { value: sectionParam, setValue: setSectionParam } =
    useSearchParamValue("settings", { replace: true });
  const isSettingsOpen = sectionParam !== null;
  const targetSection = resolveSection(sectionParam);

  const handleCloseAutoFocus = (event: Event) => {
    event.preventDefault();
    onFocusTab();
  };
  const [settings, setSettings] = useState<SettingsState>({
    language: "english",
  });

  const { setContainer, activeId, scrollToSection } = useScrollSpy();

  useHotkey({ key: ",", mod: true, shift: true }, () => {
    setSectionParam(isSettingsOpen ? null : DEFAULT_SETTINGS_SECTION);
  });

  useHotkey({ key: "u", mod: true, shift: true }, () => {
    setSectionParam("usage");
  });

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
              </div>
            </ScrollArea>
          </div>

          <ScrollArea ref={setContainer} className="flex-1 min-w-0 px-6">
            <SettingsSection id="general" title={t("general")}>
              <GeneralSettings
                settings={settings}
                setSettings={setSettings}
                direction={direction}
                onDirectionChange={onDirectionChange}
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

            <SettingsSection id="privacy" last>
              <PrivacySettings />
            </SettingsSection>
          </ScrollArea>
        </div>
      </DialogContent>
    </Dialog>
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
  direction,
  onDirectionChange,
}: {
  settings: SettingsState;
  setSettings: React.Dispatch<React.SetStateAction<SettingsState>>;
  direction: "ltr" | "rtl";
  onDirectionChange: (direction: "ltr" | "rtl") => void;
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

      <SettingRow
        title={t("textDirection")}
        description={t("textDirectionDesc")}
      >
        <Select
          value={direction}
          onValueChange={(value) => onDirectionChange(value as "ltr" | "rtl")}
        >
          <SelectTrigger className="w-40">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="ltr">{t("leftToRight")}</SelectItem>
            <SelectItem value="rtl">{t("rightToLeft")}</SelectItem>
          </SelectContent>
        </Select>
      </SettingRow>

      <ScratchpadOnStartupToggle />
      <DictationToggle />
      <NotificationSoundsSetting />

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

const MUTE_HOURS = [1, 3, 24];
const MINUTE_MS = 60_000;

/** What a timed mute has left: "2h 14m", "24h", "14m", under a minute "1m". */
function timeLeft(ms: number): string {
  const minutes = Math.max(1, Math.ceil(ms / MINUTE_MS));
  const hours = Math.floor(minutes / 60);
  if (hours === 0) return `${minutes}m`;
  return minutes % 60 === 0 ? `${hours}h` : `${hours}h ${minutes % 60}m`;
}

/** The state in words, and a menu to change it: unmute, mute for a while
 *  from now (a new time replaces a running one), or until turned back on. */
function NotificationSoundsSetting() {
  const { t } = useTranslation();
  const { settings, setSetting, isReady } = useAppSettings();
  const until = settings.notificationSoundsMutedUntil;
  // A timed mute counts down by the minute, and shows On once it runs out.
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    setNow(Date.now());
    if (typeof until !== "number") return;
    const timer = setInterval(() => setNow(Date.now()), MINUTE_MS / 2);
    return () => clearInterval(timer);
  }, [until]);
  const muted = isMuted(until, now);
  const status =
    until === "forever"
      ? t("notificationSoundsStatusOff")
      : muted
        ? t("notificationSoundsStatusMuted", {
            left: timeLeft((until as number) - now),
            time: new Date(until as number).toLocaleTimeString([], {
              // Ending on another day names it.
              ...(new Date(until as number).toDateString() !== new Date(now).toDateString()
                ? { weekday: "short" as const }
                : {}),
              hour: "numeric",
              minute: "2-digit",
            }),
          })
        : t("notificationSoundsStatusOn");
  const mute = (value: ChimesMutedUntil) =>
    setSetting("notificationSoundsMutedUntil", value);
  return (
    <SettingRow
      title={t("notificationSounds")}
      description={t("notificationSoundsDesc")}
      status={<span data-sounds-status>{status}</span>}
    >
      <DropdownMenu>
        <DropdownMenuTrigger asChild disabled={!isReady}>
          <Button variant="outline" size="sm" className="gap-1">
            {muted ? t("notificationSoundsChange") : t("notificationSoundsMute")}
            <ChevronDown className="size-3.5 opacity-60" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          {muted && (
            <>
              <DropdownMenuItem onSelect={() => mute(null)}>
                {t("notificationSoundsUnmute")}
              </DropdownMenuItem>
              <DropdownMenuSeparator />
            </>
          )}
          {MUTE_HOURS.map((hours) => (
            <DropdownMenuItem
              key={hours}
              onSelect={() => mute(Date.now() + hours * 3_600_000)}
            >
              {t("notificationSoundsFor", { count: hours })}
            </DropdownMenuItem>
          ))}
          <DropdownMenuItem onSelect={() => mute("forever")}>
            {t("notificationSoundsForever")}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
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

function SettingRow({
  title,
  description,
  status,
  link,
  children,
}: {
  title: string;
  description: string;
  /** Where the setting stands now, under what it does. */
  status?: React.ReactNode;
  link?: { text: string; href: string };
  children: React.ReactNode;
}) {
  return (
    <div className="flex items-start justify-between gap-4 py-2">
      <div className="min-w-0 flex-1">
        <h3 className="text-sm font-medium">{title}</h3>
        <p className="text-sm text-muted-foreground break-words">
          {description}
        </p>
        {status && <p className="mt-1 text-sm font-medium">{status}</p>}
        {link && (
          <a href={link.href} className="text-sm text-primary hover:underline">
            {link.text}
          </a>
        )}
      </div>
      <div className="shrink-0">{children}</div>
    </div>
  );
}
