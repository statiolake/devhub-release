/**
 * The context menus of the tree (`docs/design-language.md`, "Menu"): a tab's,
 * a pane handle's and a terminal's. Each item is one of DevHub's lines, the
 * one its key runs, under the name the key help gives it (`paneLineTitle`),
 * so the pointer and the keys cannot do different things; the rest are
 * DevHub's commands, named as their controls are (`commandLabel`). A line acts
 * on the pane with the keys: they are given to the pane pressed first.
 */

import { type PaneId, type WorkspaceId } from "../../model/ids";
import type { PaneBridge } from "../../ipc/contract";
import { commandLabel } from "../../model/commands";
import { paneKeyWords, paneLineTitle } from "../../model/paneCommands";
import type { RowMenuItem } from "../components/sidebar/rowMenu";

const REOPEN = "reopen_closed";

export interface PaneMenuPorts {
  /** Run `pane` lines one after another; what fails is said, and ends them. */
  readonly act: (...lines: readonly (readonly string[])[]) => Promise<void>;
  /** Run one of DevHub's commands by its name. */
  readonly command: (name: string) => void;
}

export function paneActs(
  bridge: Pick<PaneBridge, "paneAct">,
  workspaceId: WorkspaceId,
  reportFailure: (failure: unknown) => void,
): PaneMenuPorts["act"] {
  return async (...lines) => {
    try {
      for (const words of lines) await bridge.paneAct(workspaceId, words);
    } catch (failure: unknown) {
      reportFailure(failure);
    }
  };
}

/** The item of the default key `key` after the prefix, on `pane`. */
function keyItem(
  ports: PaneMenuPorts,
  paneId: PaneId,
  key: string,
  more: Partial<RowMenuItem> = {},
): RowMenuItem {
  const words = paneKeyWords(key);
  return {
    id: `pane-${key}`,
    label: paneLineTitle(words) ?? words.join(" "),
    ...more,
    run: () => ports.act(["focus", paneId], words),
  };
}

/** The line that closes the tab whose pane with the keys is `pane`, shown or not. */
export const closeTabWords = (paneId: PaneId): readonly string[] =>
  paneKeyWords("X").map((word) => (word === "focused" ? paneId : word));

export function paneMenu(
  ports: PaneMenuPorts,
  paneId: PaneId,
  facts: { readonly locked: boolean; readonly alone: boolean },
): RowMenuItem[] {
  if (facts.locked) return facts.alone ? [] : [keyItem(ports, paneId, "z")];
  return [
    keyItem(ports, paneId, "v"),
    keyItem(ports, paneId, "s"),
    ...(facts.alone
      ? []
      : [
          keyItem(ports, paneId, "z", { separatorBefore: true }),
          keyItem(ports, paneId, "T"),
        ]),
    {
      id: "pane-close",
      label: commandLabel("close_selection"),
      separatorBefore: true,
      // What the command does with the keys in this pane.
      run: () => ports.act(["close", paneId, "--top"]),
    },
  ];
}

/** `pane`: the tab's pane with the keys. */
export function tabMenu(
  ports: PaneMenuPorts,
  paneId: PaneId,
  facts: {
    readonly locked: boolean;
    readonly first: boolean;
    readonly last: boolean;
  },
): RowMenuItem[] {
  return [
    {
      id: "tab-rename",
      label: commandLabel("rename_selection"),
      run: async () => {
        await ports.act(["focus", paneId]);
        ports.command("rename_selection");
      },
    },
    ...(facts.locked
      ? []
      : [
          keyItem(ports, paneId, "C", { separatorBefore: true }),
          keyItem(ports, paneId, "v"),
          keyItem(ports, paneId, "s"),
          keyItem(ports, paneId, "P", {
            separatorBefore: true,
            ...(facts.first ? { enabled: false } : {}),
          }),
          keyItem(ports, paneId, "N", facts.last ? { enabled: false } : {}),
        ]),
    {
      id: "tab-reopen",
      label: commandLabel(REOPEN),
      separatorBefore: true,
      run: () => {
        ports.command(REOPEN);
      },
    },
    ...(facts.locked
      ? []
      : [
          {
            ...keyItem(ports, paneId, "X"),
            run: () => ports.act(closeTabWords(paneId)),
          },
        ]),
  ];
}
