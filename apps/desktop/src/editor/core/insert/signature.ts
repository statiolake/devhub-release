/**
 * Signature help (`docs/language-servers.md` "Signature help"). Off the Mac
 * `<C-s>` is the GUI write (`actions/gui.ts`).
 */

import { fencedCode } from "../../../model/markdownCode";
import type { SignatureHelp } from "../../../model/languageRequests";
import { triggerTyped } from "../languageFeatures";
import { onMac } from "../entryKeys";
import { defineHook, defineInsertAction } from "../registry";
import { leavesInsert } from "../types";

export const signatureHelp = defineInsertAction({
  id: "signatureHelp",
  keys: [onMac("<C-s>"), "<M-i>"],
  modes: ["insert"],
  run(ctx) {
    if (ctx.features.provides("signatureHelp")) ctx.signature.open();
    ctx.logAs([]);
  },
});

export const signatureTyped = defineHook({
  id: "signature.typed",
  on: "inputDone",
  run(ctx, event) {
    if (event.typed === undefined) return;
    if (!ctx.features.provides("signatureHelp")) return;
    const trigger = triggerTyped(ctx.features, "signatureHelp", event.typed);
    if (trigger !== undefined) ctx.signature.open({ auto: true, trigger });
    else if (ctx.signature.visible()) ctx.signature.open({ auto: true });
  },
});

export const signatureCloseOnLeaving = defineHook({
  id: "signature.closeOnLeaving",
  on: "mode",
  run(ctx, event) {
    if (leavesInsert(event)) ctx.signature.close();
  },
});

function activeOf(help: SignatureHelp) {
  type Signature = SignatureHelp["signatures"][number];
  const signature = help.signatures[help.active] as Signature | undefined;
  if (signature === undefined) return undefined;
  const parameter =
    help.activeParameter === undefined
      ? undefined
      : (signature.parameters[help.activeParameter] as
          | Signature["parameters"][number]
          | undefined);
  const label = parameter?.label;
  return {
    signature,
    parameter,
    name:
      label === undefined || typeof label === "string"
        ? label
        : signature.label.slice(label[0], label[1]),
  };
}

/**
 * The float's Markdown, its parts in the order `docs/language-servers.md`
 * gives them.
 */
export function signatureMarkdown(
  help: SignatureHelp,
  language: string,
): string | undefined {
  const active = activeOf(help);
  if (active === undefined) return undefined;
  const { signature, parameter, name } = active;
  const parts: string[] = [];
  if (help.signatures.length > 1)
    parts.push(
      `*${String(help.active + 1)}/${String(help.signatures.length)}*`,
    );
  parts.push(fencedCode(signature.label, language));
  if (name !== undefined) {
    parts.push(
      `**${name}**${parameter?.documentation ? `: ${parameter.documentation}` : ""}`,
    );
  }
  if (signature.documentation) parts.push(signature.documentation);
  return parts.join("\n\n");
}
