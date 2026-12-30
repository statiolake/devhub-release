/**
 * The folder of a Workspace that is asked for: made first where it is a
 * worktree's, and then read on its machine, whose canonical name for it is the
 * Workspace's root (`docs/remote-ssh.md`, "A Workspace's root is canonical on
 * its own machine").
 */

import {
	DELETE_A_KEPT_WORKTREE,
	newWorktreeDirectory,
	type OriginFetch,
	type WorktreeWanted,
} from "../../model/worktrees.js";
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
	type RequestedWorkspaceLocation,
} from "../../model/intents.js";
import type { OperationId } from "../../model/ids.js";
import {
	errorWireAt,
	NamedFailure,
	namedFailureAt,
	notAFolder,
} from "../../model/failure.js";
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
	/** Of the machine a worktree is made on. */
	readonly gitCommand: GitCommandOn;
	/** How far the worktree of operation `id` is; no step: it is there. */
	readonly says: (id: OperationId, step: WorktreeStep | undefined) => void;
	readonly accept: Operations["accept"];
	/** An Agent of a Workspace that is not to be opened: its launch ends. */
	readonly closeAgent: (id: AgentId) => void;
	/** Of the clone `place` is a checkout of, when it is known. */
	readonly mainWorktreeOf: (place: RequestedLocation) => string | undefined;
	readonly report: (notice: BoardNotice) => void;
	/** Open it as the person's own act, and go there. */
	readonly open: (location: RequestedWorkspaceLocation) => unknown;
}

interface Making {
	readonly cancel: CancellationToken;
	/** Where it is, once it is made: what is left if the Workspace is closed. */
	made?: RequestedLocation;
}

export class OpenedFolders {
	readonly #ports: OpenedFoldersPorts;
	readonly #making = new Map<OperationId, Making>();
	/** The machine each folder being found is on, held: how to let go of it. */
	readonly #held = new Map<OperationId, () => void>();
	/** What the fetch each worktree began with came to, if it began with one. */
	readonly #fetches = new WeakMap<WorktreeWanted, OriginFetch>();

	constructor(ports: OpenedFoldersPorts) {
		this.#ports = ports;
	}

	/**
	 * Where the worktree `wanted` is to be expected on `clone`'s machine, for its
	 * row to stand under until git says where it is. `listed`: where a list just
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

	fetchFor(wanted: WorktreeWanted): OriginFetch | undefined {
		return this.#fetches.get(wanted);
	}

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
				kind: "workspace_path_resolved",
				token,
				location: workspaceLocation(requestedAtPath(requested, canonical)),
			});
		} catch (error) {
			const reason = failureReason(error, `${location.path} was not opened`);
			this.#ports.accept({
				kind: "workspace_path_unresolved",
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
	 * A Workspace was closed before it was open. Whoever waits for its folder is
	 * told now, whatever its machine and the git under way do.
	 */
	leave({ agentIds, resolving: token }: EffectOf<"leave_opening">): void {
		for (const agentId of agentIds) this.#ports.closeAgent(agentId);
		if (token === undefined) return;
		const making = this.#making.get(token.operationId);
		making?.cancel.cancel();
		if (making?.made !== undefined) this.#sayMade(making.made);
		const failure = errorWireAt("request_refused");
		this.#ports.accept({
			kind: "workspace_path_unresolved",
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

class NotAFolder extends Refusal {
	constructor(path: string) {
		super(`not a directory: ${path}`, `${notAFolder(path)}。`);
	}
}

/** `requested`'s folder as its machine names it. */
async function canonicalFolder(
	requested: RequestedWorkspaceLocation,
): Promise<string> {
	const runtime = runtimeForRequested(requested);
	const { path } = requested;
	const expanded = isHomePath(path)
		? expandHome(path, await runtime.home())
		: path;
	const canonical = await runtime.realpath(expanded);
	if ((await runtime.stat(canonical)) !== "directory")
		throw new NotAFolder(canonical);
	return canonical;
}
