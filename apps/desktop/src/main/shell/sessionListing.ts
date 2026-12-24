/**
 * What a listing of a CLI's earlier sessions knows beyond the CLI's own store
 * (`ListingContext`): the repository's worktrees, and what DevHub keeps of
 * each session (`sessionMetaKeeper.ts`).
 */

import type { StateBesidesModel } from "./savedState.js";
import {
	type AgentProfileKind,
	isFollowedKind,
} from "../../model/agentProfile.js";
import { failureText } from "../../model/failure.js";
import type { Runtime } from "../runtime/runtime.js";
import type { ListingContext } from "../agent/conversation/resume.js";
import type { RepositoryWorktrees } from "../agent/conversation/sessionReading.js";
import { repositoryWorktrees } from "./sessionWorktree.js";
import { removedWorktreesOf } from "../../model/removedWorktrees.js";
import type { GitCommand } from "./git.js";
import type { KnownSession, SessionMetaKeeper } from "./sessionMetaKeeper.js";

export interface SessionListingPorts {
	/** Where the worktrees removed are kept. */
	readonly saved: () => Pick<StateBesidesModel, "current">;
	readonly sessionMeta: () => Pick<SessionMetaKeeper, "known">;
	readonly gitCommand: (runtime: Runtime) => Promise<GitCommand>;
}

/** What a listing of the sessions of `kind`'s CLI in `root` knows. */
export type SessionListing = (
	runtime: Runtime,
	root: string,
	kind: AgentProfileKind,
) => Promise<ListingContext>;

/**
 * The repository's worktrees are read so another branch's sessions are listed
 * with it. A folder git says is in no repository lists its own; a git that
 * cannot be asked (none on the machine, a refusal, a timeout) refuses the
 * listing with its reason, in every list that reads through here, rather
 * than leaving the other worktrees' sessions out without a word.
 */
export function sessionListing(ports: SessionListingPorts): SessionListing {
	return async (runtime, root, kind) => {
		let repository: RepositoryWorktrees | undefined;
		try {
			repository = await repositoryWorktrees(
				await ports.gitCommand(runtime),
				await runtime.realpath(root),
				(clone) =>
					removedWorktreesOf(
						ports.saved().current.removed_worktrees,
						runtime.id,
						clone,
					),
			);
		} catch (error: unknown) {
			console.warn(`[sessions] ${failureText(error)}`);
			throw error;
		}
		const known = isFollowedKind(kind)
			? ports.sessionMeta().known(kind)
			: new Map<string, KnownSession>();
		return {
			...(repository === undefined ? {} : { repository }),
			nameOf: (session) => known.get(session)?.name,
			metaOf: (session) => known.get(session),
		};
	};
}
