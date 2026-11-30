import React, { createContext, useContext, useState } from "react";
import { createPortal } from "react-dom";
import { cn } from "@notefig/ui/utils";

/** The section header's slot for controls, filled by whatever the section
 *  holds — the section only knows it has one. */
const ActionsSlot = createContext<HTMLElement | null>(null);

export function SettingsSection({
  id,
  title,
  level = "top",
  heading,
  last,
  children,
}: {
  id: string;
  title?: string;
  /** `sub`: a part of a group with its own heading (a project's), set
   *  under it with a smaller title and no rule between parts. */
  level?: "top" | "sub";
  /** Above the title, inside the section's anchor: a group's own heading,
   *  on its first part, so jumping there shows it. */
  heading?: React.ReactNode;
  last?: boolean;
  children: React.ReactNode;
}) {
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  return (
    <section
      data-settings-section={id}
      className={cn(
        "space-y-2",
        level === "top" ? "py-6" : "pt-6",
        // The final section stretches to a full viewport height so that it,
        // too, can scroll up to the activation line and light up in the index.
        last ? "min-h-full" : level === "top" && "border-b border-border",
      )}
    >
      {heading}
      {title && (
        <div className="flex flex-wrap items-center justify-between gap-3">
          {level === "top" ? (
            <h2 className="text-lg font-semibold">{title}</h2>
          ) : (
            <h3 className="text-xs font-medium uppercase tracking-wide text-muted-foreground">{title}</h3>
          )}
          <div ref={setSlot} className="flex flex-wrap items-center gap-3 empty:hidden" />
        </div>
      )}
      <ActionsSlot.Provider value={slot}>{children}</ActionsSlot.Provider>
    </section>
  );
}

/** Renders its children in the enclosing section's header, beside the
 *  title; nothing while the header is mounting, or in a section without one. */
export function SettingsSectionActions({ children }: { children: React.ReactNode }) {
  const slot = useContext(ActionsSlot);
  return slot ? createPortal(children, slot) : null;
}

/** A setting: its name and what it does, and its control on the right. */
export function SettingRow({
  title,
  description,
  link,
  children,
}: {
  title: string;
  description?: React.ReactNode;
  link?: { text: string; href: string };
  children?: React.ReactNode;
}) {
  return (
    <div className={cn("flex justify-between gap-4 py-2", description ? "items-start" : "items-center")}>
      <div className="min-w-0 flex-1">
        <h3 className="text-sm font-medium">{title}</h3>
        {description && (
          <p className="text-sm text-muted-foreground break-words">
            {description}
          </p>
        )}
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
