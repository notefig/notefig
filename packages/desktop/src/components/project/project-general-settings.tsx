/**
 * Settings → (project) → General: what belongs to the project rather than
 * the app. Where it is on disk, and the text direction its documents are
 * written in (`.notefig/config.json`, so everyone who opens it shares it).
 */
import { useTranslation } from "react-i18next";
import { FolderOpen } from "lucide-react";
import { Button } from "@notefig/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@notefig/ui/select";
import { useCore } from "@notefig/core/react";
import { SettingRow } from "@/components/editor/settings-section";
import { useProjectSettings } from "@/modules/project-settings/react";

export function ProjectGeneralSettings({ workspacePath }: { workspacePath: string }) {
  const { t } = useTranslation();
  const { platform } = useCore();
  const { settings, update } = useProjectSettings(workspacePath);
  const reveal = platform.ui.revealInFolder;
  return (
    <div data-project-general="" className="space-y-2">
      <SettingRow title={t("projectLocation")} description={workspacePath}>
        {reveal && (
          <Button variant="outline" size="sm" onClick={() => void reveal.call(platform.ui, workspacePath)}>
            <FolderOpen />
            {t("projectReveal")}
          </Button>
        )}
      </SettingRow>
      <SettingRow title={t("textDirection")} description={t("projectTextDirectionDesc")}>
        <Select
          value={settings.direction}
          onValueChange={(value) => void update({ settings: { direction: value as "ltr" | "rtl" } })}
        >
          <SelectTrigger aria-label={t("textDirection")} className="w-40">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="ltr">{t("leftToRight")}</SelectItem>
            <SelectItem value="rtl">{t("rightToLeft")}</SelectItem>
          </SelectContent>
        </Select>
      </SettingRow>
    </div>
  );
}
