/**
 * The Workspaces asked for and not open yet
 * (`docs/decisions/window.md`, "A Workspace is on screen from the ask").
 *
 * A folder is asked for in one way (`ask`), and there are two moments in the
 * answer: the Workspace is in the model, on its row, which for a machine that
 * takes time is before anything is known of the folder; and it is open. Whoever
 * goes on with a Workspace takes the first; whoever needs its folder waits for
 * the second, here (`whenOpened`).
 *
 * How one that has its row goes is said there. The person who asked and is
 * somewhere else by the time it ends is told by a notice.
 */

import { type AppSnapshotWire } from "../../ipc/appShell.js";
import { sidebarWorkspaces } from "../../model/sidebarOrder.js";
import type { AppModel } from "../../model/appModel.js";
import { DomainErrorCode } from "../../model/domainError.js";
import type { Workspace } from "../../model/workspace.js";
import {
	type WorkspaceId,
	workspaceId as parseWorkspaceId,
} from "../../model/ids.js";
import type {
	IntentOutcome,
	OperationId,
	UserIntent,
} from "../../model/intents.js";
import {
	errorWire,
	NamedFailure,
	namedFailureAt,
	reasonOf,
	withSummary,
} from "../../model/failure.js";
import { domainRefusal } from "../../model/wire.js";
import { workspaceNotOpened } from "../../model/workspaceOpeningWords.js";
import { placeWorkspaceBelow } from "../../model/workspaceOrder.js";
import { PortFailure } from "../terminal/ports.js";
import type { KeyboardPlace } from "./keyboardPlace.js";
import type { BoardNotice, BoardAction } from "./noticeBoard.js";
import { noticeOf } from "./notices.js";

/** Where an opened Workspace's row goes. */
export type WorkspacePlacement = "automatic" | "below-selection";

/** What is asked for, as `open_folder` has it. */
type AskForWorkspace = Omit<
	Extract<UserIntent, { type: "open_folder" }>,
	"type"
>;

/** A Workspace asked for: in the model, and perhaps not open yet. */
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
	/**
	 * An intent, answered once everything it started has ended; `began` is told
	 * the operation it became before anything of it is carried out.
	 */
	readonly dispatch: (
		intent: UserIntent,
		began?: (operation: OperationId) => void,
	) => Promise<IntentOutcome>;
	/** The Workspace an operation is opening that has its row (`AppCoordinator.rowOf`). */
	readonly rowOf: (operation: OperationId) => WorkspaceId | undefined;
	/** The projection, for the rows as the Sidebar draws them. */
	readonly snapshot: () => AppSnapshotWire;
	readonly keyboard: Pick<KeyboardPlace, "inSidebar">;
	/** An intent of DevHub's own, nobody waiting for it. */
	readonly dispatchOwn: (intent: UserIntent) => void;
	/** A Workspace's name, as its row says it. */
	readonly labelOf: (workspaceId: WorkspaceId) => string;
	readonly report: (notice: BoardNotice) => void;
}

/**
 * Who a `devhub --tell` open is for, as `open_folder` says it: the
 * orchestrator's side's (`managed`) or else the person's (`byPerson`,
 * listed among their rows) — from their shell or an Agent of their own.
 */
export function openerOf(managed: true | undefined): WorkspaceOpenedBy {
	return managed === true ? { managed: true } : BY_PERSON;
}

/** Whose an opened Workspace is (`open_folder`); neither: DevHub's own open. */
export type WorkspaceOpenedBy = Pick<AskForWorkspace, "managed" | "byPerson">;

export const BY_PERSON: WorkspaceOpenedBy = { byPerson: true };

export class WorkspaceOpenings {
	readonly #ports: WorkspaceOpeningsPorts;
	/** The end of each opening under way that has its row. */
	readonly #ends = new Map<WorkspaceId, Promise<WorkspaceId>>();
	/** Those of them that are said (`sayEnd`), however often they were asked for. */
	readonly #said = new WeakSet<Promise<WorkspaceId>>();

	constructor(ports: WorkspaceOpeningsPorts) {
		this.#ports = ports;
	}

	/** Ask for a folder: answered once a Workspace of it is in the model. */
	async ask(
		wanted: AskForWorkspace,
		placement: WorkspacePlacement = "automatic",
	): Promise<AskedWorkspace> {
		const anchor =
			placement === "below-selection" ? this.placementAnchor() : undefined;
		const before = new Set(this.#ports.model().rows.map((one) => one.id));
		const asked = await this.#asked({ type: "open_folder", ...wanted });
		// Only a row this made: one that was there was put there by somebody.
		if (anchor !== undefined && !before.has(asked.id))
			this.#placeBelow(asked.id, anchor);
		return asked;
	}

	/**
	 * Say how `asked` ends once the person who asked for it is not at it: while
	 * they are, what is on screen says it.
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
	 * Open again one that could not be, and with it the Agents whose launch
	 * ended there. How that goes is said on its row and on each of them.
	 */
	again(id: WorkspaceId): void {
		const workspace = this.#ports.model().workspace(id);
		if (workspace?.state.kind !== "failed") return;
		const intents: UserIntent[] = [
			{ type: "retry_workspace", workspaceId: id },
			...workspace.agents
				.filter((agent) => agent.launch?.kind === "failed")
				.map((agent) => ({
					type: "retry_agent_launch" as const,
					agentId: agent.id,
				})),
		];
		const [first, ...launches] = intents;
		// The person's, as every retry is. One refused on the spot is said there.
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

	/** Workspace `id` once it is open (`AskedWorkspace.opened`). */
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

	/** Workspace `id`, for an Agent to start in, once it is open. */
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
	 * The Workspace a new row opened from the Sidebar's own flows goes under:
	 * the one the selection is in, its row or one of its Agents.
	 *
	 * Nothing for Scratch. It is not one of the ordered rows — it is pinned
	 * above them — and being in it is being in no Workspace in particular, so
	 * a folder opened from there lands where it always has.
	 */
	placementAnchor(): WorkspaceId | undefined {
		const model = this.#ports.model();
		const context = model.selection.context;
		const workspace =
			context.kind === "workspace"
				? model.workspace(context.workspaceId)
				: context.kind === "agent"
					? model.workspaceForAgent(context.agentId)
					: undefined;
		if (
			workspace === undefined ||
			workspace.id === model.scratchWorkspaceId ||
			workspace.id === model.orchestratorWorkspaceId
		) {
			return undefined;
		}
		return workspace.id;
	}

	/**
	 * Put a row just opened directly under `anchor`, as a drop there would
	 * (`placeWorkspaceBelow`), and write the order down the way a drop does.
	 */
	#placeBelow(workspaceId: WorkspaceId, anchor: WorkspaceId): void {
		const order = placeWorkspaceBelow(
			sidebarWorkspaces(this.#ports.snapshot()).rows,
			(row) => row.groupKey,
			workspaceId,
			anchor,
		);
		if (order === undefined) return;
		this.#ports.dispatchOwn({
			type: "reorder_workspaces",
			order: order.map(parseWorkspaceId),
		});
	}

	/** A notice's way to a Workspace: it is selected, with the keys. */
	show(workspaceId: WorkspaceId): BoardAction {
		return {
			label: "表示",
			run: () => {
				this.#ports.keyboard.inSidebar = false;
				this.#ports.dispatchOwn({
					type: "select_context",
					context: { kind: "workspace", workspaceId },
					reason: "explicit",
				});
			},
		};
	}

	/** `intent` opens a Workspace: it, once it is in the model. */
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
