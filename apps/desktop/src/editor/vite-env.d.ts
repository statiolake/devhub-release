// The Editor is a Vite bundle: `?worker` imports (Monaco's editor worker) and
// `import.meta.glob` (the registries, `docs/editor.md` "The code").
/// <reference types="vite/client" />

// The few Monaco internals `monaco/viewFolding.ts` reads, which ship no
// types (`monaco/load.ts` is the one file that imports them).
declare module "monaco-editor/editor/contrib/folding/browser/indentRangeProvider.js" {
  export function computeRanges(
    model: unknown,
    offSide: boolean,
    markers: unknown,
  ): unknown;
}
declare module "monaco-editor/editor/standalone/browser/standaloneServices.js" {
  export const StandaloneServices: {
    get(id: unknown): unknown;
    initialize(overrides: Readonly<Record<string, unknown>>): unknown;
  };
}
declare module "monaco-editor/platform/layout/browser/layoutService.js" {
  export const ILayoutService: unknown;
}
declare module "monaco-editor/platform/contextview/browser/contextView.js" {
  export const IContextViewService: unknown;
}
declare module "monaco-editor/platform/contextview/browser/contextViewService.js" {
  export const ContextViewService: new (layoutService: unknown) => unknown;
}
declare module "monaco-editor/platform/instantiation/common/descriptors.js" {
  export class SyncDescriptor {
    constructor(ctor: new (...args: never[]) => unknown);
  }
}
declare module "monaco-editor/editor/common/languages/languageConfigurationRegistry.js" {
  export const ILanguageConfigurationService: unknown;
}
declare module "monaco-editor/editor/contrib/suggest/browser/suggestController.js" {
  export const SuggestController: { get(editor: unknown): unknown };
}
declare module "monaco-editor/editor/contrib/suggest/browser/suggestWidget.js" {
  export const SuggestWidget: {
    LOADING_MESSAGE: string;
    NO_SUGGESTIONS_MESSAGE: string;
  };
}
declare module "monaco-editor/base/common/codicons.js" {}
declare module "monaco-editor/base/common/codiconsUtil.js" {
  /** Every codicon's character, by its name. */
  export function getCodiconFontCharacters(): Readonly<
    Record<string, number | undefined>
  >;
}
declare module "monaco-editor/base/common/errors.js" {
  export function isCancellationError(error: unknown): boolean;
}
declare module "monaco-editor/editor/contrib/inlineCompletions/browser/controller/inlineCompletionsController.js" {
  export const InlineCompletionsController: { get(editor: unknown): unknown };
}
declare module "monaco-editor/languages/definitions/hcl/hcl.js" {
  import type * as monaco from "monaco-editor/editor/editor.api.js";
  export const conf: monaco.languages.LanguageConfiguration;
  export const language: monaco.languages.IMonarchLanguage;
}
