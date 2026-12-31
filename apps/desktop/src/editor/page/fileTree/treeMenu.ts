import type { ExtensionKey } from "../../../model/extensionKey";
import { setApart } from "../../../ipc/contextMenu";
import type { ContextMenuItem } from "../../../ipc/contextMenu";
import { fileTreeEntryHolds } from "../../../model/extensions/manifest";
import type { FileTreeCommandsWire } from "../../../ipc/extensionCommands";
import {
  FILE_TREE_COMMANDS,
  type FileTreeCommandId,
} from "../../../model/fileTreeCommands";
import { menuLabel } from "../menuKeys";
import { placeSequences } from "../personKeymap";

export interface TreeMenuItem {
  readonly item: ContextMenuItem;
  readonly act:
    | { readonly kind: "command"; readonly id: FileTreeCommandId }
    | {
        readonly kind: "entry";
        readonly repository: ExtensionKey;
        readonly entry: string;
      };
}

export function treeMenuItems(
  offered: readonly FileTreeCommandsWire[],
  folder: boolean,
  applies: (id: FileTreeCommandId) => boolean,
): readonly TreeMenuItem[] {
  const extensions = offered.flatMap(({ repository, entries }) =>
    entries
      .filter((entry) => fileTreeEntryHolds(entry, folder))
      .map((entry) => ({ repository, entry })),
  );
  const labels = setApart(
    extensions.map(({ repository, entry }) => ({
      id: `${repository} ${entry.id}`,
      label: entry.title,
    })),
  );
  const items = FILE_TREE_COMMANDS.map(
    ({ id, title, group }, i): TreeMenuItem => {
      const before = FILE_TREE_COMMANDS[i - 1];
      return {
        item: {
          id,
          ...menuLabel(title, placeSequences("files", id)),
          ...(before !== undefined && before.group !== group
            ? { separatorBefore: true as const }
            : {}),
          ...(applies(id) ? {} : { enabled: false as const }),
        },
        act: { kind: "command", id },
      };
    },
  );
  return [
    ...items,
    ...extensions.map(
      ({ repository, entry }, i): TreeMenuItem => ({
        item: labels[i]!,
        act: { kind: "entry", repository, entry: entry.id },
      }),
    ),
  ];
}
