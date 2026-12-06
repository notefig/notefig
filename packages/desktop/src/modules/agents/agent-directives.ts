/**
 * The agents' prompt directives (`core.directives`): `@model:<value>` picks
 * the model a prompt's turn runs on, `@skill:<name>` runs one of the
 * harness's commands or skills, `@context:compact` compacts the session's
 * context (the harness's own compaction, not one of its skills), and
 * `@permissions:auto` / `@permissions:ask` say whether the session's
 * permission requests are granted without asking (`autoApprove` on the
 * task row).
 * What they offer is the session's own, as it last reported it, else its
 * harness's catalog (`core.harnesses`) — what a session would offer before
 * one exists.
 */
import { defineModule } from "@notefig/core";
import {
  directivesModule,
  type DirectiveContext,
  type DirectiveNamespace,
} from "@/modules/directives";
import { agentStoreModule, type AgentStore } from "./agent-collections";
import { harnessesModule, type HarnessesApi } from "./harnesses";
import { harnessAdaptersModule, type HarnessAdaptersApi } from "@/modules/harness-adapters";
import { settingChoices } from "./session-config";
import i18n from "@/utils/intl";

type Sources = {
  store: Pick<AgentStore, "tasks">;
  harnesses: Pick<HarnessesApi, "collection">;
  adapters: Pick<HarnessAdaptersApi, "compactCommand">;
};

/** What the prompt's session offers: its own reports, else its harness's. */
function offerOf({ store, harnesses }: Sources, ctx: DirectiveContext) {
  const row = ctx.taskId ? store.tasks.get(ctx.taskId) : undefined;
  const catalog = harnesses.collection.get(ctx.harnessId)?.catalog;
  return {
    configOptions: row?.configOptions?.length
      ? row.configOptions
      : (catalog?.configOptions ?? []),
    commands: row?.commands?.length ? row.commands : (catalog?.commands ?? []),
  };
}

/** A session setting as a namespace: its choices, switched to before the
 *  prompt's turn (the last one given wins). */
export function settingNamespace(
  sources: Sources,
  { name, category }: { name: string; category: string },
): DirectiveNamespace {
  return {
    name,
    candidates: (ctx) => {
      const option = offerOf(sources, ctx).configOptions.find(
        (entry) => entry.category === category,
      );
      return option
        ? // Names only: a setting's choices are told apart by name, and
          // their descriptions crowd the menu.
          settingChoices(option).map((choice) => ({ value: choice.value, label: choice.name }))
        : [];
    },
    resolve: (values) => ({ config: [{ category, value: values[values.length - 1] }] }),
  };
}

/** The harness's commands and skills, run with the prompt. Its compaction
 *  command is `@context:compact`'s, not a skill. */
export function skillNamespace(sources: Sources): DirectiveNamespace {
  return {
    name: "skill",
    candidates: (ctx) => {
      const compact = sources.adapters.compactCommand(ctx.harnessId);
      return offerOf(sources, ctx)
        .commands.filter((command) => command.name !== compact)
        .map((command) => ({
          value: command.name,
          label: command.name,
          ...(command.description ? { description: command.description } : {}),
        }));
    },
    resolve: (values) => ({ commands: values.map((name) => ({ name })) }),
  };
}

/** What a prompt does to the session's context: `compact` summarizes the
 *  conversation so far to free it, the prompt's text saying what to keep.
 *  Offered where the harness compacts and the session offers its command. */
export function contextNamespace(sources: Sources): DirectiveNamespace {
  return {
    name: "context",
    candidates: (ctx) => {
      return sources.adapters.compactCommand(ctx.harnessId) !== null
        ? [{ value: "compact", label: "compact", description: i18n.t("agentCompactDirective") }]
        : [];
    },
    resolve: () => ({ compact: true }),
  };
}

/** Whether the session's permission requests are granted without asking,
 *  from this prompt on (the last one given wins). Offered everywhere: it
 *  is the app's, not the harness's. Typing `@auto` finds it. */
export function permissionsNamespace(): DirectiveNamespace {
  return {
    name: "permissions",
    candidates: () => [
      { value: "auto", label: "auto", description: i18n.t("agentPermissionsAutoDirective") },
      { value: "ask", label: "ask", description: i18n.t("agentPermissionsAskDirective") },
    ],
    resolve: (values) => ({ approval: values[values.length - 1] === "auto" ? "auto" : "ask" }),
  };
}

export const agentDirectivesModule = defineModule({
  name: "agentDirectives",
  needs: [directivesModule, agentStoreModule, harnessesModule, harnessAdaptersModule],
  boot: (_api, ctx) => {
    const sources = {
      store: ctx.use("agentStore"),
      harnesses: ctx.use("harnesses"),
      adapters: ctx.use("harnessAdapters"),
    };
    const directives = ctx.use("directives");
    const off = [
      directives.register(settingNamespace(sources, { name: "model", category: "model" })),
      directives.register(skillNamespace(sources)),
      directives.register(contextNamespace(sources)),
      directives.register(permissionsNamespace()),
    ];
    return () => off.forEach((unregister) => unregister());
  },
});
