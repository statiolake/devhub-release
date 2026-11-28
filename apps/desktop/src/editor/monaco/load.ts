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
 * The languages are Monarch grammars only: tokenisation and a language
 * configuration, each loaded lazily the first time a model of that language
 * exists. No language service (`monaco-editor/language/*`, with workers of
 * their own) is loaded; language features come later, through LSP.
 */

import * as monaco from "monaco-editor/editor/editor.api.js";
import EditorWorker from "monaco-editor/editor/editor.worker.js?worker";
import "monaco-editor/features/folding/register.js";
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

/**
 * What `viewFolding.ts` needs of Monaco's folding internals: its indentation
 * range computation, and the language configuration it reads folding rules from.
 */
export const foldingInternals = {
  computeRanges,
  languageConfiguration: () =>
    StandaloneServices.get(ILanguageConfigurationService),
};

export { monaco };
