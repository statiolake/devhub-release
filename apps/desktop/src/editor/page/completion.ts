/**
 * The completion menu (`docs/language-servers.md` "Completion: Monaco's
 * widget"): the core's `CompletionMenu` port over Monaco's suggest widget, and
 * the one completion provider the widget asks, which asks the buffer's language
 * servers.
 *
 * - **Resolve.** Monaco asks it of every focused row; it is asked once per
 *   item, whether or not it stays focused.
 * - **A disabled item** (`CompletionItem.disabled`) is passed over by `move`, is no selection (`hasSelection`),
 *   and neither a press on it nor accepting it does anything.
 */

import { rangeInLine } from "../../model/rangeInLine";
import {
  type ServersAsked,
  askServers,
  type ServerFailures,
} from "./serverFailures";
import type { CompletionItem } from "../../model/languageRequests";
import type {
  AcceptedItem,
  CompletionMenu,
  LanguageFeatures,
} from "../core/languageFeatures";
import { type TextEdit } from "../core/types";
import { ChangesSince } from "./changesSince";
import {
  isDisabledSuggestion,
  markDisabledSuggestion,
  monaco,
  suggestInternals,
  type FocusedSuggestion,
} from "../monaco/load";
import type { EditorController } from "./controller";

/** LSP's kind names (`CompletionItem.kind`, lower case) as Monaco's. */
const KINDS: ReadonlyMap<string, monaco.languages.CompletionItemKind> = new Map(
  Object.entries(monaco.languages.CompletionItemKind)
    .filter((entry): entry is [string, number] => typeof entry[1] === "number")
    .map(([name, value]) => [name.toLowerCase(), value]),
);

interface Given {
  readonly item: CompletionItem;
  readonly features: LanguageFeatures;
  readonly failures: ServerFailures;
  /** What changed since its server was asked: its additional edits are for the text of then. */
  readonly since: ChangesSince;
  /** Its resolve, asked once (`resolvedOf`). */
  resolved?: Promise<CompletionItem>;
}

const given = new WeakMap<monaco.languages.CompletionItem, Given>();

/** A failure is said here, once, and rejects. */
function resolvedOf(one: Given): Promise<CompletionItem> {
  const server = one.item.resolveBy;
  if (server === undefined) return Promise.resolve(one.item);
  if (one.resolved !== undefined) return one.resolved;
  one.resolved = Promise.resolve()
    .then(
      () =>
        one.features.request("completionResolve", {
          server,
          item: one.item.source,
        }).settled,
    )
    .then((answer) => ({
      ...one.item,
      ...(answer.detail === undefined ? {} : { detail: answer.detail }),
      ...(answer.documentation === undefined
        ? {}
        : { documentation: answer.documentation }),
      ...(answer.additionalTextEdits === undefined
        ? {}
        : { additionalTextEdits: answer.additionalTextEdits }),
    }));
  one.resolved.then(
    () => {
      one.failures.answered(server, "completionResolve");
    },
    (error: unknown) => {
      one.failures.failed(server, "completionResolve", error);
    },
  );
  return one.resolved;
}

/**
 * The additional edits of an accepted item that Monaco did not make with it: it
 * was not resolved yet, or the text changed about them since they were made.
 */
export interface LateEdits {
  /** The server that brings them, for a failure's words; none: they were there. */
  readonly server?: string;
  readonly edits: Promise<readonly TextEdit[]>;
  /** What changed since they were made, the item's own insertion too: the page's to dispose. */
  readonly since: ChangesSince;
}

function suggestion(
  item: CompletionItem,
  word: monaco.IRange,
): monaco.languages.CompletionItem {
  const one = suggestionOf(item, word);
  if (item.disabled === true) markDisabledSuggestion(one);
  return one;
}

function suggestionOf(
  item: CompletionItem,
  word: monaco.IRange,
): monaco.languages.CompletionItem {
  return {
    label:
      item.labelDescription === undefined
        ? item.label
        : { label: item.label, description: item.labelDescription },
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
 * The page's one completion provider; none in `features(model)`: it offers
 * nothing.
 */
export function registerCompletion(
  options: ServersAsked & {
    /** The languages it answers for; default: every one. */
    readonly language?: string;
  },
): monaco.IDisposable {
  return monaco.languages.registerCompletionItemProvider(
    options.language ?? "*",
    {
      resolveCompletionItem: async (completion) => {
        const one = given.get(completion);
        if (one === undefined) return completion;
        try {
          const resolved = await resolvedOf(one);
          return suggestion(resolved, completion.range as monaco.IRange);
        } catch {
          // Said by `resolvedOf`.
          return completion;
        }
      },
      provideCompletionItems: async (model, position, context, token) => {
        const features = options.features(model);
        const trigger = context.triggerCharacter;
        const since = new ChangesSince(model);
        const answer = await askServers(
          options,
          model,
          "completion",
          {
            pos: { lineNumber: position.lineNumber, column: position.column },
            ...(trigger === undefined ? {} : { trigger }),
          },
          token,
        );
        if (answer === null || features === undefined) {
          since.dispose();
          return { suggestions: [] };
        }
        const word = model.getWordUntilPosition(position);
        const range = rangeInLine(
          position.lineNumber,
          word.startColumn,
          position.column,
        );
        return {
          suggestions: answer.items.map((item) => {
            const one = suggestion(item, range);
            given.set(one, {
              item,
              features,
              failures: options.failures,
              since,
            });
            return one;
          }),
          incomplete: answer.incomplete,
          dispose: () => {
            since.dispose();
          },
        };
      },
    },
  );
}

const ROW = ".suggest-widget .monaco-list-row";

/**
 * One window's menu over its editor's suggest widget, drawn in `host`. `onRow`:
 * a row was pressed with the mouse, already focused; the page gives the engine
 * `<C-y>`. Disposing it lets the mouse through again.
 */
export function windowMenu(
  editor: monaco.editor.ICodeEditor,
  host: HTMLElement,
  onRow: () => void,
  onLate: (model: monaco.editor.ITextModel, late: LateEdits) => void,
): CompletionMenu & monaco.IDisposable {
  const suggest = suggestInternals(editor);
  const step = (forward: boolean) => {
    const id = forward ? "selectNextSuggestion" : "selectPrevSuggestion";
    editor.trigger("devhub", id, null);
  };
  const takeable = (): FocusedSuggestion | undefined => {
    const focused = suggest.focused();
    return focused === undefined || isDisabledSuggestion(focused.item)
      ? undefined
      : focused;
  };
  const move = (by: number) => {
    if (by === 0) return;
    for (let i = 0; i < Math.abs(by); i++) step(by > 0);
    // Landed on a disabled item: on past it the same way, once round at
    // most (every item disabled: it stays where it landed).
    const landed = suggest.focused();
    if (landed === undefined || !isDisabledSuggestion(landed.item)) return;
    for (;;) {
      step(by > 0);
      const now = suggest.focused();
      if (now === undefined || now.index === landed.index) return;
      if (!isDisabledSuggestion(now.item)) return;
    }
  };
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
    if (row.hasAttribute("data-disabled")) return;
    const index = Number(row.getAttribute("data-index"));
    if (!Number.isInteger(index)) return;
    // With none selected (`editor.completion.preselect` off), the first
    // `selectNext` selects the first row.
    if (suggest.focused() === undefined) move(1);
    const focused = suggest.focused();
    if (!focused) return;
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
    open: (how) => {
      suggest.details(how.popup);
      suggest.preselect(how.preselect);
      suggest.trigger(how.auto ?? false, how.trigger);
    },
    hasSelection: () => takeable() !== undefined,
    move,
    accept: (): AcceptedItem | undefined => {
      const focused = takeable();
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
      const { completion } = focused.item;
      const one = given.get(completion);
      if (one === undefined) {
        suggest.insert(focused);
        return accepted;
      }
      const since = one.since.fork();
      const made = (completion.additionalTextEdits ?? []).map(editOf);
      // Monaco shifts the edits after the cursor in its line by what was typed.
      const displaced = since.displace(made, at.lineNumber);
      if (displaced) completion.additionalTextEdits = [];
      const late = suggest.insert(focused) === "late";
      const server = one.item.resolveBy;
      if (displaced) onLate(model, { edits: Promise.resolve(made), since });
      else if (late && server !== undefined)
        onLate(model, {
          server,
          edits: resolvedOf(one).then(
            (resolved) => resolved.additionalTextEdits ?? [],
          ),
          since,
        });
      else since.dispose();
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

function editOf(edit: monaco.editor.ISingleEditOperation): TextEdit {
  return { range: edit.range, text: edit.text ?? "" };
}

export interface LateEditsTarget extends Pick<EditorController, "report"> {
  /** The failure in words, or `undefined`. */
  apply(edits: Awaited<LateEdits["edits"]>): Promise<string | undefined>;
}

/**
 * The late edits of an accepted item, applied when they come as a server's edit
 * is. A failed resolve is said where it is asked (`resolvedOf`).
 */
export function applyLateEdits(
  model: monaco.editor.ITextModel,
  late: LateEdits,
  editor: LateEditsTarget,
): void {
  late.edits.then(
    async (edits) => {
      late.since.dispose();
      if (edits.length === 0) return;
      if (model.isDisposed() || late.since.displace(edits)) {
        editor.report({
          summary: "補完に伴う編集（import など）を適用しませんでした。",
          detail: "候補が作られたあとにバッファが変わったためです。",
        });
        return;
      }
      const failure = await editor.apply(edits);
      if (failure !== undefined)
        editor.report({
          summary: "補完に伴う編集（import など）を適用できませんでした。",
          technical: `${late.server ?? "補完"}: ${failure}`,
        });
    },
    () => {
      late.since.dispose();
    },
  );
}
