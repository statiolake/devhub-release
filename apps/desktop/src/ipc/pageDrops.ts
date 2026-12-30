/** Files from the OS dropped on an Agent's page (`docs/page-drops.md`). */

import type { WorkspaceId } from "../model/ids.js";
import { call, family } from "./calls.js";
import type { EditorTreeDoneWire } from "./editorFiles.js";
import { flag, listOf, optional, takes, text, workspace } from "./takes.js";

/**
 * `as-is`: their paths; `attach`: as pictures; `cancelled`: not at all;
 * `copied`: into the Workspace's folder.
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
		 * The person chooses, in the quick pick (`main/shell/droppedFiles.ts`).
		 * `canAttach`: attached as pictures too.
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
