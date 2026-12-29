import type { PageEffect } from "./model";

/** A list's or a table's row activated, by its key or a double click. */
export const activation = (node: string, row: string): PageEffect => ({
  type: "action",
  name: "activate",
  item: { node, row },
});
