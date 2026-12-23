/**
 * The command line's completion as its buffer's language features
 * (`docs/keybindings.md` "The command line"): the one provider the line's
 * Monaco asks (`registerCompletion`) answers with what `complete` says the
 * line's table and its sets offer at the caret, so the line's menu is the
 * Editor's own (`windowMenu`, `<C-x><C-o>`, `editor.completion.auto`).
 */

import type { Completions } from "../../model/commandLine";
import type { CompletionItem } from "../../model/languageRequests";
import type { LanguageFeatures } from "../core/languageFeatures";
import type { PendingAnswer } from "../core/pending";

/** What the line offers at a caret on its text (`complete`, or an ex command's own). */
export type LineCompleter = (
  text: string,
  caret: number,
) => Completions | Promise<Completions>;

/** The characters whose typing asks again: a word begun, a flag, an object's key. */
const TRIGGERS = [" ", "-", "{", ",", ":", "/"];

export function lineFeatures(
  lineText: (lineNumber: number) => string,
  completer: LineCompleter,
): LanguageFeatures {
  return {
    provides: (feature) => feature === "completion",
    servers: () => ({ coming: [], down: [], untrusted: [] }),
    diagnostics: () => [],
    triggerCharacters: (feature) => (feature === "completion" ? TRIGGERS : []),
    request(feature, at) {
      if (feature !== "completion")
        throw new Error(`the command line provides no ${feature}`);
      const { pos } = at as { pos: { lineNumber: number; column: number } };
      const text = lineText(pos.lineNumber);
      const caret = pos.column - 1;
      let cancelled = false;
      const settled = Promise.resolve(completer(text, caret)).then(
        (completions) => {
          if (cancelled) return { items: [], incomplete: false };
          const range = {
            startLineNumber: pos.lineNumber,
            startColumn: completions.from + 1,
            endLineNumber: pos.lineNumber,
            endColumn: completions.to + 1,
          };
          // What matches and in what order is the line's answer, asked again
          // at each key: Monaco is told every item matches all that is
          // typed, so it neither drops one (`src/` for the row `lib/`) nor
          // ranks them its own way.
          const typed = text.slice(completions.from, completions.to);
          const items: CompletionItem[] = completions.items.map((item, i) => ({
            // A row is an Editor completion's: what it inserts, then the
            // short detail small and dim at the right.
            label: item.label,
            insertText: item.insert,
            filterText: typed,
            sortText: String(i).padStart(4, "0"),
            range,
            source: undefined,
            ...(item.kind === undefined ? {} : { kind: item.kind }),
            // The short detail is the row's right column alone; the
            // signature heads the details panel, as an LSP item's detail.
            labelDescription: item.detail ?? "",
            ...(item.signature === undefined ? {} : { detail: item.signature }),
            // The long text is the details panel's, as an LSP item's
            // documentation is: one rule for every source.
            ...(item.description === undefined
              ? {}
              : { documentation: item.description }),
            ...(item.disabled === true ? { disabled: true } : {}),
          }));
          return { items, incomplete: true };
        },
      );
      const pending: PendingAnswer<unknown> = {
        server: "DevHub",
        what: "the command line's completion",
        settled,
        cancel: () => {
          cancelled = true;
        },
      };
      return pending as never;
    },
  };
}
