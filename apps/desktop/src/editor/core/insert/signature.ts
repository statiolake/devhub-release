/**
 * Signature help (`docs/language-servers.md` "Signature help"):
 * insert `<C-s>` (on the Mac; on Windows and Linux `<C-s>` is the GUI
 * write, `actions/gui.ts`) and `<M-i>` show it in a float above the cursor; a server's trigger
 * character typed asks for it, and while it shows every character typed
 * asks again (the active parameter moves with the commas; a server that
 * answers nothing, after `)`, closes it). Leaving insert mode closes it.
 * Without a server that provides it, the key does nothing (the design's
 * table).
 */

import { fencedCode } from "../../../model/markdownCode";
import type { SignatureHelp } from "../../../model/languageRequests";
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
    if (event.typed === undefined || ctx.mode !== "insert") return;
    if (!ctx.features.provides("signatureHelp")) return;
    const triggers = ctx.features.triggerCharacters("signatureHelp");
    const last = [...event.typed].at(-1);
    if (last !== undefined && triggers.includes(last))
      ctx.signature.open({ auto: true, trigger: last });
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

/** The active signature, the parameter the server names in it, and that parameter's text. */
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
 * The float's Markdown: the active signature's label as a fenced block in
 * the buffer's language (`n/m` first when the server has several), then the
 * active parameter in bold with its documentation, then the signature's.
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
