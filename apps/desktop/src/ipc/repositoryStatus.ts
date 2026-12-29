/** What each Workspace is working on, as the pages and main say it. */

import type { WorkspaceRepositories } from "../model/workspaceRepository.js";
import type { WorkspaceId } from "../model/ids.js";
import { call, family, state } from "./calls.js";
import { takes, workspace } from "./takes.js";

/** Re-read by main on its own clock, and when somebody looks. */
export const REPOSITORY_STATUS_CALLS = family("repositoryStatus", {
	onRepositoryStatus: state<WorkspaceRepositories>({ phone: "hears" }),
	/**
	 * Somebody looks at this Workspace — its row under the pointer or the
	 * keyboard, one of its Agents opened on the phone: what is old of it is read
	 * again, and comes as the state does. What the window opens main sees itself.
	 */
	lookedAtWorkspace: call<(workspaceId: WorkspaceId) => void>({
		heard: takes(["workspaceId", workspace]),
		phone: "reads",
	}),
});
