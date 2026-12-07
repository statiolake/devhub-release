/**
 * What `devhub --tell workspace open` and `agent new --branch` open, and the
 * git they run for it: on the machine the folder is on (an SSH Workspace's
 * host), through that machine's `GitCommand` — the same remote exec every
 * other git of that Workspace goes through.
 */

import { issueFromBranch } from "../../model/github.js";
import type { WorkspacePlaceWire } from "../../ipc/contract.js";
import { failureText } from "../../model/wire.js";
import {
	ensureWorktree,
	readCheckout,
	type CheckoutAnswer,
	type GitCommand,
} from "./git.js";

/** The git of the machine a place is on. */
export type GitAt = (place: WorkspacePlaceWire) => Promise<GitCommand>;

/** `path` on `machine` (`local`, `ssh:<host>`), as a place to open. */
export function placeOn(path: string, machine: string): WorkspacePlaceWire {
	return machine.startsWith("ssh:")
		? { kind: "ssh", host: machine.slice("ssh:".length), path }
		: { kind: "local", path };
}

/**
 * The place a `workspace open` opens: `path` on `machine`, or with
 * `worktree` the worktree of that branch of the clone there, made (or found)
 * by git on that machine.
 *
 * A folder named by the caller (`--worktree-name`, required from the
 * orchestrator's side) is taken exactly, whatever the branch says. Otherwise
 * a branch that names an Issue is that Issue's work, in its folder; one that
 * names none is work with no Issue yet (the investigation an Issue is
 * written from), in a folder named for the branch — the picker's New Branch
 * row, made the same way.
 */
export async function placeToOpen(
	path: string,
	machine: string,
	worktree: string | undefined,
	folderName: string | undefined,
	gitAt: GitAt,
): Promise<WorkspacePlaceWire> {
	const place = placeOn(path, machine);
	if (worktree === undefined) return place;
	const number =
		folderName === undefined ? issueFromBranch(worktree)?.number : undefined;
	return {
		...place,
		path: await ensureWorktree(
			await gitAt(place),
			place.path,
			number === undefined
				? { kind: "branch", create: true }
				: { kind: "issue", number },
			worktree,
			folderName === undefined ? {} : { folderName },
		),
	};
}

/**
 * Is `path` a clone's main checkout (`readCheckout`), asked of the git of
 * the machine it is on? A git that could not even be resolved there is
 * `unknown` with its reason, like any other git that did not answer.
 */
export async function checkoutAt(
	path: string,
	git: () => Promise<GitCommand>,
): Promise<CheckoutAnswer> {
	let command: GitCommand;
	try {
		command = await git();
	} catch (error: unknown) {
		return { kind: "unknown", reason: failureText(error) };
	}
	return readCheckout(command, path);
}
