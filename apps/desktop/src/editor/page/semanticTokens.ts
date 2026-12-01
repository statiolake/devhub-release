/**
 * Semantic tokens (LS12, `docs/editor-extensions.md` "As built (LS12)"): the
 * page's one full-document provider, for every language, over the buffer's
 * language servers. The legend is DevHub's fixed one (the host re-encodes
 * each server's tokens into it: `SEMANTIC_TOKEN_TYPES`); the colours are the
 * theme's rules for the types and modifiers (`model/themes/monacoTheme.ts`
 * `SEMANTIC_SCOPES`), which Monaco matches as `type.modifier`.
 *
 * - Monaco asks again after each edit (its own debounce) and the servers'
 *   answer follows the text the host has, in order. Keys are never held.
 * - A buffer no server provides tokens for, or Monaco's large-file mode
 *   (`features` answers none for it), gets none: the Monarch colours stay.
 * - `refresh` says Monaco must ask again where the servers' providing
 *   changed (a server started, or registered tokens late).
 * - A server's error is said once per buffer and message
 *   (`E: <server>: <message>`): a server that is busy answers the same
 *   error at every edit.
 */

import type { LanguageFeatures } from "../core/languageFeatures";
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
  const registration = monaco.languages.registerDocumentSemanticTokensProvider(
    "*",
    {
      onDidChange: changed.event,
      getLegend: () => ({
        tokenTypes: [...SEMANTIC_TOKEN_TYPES],
        tokenModifiers: [...SEMANTIC_TOKEN_MODIFIERS],
      }),
      provideDocumentSemanticTokens: async (model, _lastResultId, token) => {
        const features = options.features(model);
        if (!features?.provides("semanticTokens")) return null;
        const pending = features.request("semanticTokens", {});
        const cancelled = token.onCancellationRequested(() => {
          pending.cancel();
        });
        try {
          const answer = await pending.settled;
          said.delete(model);
          return { data: Uint32Array.from(answer.data) };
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
      },
      releaseDocumentSemanticTokens: () => undefined,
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
      changed.dispose();
    },
  };
}
