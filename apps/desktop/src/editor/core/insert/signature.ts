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

import type { SignatureHelp } from "../../../model/languageRequests";
import { onMac } from "../entryKeys";
import { defineHook, defineInsertAction } from "../registry";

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
    if (event.from === "insert" && event.to !== "insert") ctx.signature.close();
  },
});

/** The active parameter's text, when the server names one. */
function activeParameter(help: SignatureHelp): string | undefined {
  const signature = help.signatures[help.active] as
    | SignatureHelp["signatures"][number]
    | undefined;
  const parameter =
    help.activeParameter === undefined
      ? undefined
      : (signature?.parameters[help.activeParameter] as
          | SignatureHelp["signatures"][number]["parameters"][number]
          | undefined);
  if (signature === undefined || parameter === undefined) return undefined;
  return typeof parameter.label === "string"
    ? parameter.label
    : signature.label.slice(parameter.label[0], parameter.label[1]);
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
  const signature = help.signatures[help.active] as
    | SignatureHelp["signatures"][number]
    | undefined;
  if (signature === undefined) return undefined;
  const parts: string[] = [];
  if (help.signatures.length > 1)
    parts.push(
      `*${String(help.active + 1)}/${String(help.signatures.length)}*`,
    );
  parts.push("```" + language + "\n" + signature.label + "\n```");
  const name = activeParameter(help);
  const parameter =
    help.activeParameter === undefined
      ? undefined
      : (signature.parameters[help.activeParameter] as
          | SignatureHelp["signatures"][number]["parameters"][number]
          | undefined);
  if (name !== undefined) {
    parts.push(
      `**${name}**${parameter?.documentation ? `: ${parameter.documentation}` : ""}`,
    );
  }
  if (signature.documentation) parts.push(signature.documentation);
  return parts.join("\n\n");
}
