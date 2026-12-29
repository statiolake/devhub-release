/**
 * What `devhub --tell workspace open` and `agent new --branch` open, and any
 * other folder a command names: on the machine it is on (an SSH Workspace's
 * host), whose git is the one every other git of that Workspace goes through.
 */

import { requestedOnMachine } from "../../model/location.js";
import { whileOnMachine } from "../runtime/machineHolds.js";
import { runtimeFor } from "../runtime/registry.js";
import {
	workspaceLocation,
	type RequestedLocation,
} from "../../model/location.js";
import { canonicalise } from "../cli/canonical.js";
import { failureText } from "../../model/failure.js";
import type { FileKind } from "../runtime/runtime.js";
import type { WorktreeWanted } from "../../model/worktrees.js";
import { readCheckout, type CheckoutAnswer } from "./gitReadings.js";
import { type GitCommand, gitIn } from "./git.js";
import type { MachineId } from "../../model/machineId.js";

/**
 * What `--worktree <branch>` asks for of the clone at `clone`: the worktree of
 * that branch, found or made as its Workspace is opened (`openedFolder.ts`).
 *
 * A folder named by the caller (`--worktree-name`, required from the
 * orchestrator's side) is taken exactly, whatever the branch says. Otherwise
 * a branch that names an Issue is that Issue's work, in its folder; one that
 * names none is work with no Issue yet (the investigation an Issue is
 * written from), in a folder named for the branch — the picker's New Branch
 * row, made the same way.
 */
export function worktreeAsked(
	clone: RequestedLocation,
	branch: string,
	folderName: string | undefined,
	/** The orchestrator's side asked. */
	forOrchestrator: boolean,
): WorktreeWanted {
	return {
		clone: clone.path,
		work: { kind: "branch", create: true },
		branch,
		...(folderName === undefined ? {} : { folderName }),
		...(forOrchestrator ? { forOrchestrator } : {}),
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
	return readCheckout(gitIn(command, path));
}

/** What is at `path` on `machine` now. */
export function pathKindOn(
	path: string,
	machine: MachineId,
): Promise<FileKind> {
	const runtime = runtimeFor(
		workspaceLocation(requestedOnMachine(machine, path)),
	);
	return whileOnMachine(runtime.id, () => runtime.stat(path));
}

/** `path` canonical on `machine` (`cli/canonical.ts`), as far as it exists. */
export async function canonicalOn(
	path: string,
	machine: MachineId,
): Promise<string> {
	const runtime = runtimeFor(
		workspaceLocation(requestedOnMachine(machine, path)),
	);
	return (await whileOnMachine(runtime.id, () => canonicalise(runtime, path)))
		.path;
}
