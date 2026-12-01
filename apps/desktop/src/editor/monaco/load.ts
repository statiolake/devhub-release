/**
 * Monaco, as the Editor page loads it: the one module that imports
 * `monaco-editor` itself (`docs/editor.md` "Bundling").
 *
 * `editor/editor.api.js` is the editor and its text model with **no feature
 * contributions**. In 0.58 every feature that brings keys, widgets or menus —
 * find, the command palette, suggest, hover, the context menu, multi-cursor's
 * keybindings, the read-only message, folding — is a module of its own under
 * `monaco-editor/features/<name>/register.js`, loaded only by importing it.
 * The Editor imports none of them unless a task needs one, and then it is
 * imported here and nowhere else, so this file is the whole list of what
 * Monaco brings beyond its core. Folding is loaded
 * (`F1d`): its keys are never bound (the capture listener takes every key and
 * `options.ts` hides its gutter), the engine drives it through `viewFolding.ts`.
 *
 * Phase 2's (XM, `docs/editor-extensions.md` "Completion: Monaco's widget,
 * spiked"), each driven only by `editor.trigger` commands, with `options.ts`
 * turning off everything they would start by themselves:
 *
 * - **suggest**: `suggestController.js` itself. 0.58's
 *   `features/suggest/register.js` loads only the suggest-as-inline-completions
 *   bridge, not the widget. Its controller's internals are read here alone
 *   (`suggestInternals`, LS10's menu).
 * - **inline completions** (ghost text, CP1). It imports `suggestController`
 *   as well (its suggest-widget adapter), and the snippet controller.
 * - **semantic tokens**: the full-document provider path
 *   (`documentSemanticTokens.js`), which `features/semanticTokens` leaves out
 *   (it loads the viewport range provider alone), and the viewport one.
 * - **markers** (`monaco.editor.setModelMarkers`) are the core's: their
 *   squiggles need no feature.
 *
 * The languages are Monarch grammars only: tokenisation and a language
 * configuration, each loaded lazily the first time a model of that language
 * exists. No language service (`monaco-editor/language/*`, with workers of
 * their own) is loaded; language features come later, through LSP.
 */

import * as monaco from "monaco-editor/editor/editor.api.js";
import EditorWorker from "monaco-editor/editor/editor.worker.js?worker";
import "monaco-editor/features/folding/register.js";
import { SuggestController } from "monaco-editor/editor/contrib/suggest/browser/suggestController.js";
import "monaco-editor/features/inlineCompletions/register.js";
import "monaco-editor/editor/contrib/semanticTokens/browser/documentSemanticTokens.js";
import "monaco-editor/features/semanticTokens/register.js";
import { computeRanges } from "monaco-editor/editor/contrib/folding/browser/indentRangeProvider.js";
import { StandaloneServices } from "monaco-editor/editor/standalone/browser/standaloneServices.js";
import { ILanguageConfigurationService } from "monaco-editor/editor/common/languages/languageConfigurationRegistry.js";
import "monaco-editor/languages/definitions/typescript/register.js";
import "monaco-editor/languages/definitions/javascript/register.js";
import "monaco-editor/languages/definitions/markdown/register.js";
import "monaco-editor/languages/definitions/css/register.js";
import "monaco-editor/languages/definitions/html/register.js";
import "monaco-editor/languages/definitions/python/register.js";
import "monaco-editor/languages/definitions/go/register.js";
import "monaco-editor/languages/definitions/rust/register.js";
import "monaco-editor/languages/definitions/shell/register.js";
import "monaco-editor/languages/definitions/yaml/register.js";

/** How many editor workers this page has started. */
let workersStarted = 0;

// The editor worker (diffs, and what a later feature computes off the page's
// thread), bundled by Vite and served from `devhub-app:` like the page, so the
// page's `worker-src 'self'` holds it.
self.MonacoEnvironment = {
  getWorker: () => {
    workersStarted += 1;
    return new EditorWorker();
  },
};

export function editorWorkersStarted(): number {
  return workersStarted;
}

/** What `viewFolding.ts` needs of Monaco's folding internals: its indentation range computation. */
export const foldingInternals = { computeRanges };

/**
 * The language configuration service, which `languageConfig.ts` alone
 * reads (folding rules, comment strings).
 */
export const languageInternals = {
  languageConfiguration: () =>
    StandaloneServices.get(ILanguageConfigurationService),
};

export { monaco };

/** One of the suggest widget's items, as its controller holds it. */
export interface SuggestItem {
  readonly completion: { readonly insertText: string };
}
/** The focused row: its item and its index in the list. */
export interface FocusedSuggestion {
  readonly item: SuggestItem;
  readonly index: number;
}

/** What `page/completion.ts` (and the probe) read of the suggest controller (not in `monaco.d.ts`). */
interface SuggestControllerInternals {
  readonly model: {
    readonly state: number;
    trigger(options: {
      readonly auto: boolean;
      readonly triggerCharacter?: string;
    }): void;
  };
  readonly widget: {
    readonly isInitialized: boolean;
    readonly value: {
      readonly _state: number;
      getFocusedItem(): FocusedSuggestion | undefined;
    };
  };
  getOverwriteInfo(
    item: SuggestItem,
    toggleMode: boolean,
  ): { readonly overwriteBefore: number; readonly overwriteAfter: number };
  _insertSuggestion(event: FocusedSuggestion | undefined, flags: number): void;
  cancelSuggestWidget(): void;
}

/** `InsertFlags.NoBeforeUndoStop | InsertFlags.NoAfterUndoStop` (`suggestController.js`). */
const NO_UNDO_STOPS = 1 | 2;

/**
 * The suggest widget of one editor (XM, LS10): whether it is open, its
 * focused item, and accepting that item without the command's undo stops.
 */
export interface SuggestInternals {
  /** Shown, or its request on the way (the model is not idle). */
  open(): boolean;
  /**
   * Ask the providers and show their items: the controller's model, as a
   * typed trigger character does (the command would refuse while it is
   * shown), the character given to the providers.
   */
  trigger(auto: boolean, triggerCharacter?: string): void;
  focused(): FocusedSuggestion | undefined;
  /** How many UTF-16 units before and after the cursor `item` replaces. */
  overwrite(item: SuggestItem): {
    readonly before: number;
    readonly after: number;
  };
  /** `acceptSelectedSuggestion` without its undo stops (one insert, one undo step). */
  insert(focused: FocusedSuggestion): void;
  /** Hide it and drop its request (`hideSuggestWidget`, which a request on the way would not reach). */
  cancel(): void;
}

export function suggestInternals(
  editor: monaco.editor.ICodeEditor,
): SuggestInternals {
  const controller = SuggestController.get(
    editor,
  ) as SuggestControllerInternals | null;
  if (!controller) throw new Error("monaco: no suggest controller");
  const widget = controller.widget;
  return {
    open: () =>
      controller.model.state !== 0 ||
      (widget.isInitialized && widget.value._state !== 0),
    trigger: (auto, triggerCharacter) => {
      controller.model.trigger({
        auto,
        ...(triggerCharacter === undefined ? {} : { triggerCharacter }),
      });
    },
    focused: () =>
      widget.isInitialized ? widget.value.getFocusedItem() : undefined,
    overwrite: (item) => {
      const info = controller.getOverwriteInfo(item, false);
      return { before: info.overwriteBefore, after: info.overwriteAfter };
    },
    insert: (focused) => {
      controller._insertSuggestion(focused, NO_UNDO_STOPS);
    },
    cancel: () => {
      controller.cancelSuggestWidget();
    },
  };
}
