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
  export const StandaloneServices: { get(id: unknown): unknown };
}
declare module "monaco-editor/editor/common/languages/languageConfigurationRegistry.js" {
  export const ILanguageConfigurationService: unknown;
}
declare module "monaco-editor/editor/contrib/suggest/browser/suggestController.js" {
  export const SuggestController: { get(editor: unknown): unknown };
}
