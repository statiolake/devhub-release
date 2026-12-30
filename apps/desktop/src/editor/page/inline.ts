/**
 * Ghost text (`docs/language-servers.md` "Ghost text: Monaco's inline
 * completions"): the core's `InlineSuggestions` port over Monaco's inline
 * completions, and the one provider Monaco asks, which asks the buffer's
 * language servers.
 *
 * `inlineSuggest.enabled` stays off, so Monaco asks for nothing by itself and
 * brings no keys.
 */

import { range } from "../core/types";
import { askServers, type ServersAsked } from "./serverFailures";
import type { InlineItem, Indentation } from "../../model/languageRequests";
import type { AcceptedItem, InlineSuggestions } from "../core/languageFeatures";
import { inlineInternals, monaco } from "../monaco/load";

/** Monaco asks this long after the last request from typing. */
export const INLINE_DEBOUNCE_MS = 75;

interface Given {
  readonly item: InlineItem;
  readonly model: monaco.editor.ITextModel;
}

/** `acceptedLength` is Monaco's, counted from the start of the item's text. */
export type InlineEvent =
  | { readonly kind: "shown" }
  | { readonly kind: "partiallyAccepted"; readonly acceptedLength: number };

export interface InlineOptions extends ServersAsked {
  indent(model: monaco.editor.ITextModel): Indentation;
  event(
    model: monaco.editor.ITextModel,
    item: InlineItem,
    event: InlineEvent,
  ): void;
}

const given = new WeakMap<monaco.languages.InlineCompletion, Given>();

/** The next request of `model` is a person's ask (`<M-]>`), not typing. */
const invoked = new WeakMap<monaco.editor.ITextModel, boolean>();

export function registerInline(options: InlineOptions): monaco.IDisposable {
  return monaco.languages.registerInlineCompletionsProvider("*", {
    debounceDelayMs: INLINE_DEBOUNCE_MS,
    provideInlineCompletions: async (model, position, context, token) => {
      const asked = invoked.get(model) === true;
      invoked.delete(model);
      const answer = await askServers(
        options,
        model,
        "inlineCompletion",
        {
          pos: { lineNumber: position.lineNumber, column: position.column },
          invoked:
            context.triggerKind ===
              monaco.languages.InlineCompletionTriggerKind.Explicit || asked,
          ...options.indent(model),
        },
        token,
      );
      const items = (answer?.items ?? []).map((item) => {
        const one: monaco.languages.InlineCompletion = {
          insertText: item.insertText,
          range: item.range ?? range(position, position),
        };
        given.set(one, { item, model });
        return one;
      });
      return { items };
    },
    handleItemDidShow: (_completions, item) => {
      const one = given.get(item);
      if (one) options.event(one.model, one.item, { kind: "shown" });
    },
    handlePartialAccept: (_completions, item, _characters, info) => {
      const one = given.get(item);
      if (one)
        options.event(one.model, one.item, {
          kind: "partiallyAccepted",
          acceptedLength: info.acceptedLength,
        });
    },
    disposeInlineCompletions: () => undefined,
  });
}

/** `command` runs an accepted item's command in its server. */
export function windowInline(
  editor: monaco.editor.ICodeEditor,
  options: {
    command(model: monaco.editor.ITextModel, item: InlineItem): void;
  },
): InlineSuggestions {
  const inline = inlineInternals(editor);
  return {
    shown: () => inline.shown() !== undefined,
    accept: (part): AcceptedItem | undefined => {
      const shown = inline.shown();
      const model = editor.getModel();
      const at = editor.getPosition();
      if (shown === undefined || !model || !at) return undefined;
      const line = model.getLineContent(at.lineNumber);
      const changes: monaco.editor.IModelContentChange[] = [];
      const listening = model.onDidChangeContent((event) => {
        changes.push(...event.changes);
      });
      try {
        inline.accept(part);
      } finally {
        listening.dispose();
      }
      // The edit at the cursor: an item's other edits are not typed again.
      const main = changes.find(
        ({ range }) =>
          range.startLineNumber === at.lineNumber &&
          range.endLineNumber === at.lineNumber &&
          range.startColumn <= at.column &&
          range.endColumn >= at.column,
      );
      if (main === undefined) return undefined;
      const one = given.get(shown);
      if (part === "all" && one?.item.command !== undefined)
        options.command(model, one.item);
      return {
        text: main.text,
        before: line.slice(main.range.startColumn - 1, at.column - 1),
        after: line.slice(at.column - 1, main.range.endColumn - 1),
      };
    },
    dismiss: () => {
      inline.stop();
    },
    cycle: (by) => {
      const model = editor.getModel();
      if (model) invoked.set(model, true);
      inline.cycle(by);
    },
    request: () => {
      inline.trigger();
    },
  };
}
