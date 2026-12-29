/**
 * What a Workspace's terminal page says to main about its layout of panes
 * (`shell/pane/PaneApp.tsx`): that it is on screen, at what size, and what
 * the person's pointer does on its tabs, panes and borders.
 */

import type { WorkspaceId } from "../model/ids.js";
import type { LayoutArea } from "../model/layoutPlaces.js";
import { call, family, push } from "./calls.js";
import {
	finite,
	listOf,
	record,
	such,
	type Take,
	takes,
	text,
	whole,
	workspace,
} from "./takes.js";

/** An area as its page says it: measured, so nothing of it is left out. */
export type PaneAreaWire = Required<LayoutArea>;

const size = such(finite, (given) => given > 0, "a size");
const area: Take<PaneAreaWire> = record({
	cols: whole,
	rows: whole,
	least: record({ cols: whole }),
	cell: record({ width: size, height: size }),
});

/** What refused a key that was pressed: the screen lock, or the pane it was for. */
export type KeyRefusedAt = "lock" | "pane";

export const PANE_CALLS = family("panes", {
	/**
	 * The Workspace's terminal page is on screen, its area this many cells
	 * (`main/pane/treeLayout.ts`, `shown`): its terminal starts if it has
	 * none. A failure rejects, and the page hands it to main.
	 */
	paneShown: call<(workspaceId: WorkspaceId, area: PaneAreaWire) => void>({
		heard: takes(["workspaceId", workspace], ["area", area]),
	}),
	/**
	 * The person's pointer on the Workspace's layout — a tab chosen, moved
	 * or made, a pane clicked: `pane` words (`model/paneCommands.ts`), run
	 * as the person's, as a binding's or the `:` line's are. A failure
	 * rejects.
	 */
	paneAct: call<(workspaceId: WorkspaceId, words: readonly string[]) => void>({
		heard: takes(["workspaceId", workspace], ["words", listOf(text)]),
	}),
	/**
	 * A key or a press asked for what is refused, and the mark that shows why
	 * answers, emphasised for a moment: a locked tab's lock, or, where there
	 * is nothing for it, the edge of the pane with the keys.
	 */
	onKeyRefused: push<KeyRefusedAt>(),
	/**
	 * A border dragged: the split at `path` of tab `tab` (0-based) shared out
	 * as `sizes`, each child's pixels (`model/layoutTree.ts`, `divide`). A
	 * failure rejects.
	 */
	paneDivide: call<
		(
			workspaceId: WorkspaceId,
			tab: number,
			path: readonly number[],
			sizes: readonly number[],
		) => void
	>({
		afterSaid: true,
		heard: takes(
			["workspaceId", workspace],
			["tab", whole],
			["path", listOf(whole)],
			["sizes", listOf(finite)],
		),
	}),
});
