/**
 * `@devhub/api/std/pages`: models for the page's components
 * (`docs/editor-extensions.md`, "The standard library"). Each keeps what a
 * part would otherwise keep by hand (collapse, focus, sort, values) and
 * `render`s a `PageNode` of `devhub.d.ts`; it uses no Node and no DOM, so
 * every role may. The models are plain objects: the part calls `set` with
 * its data, passes `onAction`'s item to `apply`, and renders the result.
 *
 * - `listModel`: sections and rows; collapse and the focused row kept.
 * - `treeModel`: files by path as a tree (single-child folders folded to
 *   one row, `src/main`) or as paths.
 * - `tableModel`: columns, rows, sort.
 * - `formModel`: fields, validation, dirty state.
 */

export * from "./list.js";
export * from "./tree.js";
export * from "./table.js";
export * from "./form.js";
export { FocusKeeper } from "./rows.js";
