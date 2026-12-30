/**
 * The Workspaces asked for and not open yet (`docs/window-and-pages.md`, "A
 * Workspace being opened").
 *
 * There are two moments in the answer: the Workspace is in the model, on its
 * row, before anything need be known of its folder; and it is open. Whoever
 * needs the folder waits for the second (`whenOpened`).
 */

import type { Operations } from "./operations.js";
import { domainRefusal } from "../../model/requestRefusals.js";
import { ordinaryWorkspace } from "../../model/rowOffers.js";
import {
	type DirectOf,
	type RepositoryOf,
	drawnSidebar,
} from "../../model/drawnOrder.js";
import type { AppModel } from "../../model/appModel.js";
import { DomainErrorCode } from "../../model/domainError.js";
import type { Workspace } from "../../model/workspace.js";
import type { WorkspaceId } from "../../model/ids.js";
import {
	goTo,
	type IntentOutcome,
	type UserIntent,
} from "../../model/intents.js";
import {
	errorWire,
	NamedFailure,
	namedFailureAt,
	reasonOf,
	withSummary,
} from "../../model/failure.js";
import { workspaceNotOpened } from "../../model/workspaceOpeningWords.js";
import { placeWorkspaceBelow } from "../../model/workspaceOrder.js";
import { PortFailure } from "../terminal/ports.js";
import type { KeyboardPlace } from "./keyboardPlace.js";
import type { BoardNotice, BoardAction } from "./noticeBoard.js";
import { noticeOf } from "./notices.js";
import type { AppCoordinator } from "../../model/coordinator.js";

export type WorkspacePlacement = "automatic" | "below-selection";

export type AskForWorkspace = Omit<
	Extract<UserIntent, { kind: "open_folder" }>,
	"kind"
>;

export interface AskedWorkspace {
	readonly id: WorkspaceId;
	/**
	 * Once it is open, its id: another's when that one turned out to have the
	 * folder already. Refused when it could not be opened, or was closed first.
	 */
	readonly opened: Promise<WorkspaceId>;
}

export interface WorkspaceOpeningsPorts {
	readonly model: () => AppModel;
	readonly dispatch: Operations["dispatch"];
	readonly rowOf: AppCoordinator["rowOf"];
	readonly repositoryOf: RepositoryOf;
	readonly directOf: DirectOf;
	readonly keyboard: Pick<KeyboardPlace, "inSidebar">;
	readonly dispatchOwn: Operations["dispatchOwn"];
	readonly labelOf: (workspaceId: WorkspaceId) => string;
	readonly report: (notice: BoardNotice) => void;
}

/**
 * Of a `devhub --tell` open. `managed`: the orchestrator's side's. Else the
 * person's, from their shell or an Agent of their own.
 */
export function openerOf(managed: true | undefined): WorkspaceOpenedBy {
	return managed === true ? { managed: true } : BY_PERSON;
}

export type WorkspaceOpenedBy = Pick<AskForWorkspace, "managed" | "byPerson">;

export const BY_PERSON: WorkspaceOpenedBy = { byPerson: true };

export class WorkspaceOpenings {
	readonly #ports: WorkspaceOpeningsPorts;
	/** Of each opening under way that has its row. */
	readonly #ends = new Map<WorkspaceId, Promise<WorkspaceId>>();
	/** The ends that are said, however often each was asked for. */
	readonly #said = new WeakSet<Promise<WorkspaceId>>();

	constructor(ports: WorkspaceOpeningsPorts) {
		this.#ports = ports;
	}

	async ask(
		wanted: AskForWorkspace,
		placement: WorkspacePlacement = "automatic",
	): Promise<AskedWorkspace> {
		const anchor =
			placement === "below-selection" ? this.placementAnchor() : undefined;
		const before = new Set(this.#ports.model().rows.map((one) => one.id));
		const asked = await this.#asked({ kind: "open_folder", ...wanted });
		// Only a row this made: one that was there was put there by somebody.
		if (anchor !== undefined && !before.has(asked.id))
			this.#placeBelow(asked.id, anchor);
		return asked;
	}

	/**
	 * Said once the person who asked is not at it: while they are, what is on
	 * screen says it.
	 */
	sayEnd(asked: AskedWorkspace): void {
		const { id } = asked;
		const end = this.#ends.get(id);
		if (end === undefined || this.#said.has(end)) return;
		this.#said.add(end);
		const away = (one: WorkspaceId) =>
			this.#ports.model().selectedWorkspaceId() !== one;
		end.then(
			(opened) => {
				if (away(opened))
					this.#ports.report({
						level: "info",
						summary: `${this.#ports.labelOf(opened)} を開きました。`,
						actions: [this.show(opened)],
					});
			},
			(failure: unknown) => {
				// Closed meanwhile, there is nothing to say of it.
				if (this.#ports.model().workspace(id) === undefined || !away(id))
					return;
				this.#ports.report(
					noticeOf(
						withSummary(
							errorWire(failure),
							workspaceNotOpened(this.#ports.labelOf(id)),
						),
						{ retry: () => this.again(id) },
					),
				);
			},
		);
	}

	/**
	 * With the Agents whose launch ended there. How that goes is said on its row
	 * and on each of them.
	 */
	again(id: WorkspaceId): void {
		const workspace = this.#ports.model().workspace(id);
		if (workspace?.state.kind !== "failed") return;
		const intents: UserIntent[] = [
			{ kind: "retry_workspace", workspaceId: id },
			...workspace.agents
				.filter((agent) => agent.launch?.kind === "failed")
				.map((agent) => ({
					kind: "retry_agent_launch" as const,
					agentId: agent.id,
				})),
		];
		const [first, ...launches] = intents;
		if (first !== undefined)
			this.#asked(first).then(
				(asked) => {
					this.sayEnd(asked);
				},
				() => undefined,
			);
		for (const launch of launches)
			this.#ports.dispatch(launch).catch(() => undefined);
	}

	async whenOpened(id: WorkspaceId): Promise<WorkspaceId> {
		const end = this.#ends.get(id);
		if (end !== undefined) return end;
		const workspace = this.#ports.model().workspace(id);
		if (workspace === undefined)
			throw domainRefusal(DomainErrorCode.UnknownWorkspace);
		if (workspace.state.kind === "failed")
			throw new NamedFailure({
				...namedFailureAt("workspace_unavailable", workspace.state.detail).wire,
				reported: true,
			});
		return id;
	}

	async launchPlace(id: WorkspaceId): Promise<Workspace> {
		let workspace: Workspace | undefined;
		try {
			workspace = this.#ports.model().workspace(await this.whenOpened(id));
		} catch (cause: unknown) {
			throw new PortFailure("root_inaccessible", {
				reason: reasonOf(cause),
				cause,
			});
		}
		if (workspace === undefined)
			throw domainRefusal(DomainErrorCode.UnknownWorkspace);
		return workspace;
	}

	/**
	 * The Workspace the selection is in, whose row a new one goes under. None for
	 * Scratch: it is pinned above the ordered rows, and being in it is being in no
	 * Workspace in particular.
	 */
	placementAnchor(): WorkspaceId | undefined {
		const model = this.#ports.model();
		const workspace = model.selectedWorkspace();
		if (workspace === undefined || !ordinaryWorkspace(workspace.id, model)) {
			return undefined;
		}
		return workspace.id;
	}

	/** As a drop there would, and written down as one. */
	#placeBelow(workspaceId: WorkspaceId, anchor: WorkspaceId): void {
		const { repositoryOf, directOf } = this.#ports;
		const snapshot = this.#ports.model().snapshot();
		const order = placeWorkspaceBelow(
			drawnSidebar(snapshot, repositoryOf, directOf).rows.map(
				(id) => snapshot.workspaces.find((one) => one.id === id)!,
			),
			(row) => repositoryOf(row.id),
			workspaceId,
			anchor,
		);
		if (order === undefined) return;
		this.#ports.dispatchOwn({
			kind: "reorder_workspaces",
			order,
		});
	}

	show(workspaceId: WorkspaceId): BoardAction {
		return {
			label: "表示",
			run: () => {
				this.#ports.keyboard.inSidebar = false;
				this.#ports.dispatchOwn(goTo({ kind: "workspace", workspaceId }));
			},
		};
	}

	async #asked(intent: UserIntent): Promise<AskedWorkspace> {
		let row: WorkspaceId | undefined;
		const settled = this.#ports
			.dispatch(intent, (operation) => {
				row = this.#ports.rowOf(operation);
			})
			.then(workspaceOf);
		if (row === undefined) {
			const id = await settled;
			// One that somebody else is opening, or one that is open.
			const opened = this.whenOpened(id);
			opened.catch(() => undefined);
			return { id, opened };
		}
		const id = row;
		this.#ends.set(id, settled);
		const over = () => {
			if (this.#ends.get(id) === settled) this.#ends.delete(id);
		};
		settled.then(over, over);
		return { id, opened: settled };
	}
}

function workspaceOf(outcome: IntentOutcome): WorkspaceId {
	if (
		(outcome.kind === "updated" || outcome.kind === "noop") &&
		outcome.workspaceId !== undefined
	)
		return outcome.workspaceId;
	throw new Error(
		`opening a folder ended as ${outcome.kind}, with no Workspace`,
	);
}
