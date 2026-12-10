/**
 * The completion menu (`docs/editor-extensions.md` "Completion:
 * Monaco's widget, spiked"): the core's `CompletionMenu` port over Monaco's
 * suggest widget, driven by its controller alone, and the one completion
 * provider the widget asks, which asks the buffer's language servers.
 *
 * - **The provider** is one for every language. It asks the model's
 *   buffer's servers (`LanguageFeatures.request("completion")`, merged by
 *   `hosts.ts`), with the trigger character typed, and gives their items
 *   as they are: no snippets, the server's range or else the word before
 *   the cursor (VS Code's default), the `additionalTextEdits` applied with
 *   the item. Monaco filters and sorts them as the prefix is typed, and asks
 *   again for an incomplete list. Monaco's cancel is `$/cancelRequest`. A
 *   server's error is said (`E: <server>: <message>`); the menu shows none.
 *   Keys are never held for it: typing goes on and refilters.
 * - **The menu** (`windowMenu`) opens through the controller's model (the
 *   command refuses while it is shown, and a trigger character must reach
 *   the provider), moves by `selectNext`/`PrevSuggestion`, and accepts the
 *   focused item without the command's undo stops, so the prefix typed and
 *   the item are one step. Every method runs inside the key's engine call.
 * - **The mouse.** A press on a row never reaches the widget: it focuses
 *   the row and gives the engine `<C-y>` (`onRow`), so a click is the key.
 */

import type { ServerFailures } from "./serverFailures";
import type {
  AcceptedItem,
  CompletionItem,
  CompletionMenu,
  LanguageFeatures,
} from "../core/languageFeatures";
import { monaco, suggestInternals } from "../monaco/load";

/** LSP's kind names (`CompletionItem.kind`, lower case) as Monaco's. */
const KINDS: ReadonlyMap<string, monaco.languages.CompletionItemKind> = new Map(
  Object.entries(monaco.languages.CompletionItemKind)
    .filter((entry): entry is [string, number] => typeof entry[1] === "number")
    .map(([name, value]) => [name.toLowerCase(), value]),
);

/** An item of the core's as Monaco's widget takes it. */
function suggestion(
  item: CompletionItem,
  word: monaco.IRange,
): monaco.languages.CompletionItem {
  return {
    label: item.label,
    kind:
      KINDS.get(item.kind ?? "text") ??
      monaco.languages.CompletionItemKind.Text,
    insertText: item.insertText,
    range: item.range ?? word,
    ...(item.detail === undefined ? {} : { detail: item.detail }),
    ...(item.documentation === undefined
      ? {}
      : { documentation: { value: item.documentation } }),
    ...(item.filterText === undefined ? {} : { filterText: item.filterText }),
    ...(item.sortText === undefined ? {} : { sortText: item.sortText }),
    ...(item.additionalTextEdits === undefined
      ? {}
      : {
          additionalTextEdits: item.additionalTextEdits.map((edit) => ({
            range: edit.range,
            text: edit.text,
          })),
        }),
  };
}

/**
 * The page's one completion provider: `features(model)` is the language
 * servers of the buffer the model is (none: it offers nothing), `failures`
 * says a server's error.
 */
export function registerCompletion(options: {
  features(model: monaco.editor.ITextModel): LanguageFeatures | undefined;
  failures: ServerFailures;
}): monaco.IDisposable {
  return monaco.languages.registerCompletionItemProvider("*", {
    provideCompletionItems: async (model, position, context, token) => {
      const features = options.features(model);
      if (!features?.provides("completion")) return { suggestions: [] };
      const trigger = context.triggerCharacter;
      const pending = features.request("completion", {
        pos: { lineNumber: position.lineNumber, column: position.column },
        ...(trigger === undefined ? {} : { trigger }),
      });
      const cancelled = token.onCancellationRequested(() => {
        pending.cancel();
      });
      try {
        const answer = await pending.settled;
        options.failures.answered(pending.server, "completion");
        const word = model.getWordUntilPosition(position);
        const range = {
          startLineNumber: position.lineNumber,
          startColumn: word.startColumn,
          endLineNumber: position.lineNumber,
          endColumn: position.column,
        };
        return {
          suggestions: answer.items.map((item) => suggestion(item, range)),
          incomplete: answer.incomplete,
        };
      } catch (error) {
        if (!token.isCancellationRequested) {
          options.failures.failed(pending.server, "completion", error);
        }
        return { suggestions: [] };
      } finally {
        cancelled.dispose();
      }
    },
  });
}

/** The selectors of a row of the suggest widget. */
const ROW = ".suggest-widget .monaco-list-row";

/**
 * One window's menu over its editor's suggest widget. `onRow`: a row was
 * pressed with the mouse, already focused; the page gives the engine
 * `<C-y>`. Disposing it lets the mouse through again.
 */
export function windowMenu(
  editor: monaco.editor.ICodeEditor,
  onRow: () => void,
): CompletionMenu & monaco.IDisposable {
  const suggest = suggestInternals(editor);
  const move = (by: number) => {
    const id = by > 0 ? "selectNextSuggestion" : "selectPrevSuggestion";
    for (let i = 0; i < Math.abs(by); i++) editor.trigger("devhub", id, null);
  };
  const host = editor.getDomNode();
  if (!host) throw new Error("completion: the editor has no DOM node");
  const press = (event: Event) => {
    const row =
      event.target instanceof Element ? event.target.closest(ROW) : null;
    if (!row) return;
    event.stopPropagation();
    // A pointer event's default is left alone: cancelling `pointerdown`
    // would cancel the `mousedown` after it, which is the one acted on
    // (and whose default, a focus change, is cancelled).
    if (event.type.startsWith("pointer")) return;
    event.preventDefault();
    if (event.type !== "mousedown") return;
    const index = Number(row.getAttribute("data-index"));
    const focused = suggest.focused();
    if (!focused || !Number.isInteger(index)) return;
    move(index - focused.index);
    onRow();
  };
  const kinds = [
    "pointerdown",
    "mousedown",
    "pointerup",
    "mouseup",
    "click",
    "dblclick",
  ];
  for (const kind of kinds) host.addEventListener(kind, press, true);
  return {
    visible: () => suggest.open(),
    open: (how = {}) => {
      suggest.trigger(how.auto ?? false, how.trigger);
    },
    move,
    accept: (): AcceptedItem | undefined => {
      const focused = suggest.focused();
      const model = editor.getModel();
      const at = editor.getPosition();
      if (!focused || !model || !at) return undefined;
      const { before, after } = suggest.overwrite(focused.item);
      const line = model.getLineContent(at.lineNumber);
      const accepted = {
        text: focused.item.completion.insertText,
        before: line.slice(at.column - 1 - before, at.column - 1),
        after: line.slice(at.column - 1, at.column - 1 + after),
      };
      suggest.insert(focused);
      return accepted;
    },
    cancel: () => {
      suggest.cancel();
    },
    dispose: () => {
      for (const kind of kinds) host.removeEventListener(kind, press, true);
    },
  };
}
