/**
 * A close or a restart asked for by a control that can draw no question of its
 * own (a chord, the menu, `/restart`): asked for once, and what it has to ask
 * first put on the modal layer, on the one sheet that asks it.
 */

import type { AppOutcomeWire } from "../../ipc/appShell.js";
import type { AppModel } from "../../model/appModel.js";
import {
	type WorkspaceId,
	type AgentId,
	type AgentProfileId,
} from "../../model/ids.js";
import { abbreviateHome } from "../../model/location.js";
import type { WorktreeDisposition, UserIntent } from "../../model/intents.js";
import type { HomeOf } from "./snapshotWire.js";
import type { PersonsAct } from "../questions/personsAct.js";
import { closingFolder, worktreeRemoval } from "../../model/worktrees.js";
import type { AgentProfiles } from "./agentProfiles.js";
import { pagesClosed } from "./lifecycle.js";
import type { RepositoryStatusWatcher } from "./repositoryStatus.js";
import { shellWindow } from "./shellWindow.js";
import type { WorktreeAnswer } from "../../ipc/picker.js";
import type { Operations } from "./operations.js";
import type { Projection } from "./projection.js";

export interface CloseQuestionsPorts {
	readonly model: () => AppModel;
	readonly repositories: () => Pick<
		RepositoryStatusWatcher,
		"of" | "checkoutLooked"
	>;
	readonly homeOf: HomeOf;
	readonly dispatch: Operations["dispatch"];
	readonly profiles: () => Pick<AgentProfiles, "toSwitchTo">;
	readonly outcomeOf: Projection["outcomeOf"];
}

export class CloseQuestions {
	readonly #ports: CloseQuestionsPorts;

	constructor(ports: CloseQuestionsPorts) {
		this.#ports = ports;
	}

	/**
	 * The folder is asked about first, only where it has something to lose
	 * (`docs/window-and-pages.md`, "A close asks once, then acts"):
	 * - A clean worktree is removed without a question: git can rebuild it in a
	 *   second. Not `--force`: git refuses where DevHub's "clean" was stale
	 *   (`gitCheckouts.ts`).
	 * - A dirty worktree, or one DevHub could not read: the three-way question.
	 *   Not knowing is not clean.
	 */
	async closeWorkspaceOrWorktree(workspaceId: WorkspaceId): Promise<void> {
		const act = shellWindow().modals.act();
		await this.#ports.repositories().checkoutLooked(workspaceId);
		const workspace = this.#ports.model().workspace(workspaceId);
		if (!workspace) return;
		// The orchestrator holds it too: the person only lets go of it
		// (`Coordinator.closeWorkspace`), so there is no folder to ask about.
		// Nor has one that is not open.
		if (workspace.heldByBoth || !workspace.opened) {
			await this.#closeWorkspace(workspaceId, "keep", act);
			return;
		}
		// The same predicate the sidebar's button reads to decide what to call
		// itself.
		const folder = closingFolder(
			this.#ports.repositories().of(workspaceId),
			workspace.root,
		);
		if (folder === undefined) {
			await this.#closeWorkspace(workspaceId, "keep", act);
			return;
		}
		if (folder.dirty === false) {
			await this.#closeWorkspace(workspaceId, worktreeRemoval(folder), act);
			return;
		}
		shellWindow().modals.openModal(
			{
				kind: "worktree-close",
				workspaceId,
				label: this.#ports.model().workspaceLabel(workspace.id),
				root: abbreviateHome(
					workspace.root,
					this.#ports.homeOf(workspace.location),
				),
				...(folder.branch === undefined ? {} : { branch: folder.branch }),
				...(folder.dirty === undefined ? {} : { dirty: folder.dirty }),
			},
			act,
		);
	}

	/**
	 * The page reports *which answer*, not what to do about it: `--force` is
	 * what makes removing a worktree with uncommitted work possible at all, so
	 * it is named here and is not a flag the renderer passes.
	 *
	 * Nothing is removed *now*: the answer travels with the close, whose
	 * `worktree` step removes the folder after its other questions are
	 * answered.
	 */
	async answerWorktreeClose(
		workspaceId: WorkspaceId,
		answer: WorktreeAnswer,
	): Promise<AppOutcomeWire> {
		const act = shellWindow().modals.act();
		const settled = await this.#ports.dispatch({
			kind: "request_close_workspace",
			workspaceId,
			worktree: answer === "delete" ? "remove-anyway" : "keep",
			byPerson: true,
		});
		return this.raise(this.#ports.outcomeOf(settled), act);
	}

	#closeWorkspace(
		workspaceId: WorkspaceId,
		worktree: WorktreeDisposition,
		act: PersonsAct,
	): Promise<void> {
		return this.#asked(
			{
				kind: "request_close_workspace",
				workspaceId: workspaceId,
				worktree,
				byPerson: true,
			},
			act,
		);
	}

	closeAgent(agentId: AgentId): Promise<void> {
		const act = shellWindow().modals.act();
		return this.#asked(
			{ kind: "request_close_agent", agentId: agentId },
			act,
			agentId,
		);
	}

	async restartAgent(agentId: AgentId): Promise<void> {
		const act = shellWindow().modals.act();
		await this.#asked(
			{ kind: "restart_agent", agentId: agentId },
			act,
			agentId,
		);
	}

	async switchProfile(
		agentId: AgentId,
		profileId: AgentProfileId,
	): Promise<void> {
		const act = shellWindow().modals.act();
		const { profile } = await this.#ports
			.profiles()
			.toSwitchTo(agentId, profileId);
		await this.#asked(
			{ kind: "restart_agent", agentId: agentId, profile },
			act,
			agentId,
		);
	}

	async #asked(
		intent: UserIntent,
		act: PersonsAct,
		agentId?: AgentId,
	): Promise<void> {
		this.raise(
			this.#ports.outcomeOf(await this.#ports.dispatch(intent)),
			act,
			agentId,
		);
	}

	/**
	 * Put a question main raised on screen, if there is one to put there, on the
	 * one sheet a close started from the page opens too: a control that can draw
	 * nothing must not leave a close stopped halfway.
	 *
	 * `act`: the person's act that asked (`Modals.act`). Main looked at something
	 * first, and a person who has typed on meanwhile must not answer this with the
	 * words they were typing.
	 */
	raise(
		outcome: AppOutcomeWire,
		act: PersonsAct,
		agentId?: AgentId,
	): AppOutcomeWire {
		if (outcome.kind === "confirmation_required") {
			if (pagesClosed()) {
				console.log(
					`[devhub] quit: a question (${outcome.purpose.kind}) after DevHub closed its pages: not asked`,
				);
				return outcome;
			}
			shellWindow().modals.openModal(
				{
					kind: "close-confirmation",
					confirmationId: outcome.confirmationId,
					purpose: outcome.purpose,
					...(agentId === undefined ? {} : { agentId }),
				},
				act,
			);
		}
		return outcome;
	}
}
