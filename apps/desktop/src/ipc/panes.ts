/**
 * What a Workspace's terminal page says to main about its layout of panes
 * (`shell/pane/PaneApp.tsx`): that it is on screen, at what size, and what
 * the person's pointer does on its tabs, panes and borders.
 */

import type { SplitId, WorkspaceId } from "../model/ids.js";
import type { LayoutArea } from "../model/layoutPlaces.js";
import { call, family, push } from "./calls.js";
import {
	finite,
	listOf,
	record,
	split,
	such,
	type Take,
	takes,
	text,
	whole,
	workspace,
} from "./takes.js";

/** Measured by the page, so nothing of it is left out. */
export type PaneAreaWire = Required<LayoutArea>;

const size = such(finite, (given) => given > 0, "a size");
const area: Take<PaneAreaWire> = record({
	cols: whole,
	rows: whole,
	least: record({ cols: whole }),
	cell: record({ width: size, height: size }),
});

/** What refused it: the screen lock, or the pane the key was for. */
export type KeyRefusedAt = "lock" | "pane";

export const PANE_CALLS = family("panes", {
	/**
	 * The Workspace's terminal page is on screen, its area this many cells
	 * (`main/pane/treeLayout.ts`, `shown`). A failure rejects, and the page
	 * hands it to main.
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
	/** `sizes` in pixels (`model/layoutTree.ts`, `divide`). A failure rejects. */
	paneDivide: call<
		(
			workspaceId: WorkspaceId,
			splitId: SplitId,
			sizes: readonly number[],
		) => void
	>({
		afterSaid: true,
		heard: takes(
			["workspaceId", workspace],
			["splitId", split],
			["sizes", listOf(finite)],
		),
	}),
});
