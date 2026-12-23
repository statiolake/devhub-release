/**
 * The items of the file tree's right-click menu, with their keys.
 */

import type { ContextMenuItem } from "../../../ipc/contextMenu";
import { fileTreeEntryHolds } from "../../../model/extensions/manifest";
import type { FileTreeCommandsWire } from "../../../ipc/extensionCommands";
import {
  FILE_TREE_COMMANDS,
  type FileTreeCommandId,
} from "../../../model/fileTreeCommands";
import { menuLabel } from "../menuKeys";
import { placeBindings } from "../personKeymap";
import { pageCommandName } from "../../../model/pagePlaces";

/** The menu's items on a row: the commands `applies` says can act on it, then the extensions' entries for it. */
export function treeMenuItems(
  offered: readonly FileTreeCommandsWire[],
  folder: boolean,
  applies: (id: FileTreeCommandId) => boolean,
): readonly ContextMenuItem[] {
  const extensions = offered.flatMap((one) =>
    one.entries
      .filter((entry) => fileTreeEntryHolds(entry, folder))
      .map((entry) => ({
        id: `ext\u0000${one.repository}\u0000${entry.id}`,
        label: entry.title,
      })),
  );
  const groups: readonly (readonly FileTreeCommandId[])[] = [
    ["newFile", "newFolder"],
    ["cut", "copy", "paste", "duplicate"],
    ["rename", "trash"],
    ["copyPath", "copyRelativePath"],
    ["setRoot", "revealInFinder", "openInTerminal"],
  ];
  const bindings = placeBindings("files");
  const items: ContextMenuItem[] = groups.flatMap((group, g) =>
    group.map((id, i): ContextMenuItem => {
      const command = FILE_TREE_COMMANDS.find((one) => one.id === id);
      const name = pageCommandName("files", id);
      return {
        id,
        ...menuLabel(
          command?.title ?? id,
          bindings.filter((one) => one.command === name).map((one) => one.keys),
        ),
        ...(g > 0 && i === 0 ? { separatorBefore: true as const } : {}),
        ...(applies(id) ? {} : { enabled: false as const }),
      };
    }),
  );
  extensions.forEach((item, i) => {
    items.push(i === 0 ? { ...item, separatorBefore: true } : item);
  });
  return items;
}
