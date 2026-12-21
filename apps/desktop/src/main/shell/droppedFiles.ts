/**
 * Files from the OS dropped on an Agent's page (`docs/page-drops.md`,
 * `ShellBridge.placeDroppedFiles`): the person chooses in the quick pick how
 * they go in, and a copy is made here.
 *
 * - **そのままのパスを挿入**: their paths, as they are, typed into the
 *   Agent's input by the page.
 * - **ワークツリーにコピーして挿入**: each copied into the Workspace's folder,
 *   under `DROPPED_FILES` (the file tree's own copy, `EditorHost.copyDropped`:
 *   a free name when the name is taken, never over a file), and the copies'
 *   paths typed in. A Workspace on another machine has no road for this
 *   Mac's files, and words about no open Workspace (a task's composer on
 *   the Orchestrator's page, its task's Workspace closed) have nowhere to
 *   copy to: the row is there, unavailable, saying why.
 * - **画像として添付** (when the input attaches pictures and every file is
 *   one): attached as the message's, as a paste of them is.
 */

import type {
	DropPlacementWire,
	EditorTreeDoneWire,
	QuickPickRequestWire,
} from "../../ipc/contract.js";
import type { WorkspaceLocationWire } from "../../ipc/appShell.js";
import { DROPPED_FILES, droppedElsewhere } from "../../model/droppedPaths.js";

export interface DroppedFilesPorts {
	/** The quick pick: the row's index, or -1 when cancelled. */
	ask(request: QuickPickRequestWire): Promise<number | string>;
	/** Where the Workspace's folder is; undefined when it is no longer open. */
	location(workspaceId: string): WorkspaceLocationWire | undefined;
	copy(
		workspaceId: string,
		paths: readonly string[],
	): Promise<EditorTreeDoneWire>;
}

type Way = "as-is" | "copy" | "attach";

/** Why the copy cannot be made for words about no open Workspace. */
export const NO_WORKSPACE =
	"このタスクのワークスペースがこの Mac で開いていないので、コピーする先がありません。ワークスペースを開いてからもう一度ドロップするか、そのままのパスを挿入してください";

/** How the dropped files go in, as the person chose; the copy made for `copy`. */
export async function placeDroppedFiles(
	ports: DroppedFilesPorts,
	/** None: the words are about no Workspace open on this Mac (a task with none). */
	workspaceId: string | undefined,
	paths: readonly string[],
	canAttach: boolean,
): Promise<DropPlacementWire> {
	if (!Array.isArray(paths) || !paths.every((one) => typeof one === "string"))
		throw new Error("the dropped files are not a list of paths");
	if (paths.length === 0) throw new Error("nothing was dropped");
	const location =
		workspaceId === undefined ? undefined : ports.location(workspaceId);
	if (workspaceId !== undefined && location === undefined)
		throw new Error(`the workspace ${workspaceId} is no longer open`);
	const ways: readonly {
		readonly way: Way;
		readonly label: string;
		readonly english: string;
		readonly detail?: string;
		readonly unavailable?: string;
	}[] = [
		{
			way: "as-is",
			label: "そのままのパスを挿入",
			english: "Insert the paths as they are",
		},
		{
			way: "copy",
			label: "ワークツリーにコピーして挿入",
			english: "Copy into the worktree and insert",
			detail: `${DROPPED_FILES}/ にコピーします (同じ名前があれば別の名前で)`,
			...(location === undefined
				? { unavailable: NO_WORKSPACE }
				: location.kind === "local"
					? {}
					: { unavailable: droppedElsewhere(location.host) }),
		},
		...(canAttach
			? [
					{
						way: "attach" as const,
						label: "画像として添付",
						english: "Attach as pictures",
					},
				]
			: []),
	];
	const chosen = await ports.ask({
		title: "ドロップしたファイル",
		question:
			paths.length === 1
				? `${baseName(paths[0] ?? "")} をどう入れますか？`
				: `${String(paths.length)} 個のファイルをどう入れますか？`,
		rows: ways.map(({ label, english, detail, unavailable }) => ({
			label,
			english,
			...(detail === undefined ? {} : { detail }),
			...(unavailable === undefined ? {} : { unavailable }),
		})),
	});
	const way = typeof chosen === "number" ? ways[chosen]?.way : undefined;
	switch (way) {
		case undefined:
			return { kind: "cancelled" };
		case "as-is":
			return { kind: "as-is" };
		case "attach":
			return { kind: "attach" };
		case "copy":
			if (workspaceId === undefined) throw new Error(NO_WORKSPACE);
			return { kind: "copied", ...(await ports.copy(workspaceId, paths)) };
	}
}

function baseName(path: string): string {
	return path.replace(/\/+$/u, "").split("/").pop() ?? path;
}
