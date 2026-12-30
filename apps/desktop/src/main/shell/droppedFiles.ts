/**
 * Files from the OS dropped on an Agent's page (`docs/page-drops.md`): the
 * person chooses in the quick pick how they go in, and a copy is made here
 * (`EditorHost.copyDropped`).
 *
 * Where a copy cannot be made its row is there, unavailable, saying why: a
 * Workspace on another machine has no road for this Mac's files, and words
 * about no open Workspace (a task's composer on the Orchestrator's page, its
 * task's Workspace closed) have nowhere to copy to.
 */

import type { WorkspaceId } from "../../model/ids.js";
import type { WorkspaceLocation } from "../../model/location.js";
import type { DropPlacementWire } from "../../ipc/pageDrops.js";
import { DROPPED_FILES, droppedElsewhere } from "../../model/droppedPaths.js";
import {
	type Questions,
	wordOf,
	type QuestionRow,
} from "../questions/questions.js";
import { Refusal } from "../../model/refusal.js";
import { WorkspaceNotOpen } from "../../model/notOpen.js";
import { baseName } from "../../model/pathNames.js";
import type { EditorHost } from "../editorHost/editorHost.js";

export interface DroppedFilesPorts {
	readonly questions: Pick<Questions, "act" | "ask">;
	/** Where the Workspace's folder is; undefined when it is no longer open. */
	location(workspaceId: WorkspaceId): WorkspaceLocation | undefined;
	readonly copy: EditorHost["copyDropped"];
}

type Way = "as-is" | "copy" | "attach";

export const NO_WORKSPACE =
	"このタスクのワークスペースがこのマシンで開いていないので、コピーする先がありません。ワークスペースを開いてからもう一度ドロップするか、そのままのパスを挿入してください";

export async function placeDroppedFiles(
	ports: DroppedFilesPorts,
	/** None: the words are about no Workspace open on this Mac (a task with none). */
	workspaceId: WorkspaceId | undefined,
	paths: readonly string[],
	canAttach: boolean,
): Promise<DropPlacementWire> {
	const act = ports.questions.act();
	if (paths.length === 0) throw new Error("nothing was dropped");
	const location =
		workspaceId === undefined ? undefined : ports.location(workspaceId);
	if (workspaceId !== undefined && location === undefined)
		throw new WorkspaceNotOpen(workspaceId);
	const ways: readonly (QuestionRow<Way> & { readonly english: string })[] = [
		{
			word: "as-is",
			label: "そのままのパスを挿入",
			english: "Insert the paths as they are",
		},
		{
			word: "copy",
			label: "ワークツリーにコピーして挿入",
			english: "Copy into the worktree and insert",
			detail: `${DROPPED_FILES}/ にコピーします（同じ名前があれば別の名前で）`,
			...(location === undefined
				? { unavailable: NO_WORKSPACE }
				: location.kind === "local"
					? {}
					: { unavailable: droppedElsewhere(location.host) }),
		},
		...(canAttach
			? [
					{
						word: "attach" as const,
						label: "画像として添付",
						english: "Attach as pictures",
					},
				]
			: []),
	];
	const answer = await ports.questions.ask({
		act,
		title: "ドロップしたファイル",
		question:
			paths.length === 1
				? `${baseName(paths[0] ?? "")} をどう入れますか？`
				: `${String(paths.length)} 個のファイルをどう入れますか？`,
		rows: ways,
	});
	switch (wordOf(answer)) {
		case undefined:
			return { kind: "cancelled" };
		case "as-is":
			return { kind: "as-is" };
		case "attach":
			return { kind: "attach" };
		case "copy":
			if (workspaceId === undefined) throw new Refusal(NO_WORKSPACE);
			return { kind: "copied", ...(await ports.copy(workspaceId, paths)) };
	}
}
