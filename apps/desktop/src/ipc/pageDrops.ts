/** Files from the OS dropped on an Agent's page (`docs/page-drops.md`). */

import type { WorkspaceId } from "../model/ids.js";
import { call, family } from "./calls.js";
import type { EditorTreeDoneWire } from "./editorFiles.js";
import { flag, listOf, optional, takes, text, workspace } from "./takes.js";

/**
 * How files dropped on an Agent's page went in (`placeDroppedFiles`):
 * their paths as they are, copied into the Workspace's folder (each copy
 * made, with where it came from, and each that could not be, with why),
 * attached as pictures, or not at all (the question cancelled).
 */
export type DropPlacementWire =
	| { readonly kind: "as-is" }
	| { readonly kind: "attach" }
	| { readonly kind: "cancelled" }
	| ({ readonly kind: "copied" } & EditorTreeDoneWire);

export const PAGE_DROP_CALLS = family(
	"pageDrops",
	{
		/**
		 * The person chooses, in the quick pick, how the files go in — their
		 * paths as they are, copied into the Workspace's folder
		 * (`DROPPED_FILES`, each under a free name, never over a file; refused
		 * for a Workspace on another machine, with why), or, with `canAttach`,
		 * attached as pictures. Resolves to what was chosen and, for a copy,
		 * what it made. No Workspace (a task with none open on this Mac): the
		 * copy is offered unavailable, saying why.
		 */
		placeDroppedFiles: call<
			(
				workspaceId: WorkspaceId | undefined,
				paths: readonly string[],
				canAttach: boolean,
			) => DropPlacementWire
		>({
			heard: takes(
				["workspaceId", optional(workspace)],
				["paths", listOf(text)],
				["canAttach", flag],
			),
		}),
	},
	"window",
);
