/**
 * Ghost text (`docs/editor-extensions.md` "Copilot"): the core's
 * `InlineSuggestions` port over Monaco's inline completions, driven by its
 * controller alone (`inlineSuggest.enabled` stays off, so Monaco asks for
 * nothing by itself and brings no keys), and the one inline completions
 * provider it asks, which asks the buffer's language servers.
 *
 * - **The provider** is one for every language. It asks the model's
 *   buffer's servers (`LanguageFeatures.request("inlineCompletion")`,
 *   merged by `hosts.ts`: every server's items, the Workspace's hosts'
 *   first), with the cursor, how it was asked (typing, or `<M-]>`) and the
 *   buffer's indent options. Monaco waits `DEBOUNCE_MS` after the last
 *   request from typing; a new request cancels the one on its way
 *   (`$/cancelRequest`). A server's error is said; nothing is shown.
 * - **The provider's events** go back to the server that gave the item
 *   (`inlineEvent`): shown (`handleItemDidShow`) and partly accepted
 *   (`handlePartialAccept`, with Monaco's accepted length, counted from the
 *   start of the item's text). A whole accept runs the item's `command` in
 *   its server (`workspace/executeCommand`).
 * - **The port** (`windowInline`): `shown()` is Monaco's ghost text state
 *   of the primary cursor; `accept` is its model's `accept`,
 *   `acceptNextWord` or `acceptNextLine`, which edit at once, inside the
 *   key's engine call, and answers what it typed (the change read from the
 *   model) for the insert log; `cycle` is `next`/`previous` (asking when
 *   nothing is shown); `dismiss` is `stop`, which cancels the request on
 *   its way; `request` is a trigger from typing.
 */

import type { ServerFailures } from "./serverFailures";
import type {
  AcceptedItem,
  InlineItem,
  InlineSuggestions,
  LanguageFeatures,
} from "../core/languageFeatures";
import { inlineInternals, monaco } from "../monaco/load";

/** How long Monaco waits after the last request from typing (the design's 75 ms). */
export const DEBOUNCE_MS = 75;

/** What the provider keeps of each item it gave Monaco: whose it is. */
interface Given {
  readonly item: InlineItem;
  readonly model: monaco.editor.ITextModel;
}

/** What happened to an item, for its server (`PageHosts.inlineEvent`). */
export type InlineEvent =
  | { readonly kind: "shown" }
  | { readonly kind: "partiallyAccepted"; readonly acceptedLength: number };

export interface InlineOptions {
  /** The language servers of the buffer `model` is (none: it offers nothing). */
  features(model: monaco.editor.ITextModel): LanguageFeatures | undefined;
  /** The buffer's `editor.indent_width` and `editor.insert_spaces`, for the server's formatting options. */
  indent(model: monaco.editor.ITextModel): {
    readonly tabSize: number;
    readonly insertSpaces: boolean;
  };
  /** Tell `item`'s server what happened to it. */
  event(
    model: monaco.editor.ITextModel,
    item: InlineItem,
    event: InlineEvent,
  ): void;
  failures: ServerFailures;
}

/** Monaco's item for each of ours, and back. */
const given = new WeakMap<monaco.languages.InlineCompletion, Given>();

/** Whether the next request of `model` is a person's ask (`<M-]>`) rather than typing. */
const invoked = new WeakMap<monaco.editor.ITextModel, boolean>();

/** The page's one inline completions provider. */
export function registerInline(options: InlineOptions): monaco.IDisposable {
  return monaco.languages.registerInlineCompletionsProvider("*", {
    debounceDelayMs: DEBOUNCE_MS,
    provideInlineCompletions: async (model, position, context, token) => {
      const features = options.features(model);
      if (!features?.provides("inlineCompletion")) return { items: [] };
      const pending = features.request("inlineCompletion", {
        pos: { lineNumber: position.lineNumber, column: position.column },
        invoked:
          context.triggerKind ===
            monaco.languages.InlineCompletionTriggerKind.Explicit ||
          invoked.get(model) === true,
        ...options.indent(model),
      });
      invoked.delete(model);
      const cancelled = token.onCancellationRequested(() => {
        pending.cancel();
      });
      try {
        const answer = await pending.settled;
        options.failures.answered(pending.server, "inlineCompletion");
        const items = answer.items.map((item) => {
          const one: monaco.languages.InlineCompletion = {
            insertText: item.insertText,
            range: item.range ?? {
              startLineNumber: position.lineNumber,
              startColumn: position.column,
              endLineNumber: position.lineNumber,
              endColumn: position.column,
            },
          };
          given.set(one, { item, model });
          return one;
        });
        return { items };
      } catch (error) {
        if (!token.isCancellationRequested)
          options.failures.failed(pending.server, "inlineCompletion", error);
        return { items: [] };
      } finally {
        cancelled.dispose();
      }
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

/**
 * One window's ghost text over its editor's inline completions. `run`
 * runs an accepted item's command in its server.
 */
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
