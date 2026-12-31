/**
 * Semantic tokens for Monaco (`docs/language-servers.md` "Semantic tokens"),
 * over the buffer's language servers: one full-document provider and one range
 * provider, for every language.
 *
 * Monaco asks again after each edit (its own debounce), and stops asking for
 * the range once a buffer's tokens are complete. No key is held for an answer.
 */

import { askServers, type ServersAsked } from "./serverFailures";
import {
  SEMANTIC_TOKEN_MODIFIERS,
  SEMANTIC_TOKEN_TYPES,
} from "../../model/semanticTokenNames";
import { monaco } from "../monaco/load";
import { plainRange } from "../monaco/buffer";

export interface SemanticTokensProvider extends monaco.IDisposable {
  /**
   * For the models whose servers now provide tokens, or no longer do (a server
   * started, or registered them late).
   */
  refresh(): void;
}

export function registerSemanticTokens(
  options: ServersAsked,
): SemanticTokensProvider {
  const changed = new monaco.Emitter<void>();
  const provided = new WeakMap<monaco.editor.ITextModel, boolean>();
  const legend = (): monaco.languages.SemanticTokensLegend => ({
    tokenTypes: [...SEMANTIC_TOKEN_TYPES],
    tokenModifiers: [...SEMANTIC_TOKEN_MODIFIERS],
  });
  const registration = monaco.languages.registerDocumentSemanticTokensProvider(
    "*",
    {
      onDidChange: changed.event,
      getLegend: legend,
      provideDocumentSemanticTokens: async (model, lastResultId, token) => {
        const answer = await askServers(
          options,
          model,
          "semanticTokens",
          lastResultId === null ? {} : { previousResultId: lastResultId },
          token,
        );
        if (answer === null) return null;
        if (answer.kind === "delta")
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
  const range = monaco.languages.registerDocumentRangeSemanticTokensProvider(
    "*",
    {
      onDidChange: changed.event,
      getLegend: legend,
      provideDocumentRangeSemanticTokens: async (model, viewport, token) => {
        const answer = await askServers(
          options,
          model,
          "semanticTokensRange",
          {
            range: plainRange(viewport),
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
