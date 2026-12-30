import type { ActionItem } from "../../../../../../packages/extension-api/devhub";
import type { PageEffect } from "./model";

export const actionOf = (name: string, item: ActionItem): PageEffect => ({
  type: "action",
  name,
  item,
});

export const activation = (node: string, row: string): PageEffect =>
  actionOf("activate", { node, row });
