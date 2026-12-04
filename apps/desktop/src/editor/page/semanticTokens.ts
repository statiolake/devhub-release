/**
 * Semantic tokens (LS12, `docs/editor-extensions.md` "As built (LS12)"): the
 * page's one full-document provider, and its one range provider for the
 * viewport, for every language, over the buffer's language servers. The legend is DevHub's fixed one (the host re-encodes
 * each server's tokens into it: `SEMANTIC_TOKEN_TYPES`); the colours are the
 * theme's rules for the types and modifiers (`model/themes/monacoTheme.ts`
 * `SEMANTIC_SCOPES`), which Monaco matches as `type.modifier`.
 *
 * - Monaco asks again after each edit (its own debounce) and the servers'
 *   answer follows the text the host has, in order. Keys are never held.
 *   It names the `resultId` it holds, and the answer is the edits from it
 *   when the host still has it: what crosses after a keystroke is the
 *   tokens that moved, not the file's.
 * - The range provider answers the viewport while a buffer's tokens are
 *   not complete (a file just opened); Monaco stops asking it after.
 * - A buffer no server provides tokens for, or Monaco's large-file mode
 *   (`features` answers none for it), gets none: the Monarch colours stay.
 * - `refresh` says Monaco must ask again where the servers' providing
 *   changed (a server started, or registered tokens late).
 * - A server's error is said once per buffer and message
 *   (`E: <server>: <message>`): a server that is busy answers the same
 *   error at every edit.
 */

import type {
  Answer,
  LanguageFeatures,
  RequestAt,
} from "../core/languageFeatures";
import {
  SEMANTIC_TOKEN_MODIFIERS,
  SEMANTIC_TOKEN_TYPES,
} from "../../ipc/extensionHost";
import { monaco } from "../monaco/load";

export interface SemanticTokensProvider extends monaco.IDisposable {
  /** Ask again for the models whose servers now provide tokens, or no longer do. */
  refresh(): void;
}

export function registerSemanticTokens(options: {
  features(model: monaco.editor.ITextModel): LanguageFeatures | undefined;
  say(text: string): void;
}): SemanticTokensProvider {
  const changed = new monaco.Emitter<void>();
  const provided = new WeakMap<monaco.editor.ITextModel, boolean>();
  const said = new WeakMap<monaco.editor.ITextModel, string>();
  const legend = (): monaco.languages.SemanticTokensLegend => ({
    tokenTypes: [...SEMANTIC_TOKEN_TYPES],
    tokenModifiers: [...SEMANTIC_TOKEN_MODIFIERS],
  });
  /** Ask `feature`, cancelled with Monaco's token; a server's error said once. */
  async function ask<F extends "semanticTokens" | "semanticTokensRange">(
    model: monaco.editor.ITextModel,
    feature: F,
    at: RequestAt<F>,
    token: monaco.CancellationToken,
  ): Promise<Answer<F> | null> {
    const features = options.features(model);
    if (!features?.provides(feature)) return null;
    const pending = features.request(feature, at);
    const cancelled = token.onCancellationRequested(() => {
      pending.cancel();
    });
    try {
      const answer = await pending.settled;
      said.delete(model);
      return answer;
    } catch (error) {
      if (!token.isCancellationRequested) {
        const text = `E: ${pending.server}: ${error instanceof Error ? error.message : String(error)}`;
        if (said.get(model) !== text) {
          said.set(model, text);
          options.say(text);
        }
      }
      return null;
    } finally {
      cancelled.dispose();
    }
  }
  const registration = monaco.languages.registerDocumentSemanticTokensProvider(
    "*",
    {
      onDidChange: changed.event,
      getLegend: legend,
      // The resultId Monaco holds is named: the answer is then the edits
      // from it, a few integers after a keystroke (`semanticTokens.ts` in
      // the host), which Monaco applies to what it holds.
      provideDocumentSemanticTokens: async (model, lastResultId, token) => {
        const answer = await ask(
          model,
          "semanticTokens",
          lastResultId === null ? {} : { previousResultId: lastResultId },
          token,
        );
        if (answer === null) return null;
        if ("edits" in answer)
          return {
            resultId: answer.resultId,
            edits: answer.edits.map((edit) => ({
              start: edit.start,
              deleteCount: edit.deleteCount,
              data: Uint32Array.from(edit.data),
            })),
          };
        return {
          resultId: answer.resultId,
          data: Uint32Array.from(answer.data),
        };
      },
      // The host keeps one result per document and drops it on close.
      releaseDocumentSemanticTokens: () => undefined,
    },
  );
  // The viewport, while the whole is not there yet (a file just opened):
  // Monaco asks it only until the document's tokens are complete.
  const range = monaco.languages.registerDocumentRangeSemanticTokensProvider(
    "*",
    {
      onDidChange: changed.event,
      getLegend: legend,
      provideDocumentRangeSemanticTokens: async (model, viewport, token) => {
        const answer = await ask(
          model,
          "semanticTokensRange",
          {
            range: {
              startLineNumber: viewport.startLineNumber,
              startColumn: viewport.startColumn,
              endLineNumber: viewport.endLineNumber,
              endColumn: viewport.endColumn,
            },
          },
          token,
        );
        return answer === null ? null : { data: Uint32Array.from(answer.data) };
      },
    },
  );
  return {
    refresh() {
      let any = false;
      for (const model of monaco.editor.getModels()) {
        const now =
          options.features(model)?.provides("semanticTokens") ?? false;
        if (provided.get(model) !== now) {
          if (provided.has(model) || now) any = true;
          provided.set(model, now);
        }
      }
      if (any) changed.fire();
    },
    dispose() {
      registration.dispose();
      range.dispose();
      changed.dispose();
    },
  };
}
