/**
 * `@devhub/api/std/pages`: models for the page's components
 * (`docs/extensions.md`, "The standard library"): `listModel`, `treeModel`,
 * `tableModel` and `formModel`. Each keeps what a part would otherwise keep by
 * hand (collapse, focus, sort, values) and `render`s a `PageNode` of
 * `devhub.d.ts`; it uses no Node and no DOM, so every role may. The models are
 * plain objects: the part calls `set` with its data, passes `onAction`'s item
 * to `apply`, and renders the result.
 */

export * from "./list.js";
export * from "./tree.js";
export * from "./table.js";
export * from "./form.js";
export { FocusKeeper } from "./rows.js";
