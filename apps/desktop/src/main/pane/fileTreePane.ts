/**
 * `toggle_file_tree` (`<D-b>` in the Editor): the Workspace's file tree as a pane at
 * the left edge of the tab on screen, full height, with the keyboard;
 * away when that tab shows it. The tab may hold anything (terminals
 * alone): the tree is a window of the Workspace's Editor on its `files`
 * buffer, placed by the tree like any pane, its width its pane's: fixed
 * (`layoutTree.ts` `PaneFixed`, by `edgeSplit`), so other panes coming
 * and going leave it as it is.
 */

import type { EditorWindowWire } from "../../ipc/contract.js";
import type { PaneWhat } from "./ports.js";
import type { TreeLayout } from "./treeLayout.js";

/** How wide a file tree's pane is when it is first shown, in cells. */
const FILE_TREE_COLUMNS = 30;

/**
 * Show the file tree in the tab on screen, or take it away. `"first"`:
 * nothing was laid out, so the tree is the Workspace's first pane (the
 * caller shows the Workspace's page).
 */
export async function toggleFileTreePane(
	layout: TreeLayout,
	workspaceId: Parameters<TreeLayout["list"]>[0],
	windows: readonly EditorWindowWire[],
): Promise<"first" | "shown" | "closed"> {
	const what: PaneWhat = {
		kind: "new",
		of: "editor",
		editor: { buffer: "files" },
	};
	// It arranges panes: the tree as known, no reading of the pages first
	// (`PaneLayout.known`).
	const panes = (
		layout.known(workspaceId) ??
		(await layout.list(workspaceId)) ??
		[]
	).filter((one) => one.tabActive);
	const from = panes.find((one) => one.active) ?? panes[0];
	if (from === undefined) {
		await layout.newTab(workspaceId, { focus: true, what });
		return "first";
	}
	const trees = new Set(
		windows.filter((one) => one.files === true).map((one) => one.id),
	);
	const shown = panes.filter(
		(one) => one.of === "editor" && trees.has(one.page),
	);
	if (shown.length > 0) {
		await layout.close(
			workspaceId,
			shown.map((one) => one.id),
			false,
		);
		return "closed";
	}
	await layout.split(workspaceId, from.id, "left", {
		focus: true,
		what,
		edge: { cells: FILE_TREE_COLUMNS },
	});
	return "shown";
}
