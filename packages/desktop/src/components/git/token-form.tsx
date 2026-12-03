/**
 * Pasting a token: a password field, Save, and where to create one with
 * only the access needed. The secret goes straight to the caller (and on
 * to Rust); nothing here keeps it.
 */
import { useState } from "react";
import { Loader2 } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Button } from "@notefig/ui/button";
import { Input } from "@notefig/ui/input";
import { useCore } from "@notefig/core/react";
import { Link } from "@/components/ui/quiet-controls";

export function TokenForm({
  help,
  busy,
  onSave,
  onCancel,
}: {
  /** Where to create a token, if the host has such a page. */
  help: string | null;
  busy: boolean;
  onSave: (token: string) => Promise<void>;
  onCancel?: () => void;
}) {
  const { t } = useTranslation();
  const { platform } = useCore();
  const [token, setToken] = useState("");
  return (
    <form
      className="space-y-1.5"
      onSubmit={(event) => {
        event.preventDefault();
        void onSave(token).then(() => setToken(""));
      }}
    >
      <div className="flex items-center gap-2">
        <Input
          type="password"
          autoComplete="off"
          aria-label={t("syncTokenPlaceholder")}
          className="h-8 min-w-0 flex-1 text-sm"
          placeholder={t("syncTokenPlaceholder")}
          value={token}
          onChange={(event) => setToken(event.target.value)}
        />
        <Button type="submit" variant="outline" size="sm" disabled={!token.trim() || busy}>
          {busy && <Loader2 className="animate-spin" />}
          {t("syncSaveToken")}
        </Button>
        {onCancel && (
          <Button type="button" variant="ghost" size="sm" onClick={onCancel}>
            {t("cancel")}
          </Button>
        )}
      </div>
      {help && (
        <div className="text-sm">
          <Link onClick={() => void platform.ui.openExternal(help)}>{t("syncCreateToken")}</Link>
        </div>
      )}
    </form>
  );
}
