/**
 * The folder of a Workspace that is asked for: made first where it is a
 * worktree's, and then read on the machine it is on, which is the only one
 * that can say anything true about it.
 *
 * The root a Workspace has is its machine's canonical name for the folder. On
 * a host whose `$HOME` is a symlink the path as typed is not, and the PTY
 * server's rule, that a root which canonicalises elsewhere is a different
 * directory (`checkPtyRoot`), would refuse everything started there.
 */

import { DELETE_A_KEPT_WORKTREE } from "../../model/worktrees.js";
import { machineIdOf } from "../../model/machineId.js";
import type { AgentId } from "../../model/ids.js";
import {
	workspaceLocation,
	type RequestedLocation,
	requestedAtPath,
} from "../../model/location.js";
import type { WorktreeStep } from "../../model/workspace.js";
import type { EffectOf } from "../../model/coordinator.js";
import {
	requestedLocation,
	whereRequested,
	type OperationId,
	type RequestedWorkspaceLocation,
} from "../../model/intents.js";
import {
	errorWireAt,
	NamedFailure,
	namedFailureAt,
	notAFolder,
} from "../../model/failure.js";
import {
	newWorktreeDirectory,
	type OriginFetch,
	type WorktreeWanted,
} from "../../model/worktrees.js";
import { holdMachine } from "../runtime/machineHolds.js";
import { runtimeForRequested } from "../runtime/registry.js";
import { RuntimeFileError } from "../runtime/runtime.js";
import { CancellationToken } from "../terminal/ports.js";
import { wantedWorktree } from "./gitCheckouts.js";
import type { BoardNotice } from "./noticeBoard.js";
import { Refusal } from "../../model/refusal.js";
import { failureReason } from "../failureReason.js";
import { expandHome, isHomePath } from "../../model/homePath.js";
import type { Operations } from "./operations.js";
import type { GitCommandOn } from "./git.js";

export interface OpenedFoldersPorts {
	/** The git of the machine a worktree is made on. */
	readonly gitCommand: GitCommandOn;
	/** How far the worktree of operation `id` is; no step: it is there. */
	readonly says: (id: OperationId, step: WorktreeStep | undefined) => void;
	readonly accept: Operations["accept"];
	/** An Agent of a Workspace that is not to be opened: its launch ends. */
	readonly closeAgent: (id: AgentId) => void;
	/** The main worktree of the clone `place` is a checkout of, when it is known. */
	readonly mainWorktreeOf: (place: RequestedLocation) => string | undefined;
	readonly report: (notice: BoardNotice) => void;
	/** Open a folder as the person's, and go there. */
	readonly open: (location: RequestedWorkspaceLocation) => unknown;
}

/** A worktree being made for a Workspace, until its folder is found. */
interface Making {
	readonly cancel: CancellationToken;
	/** Where it is, once it is made: what is left if the Workspace is closed. */
	made?: RequestedLocation;
}

export class OpenedFolders {
	readonly #ports: OpenedFoldersPorts;
	/** The worktrees being made, by the operation each is for. */
	readonly #making = new Map<OperationId, Making>();
	/** The machine each folder being found is on, held: how to let go of it. */
	readonly #held = new Map<OperationId, () => void>();
	/** What the fetch each assignment's worktree began with came to. */
	readonly #fetches = new WeakMap<WorktreeWanted, OriginFetch>();

	constructor(ports: OpenedFoldersPorts) {
		this.#ports = ports;
	}

	/**
	 * Where the worktree `wanted` is to be expected on `clone`'s machine, for
	 * its row to stand under: git says where it is. `listed`: where a list just
	 * had it.
	 */
	expected(
		clone: RequestedLocation,
		wanted: WorktreeWanted,
		listed?: string,
	): RequestedWorkspaceLocation {
		const path =
			listed ??
			wanted.folder ??
			newWorktreeDirectory(
				this.#ports.mainWorktreeOf(clone) ?? clone.path,
				wanted,
			);
		return requestedLocation({ ...clone, path });
	}

	/** What the fetch the opening of `wanted` began with came to, if it made one. */
	fetchFor(wanted: WorktreeWanted): OriginFetch | undefined {
		return this.#fetches.get(wanted);
	}

	/** Find the folder, and say where it is or why it is not. */
	async find(effect: EffectOf<"resolve_workspace_path">): Promise<void> {
		const { token, location, worktree } = effect;
		const release = holdMachine(machineIdOf(location));
		this.#held.set(token.operationId, release);
		try {
			const requested =
				worktree === undefined
					? location
					: requestedLocation(
							requestedAtPath(
								location,
								await this.#worktree(token.operationId, location, worktree),
							),
						);
			const canonical = await canonicalFolder(requested);
			this.#ports.accept({
				type: "workspace_path_resolved",
				token,
				// The machine is what `requested` said; only the path is another, from
				// what somebody typed to what it is called there.
				location: workspaceLocation(requestedAtPath(requested, canonical)),
			});
		} catch (error) {
			const reason = failureReason(error, `${location.path} was not opened`);
			this.#ports.accept({
				type: "workspace_path_unresolved",
				token,
				failure: this.#failure(effect, error, reason).wire,
				reason,
				...(worktree === undefined ? {} : { askerSays: true }),
			});
		} finally {
			this.#making.delete(token.operationId);
			// Open, its Workspace holds the machine from here.
			this.#held.delete(token.operationId);
			release();
		}
	}

	/**
	 * A Workspace was closed before it was open: the Agents it had are closed,
	 * and, while its folder is being found, whoever waits for it is told now,
	 * whatever its machine and the git under way do, the worktree that was
	 * being made for it is taken away, and its machine is not held for it.
	 */
	leave({ agentIds, resolving: token }: EffectOf<"leave_opening">): void {
		for (const agentId of agentIds) this.#ports.closeAgent(agentId);
		if (token === undefined) return;
		const making = this.#making.get(token.operationId);
		making?.cancel.cancel();
		if (making?.made !== undefined) this.#sayMade(making.made);
		const failure = errorWireAt("request_refused");
		this.#ports.accept({
			type: "workspace_path_unresolved",
			token,
			failure,
			reason: failure.summary,
		});
		// What it waits on there (a sign-in, say) is nobody's to go on with.
		this.#held.get(token.operationId)?.();
	}

	async #worktree(
		id: OperationId,
		location: RequestedWorkspaceLocation,
		wanted: WorktreeWanted,
	): Promise<string> {
		const cancel = new CancellationToken();
		const making: Making = { cancel };
		this.#making.set(id, making);
		const command = await this.#ports.gitCommand(runtimeForRequested(location));
		cancel.check();
		const { path, origin } = await wantedWorktree(command, wanted, {
			cancel,
			says: (step) => {
				if (!cancel.isCancelled) this.#ports.says(id, step);
			},
			stays: (left, reason) => {
				this.#sayStays(
					requestedAtPath(location, left),
					"ファイルが置かれていたため、削除していません。",
					reason,
				);
			},
			made: (at) => {
				const place = requestedAtPath(location, at);
				if (cancel.isCancelled) this.#sayMade(place);
				else making.made = place;
			},
		});
		if (origin !== undefined) this.#fetches.set(wanted, origin);
		this.#ports.says(id, undefined);
		return path;
	}

	/** The worktree at `place` was made by the time its Workspace was closed. */
	#sayMade(place: RequestedLocation): void {
		this.#sayStays(place, "閉じたときには作り終えていたため、残しています。");
	}

	/**
	 * The worktree at `place`, made for a Workspace closed meanwhile, is still
	 * there: nothing else on screen would say so.
	 */
	#sayStays(place: RequestedLocation, why: string, technical?: string): void {
		const location = requestedLocation(place);
		this.#ports.report({
			level: "info",
			summary: `閉じたワークスペースのワークツリーが ${whereRequested(location)}${location.path} に残っています。`,
			detail: `${why}${DELETE_A_KEPT_WORKTREE}`,
			...(technical === undefined ? {} : { technical }),
			actions: [{ label: "開く", run: () => this.#ports.open(location) }],
		});
	}

	/** What whoever asked is refused with. */
	#failure(
		{ location, worktree }: EffectOf<"resolve_workspace_path">,
		error: unknown,
		reason: string,
	): NamedFailure {
		// A worktree's refusal, DevHub's own or git's, says what it is about.
		if (worktree !== undefined && error instanceof NamedFailure) return error;
		// A folder's own trouble names it already; a machine's does not.
		const named =
			error instanceof NotAFolder || error instanceof RuntimeFileError;
		return namedFailureAt(
			"workspace_unavailable",
			`${whereRequested(location)}${named ? "フォルダ" : `${location.path} `}をワークスペースとして開けませんでした: ${reason}`,
		);
	}
}

/** A file where a folder was asked for. */
class NotAFolder extends Refusal {
	constructor(path: string) {
		super(`not a directory: ${path}`, `${notAFolder(path)}。`);
	}
}

/**
 * `requested`'s folder as its machine names it. By machine and not by place:
 * until this has answered there is no `WorkspaceLocation`, the path being
 * whatever somebody typed.
 */
async function canonicalFolder(
	requested: RequestedWorkspaceLocation,
): Promise<string> {
	const runtime = runtimeForRequested(requested);
	const { path } = requested;
	// `~` is that machine's home, and not this one's.
	const expanded = isHomePath(path)
		? expandHome(path, await runtime.home())
		: path;
	const canonical = await runtime.realpath(expanded);
	// Picking a file where a folder was expected: this is the whole answer.
	if ((await runtime.stat(canonical)) !== "directory")
		throw new NotAFolder(canonical);
	return canonical;
}
