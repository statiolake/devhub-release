/**
 * The command line's completion as its buffer's language features, so the
 * line's menu is the Editor's own (`docs/keybindings.md` "The command line").
 */

import { rangeInLine } from "../../model/rangeInLine";
import type { Completions } from "../../model/commandLine";
import type { CompletionItem, RequestAt } from "../../model/languageRequests";
import {
  type LanguageFeatures,
  NO_SERVERS_AWAY,
} from "../core/languageFeatures";
import type { PendingAnswer } from "../core/pending";

export type LineCompleter = (
  text: string,
  caret: number,
) => Completions | Promise<Completions>;

/** Typing one asks again: a word begun, a flag, an object's key. */
const TRIGGERS = [" ", "-", "{", ",", ":", "/"];

export function lineFeatures(
  lineText: (lineNumber: number) => string,
  completer: LineCompleter,
): LanguageFeatures {
  return {
    provides: (feature) => feature === "completion",
    servers: () => NO_SERVERS_AWAY,
    diagnostics: () => [],
    triggerCharacters: (feature) => (feature === "completion" ? TRIGGERS : []),
    request(feature, at) {
      if (feature !== "completion")
        throw new Error(`the command line provides no ${feature}`);
      const { pos } = at as RequestAt<"completion">;
      const text = lineText(pos.lineNumber);
      const caret = pos.column - 1;
      let cancelled = false;
      const settled = Promise.resolve(completer(text, caret)).then(
        (completions) => {
          if (cancelled) return { items: [], incomplete: false };
          const range = rangeInLine(
            pos.lineNumber,
            completions.from + 1,
            completions.to + 1,
          );
          // Monaco is told every item matches all that is typed, so it neither
          // drops one (`src/` for the row `lib/`) nor ranks them its own way.
          const typed = text.slice(completions.from, completions.to);
          const items: CompletionItem[] = completions.items.map((item, i) => ({
            label: item.label,
            insertText: item.insert,
            filterText: typed,
            sortText: String(i).padStart(4, "0"),
            range,
            source: undefined,
            ...(item.kind === undefined ? {} : { kind: item.kind }),
            labelDescription: item.detail ?? "",
            ...(item.signature === undefined ? {} : { detail: item.signature }),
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
