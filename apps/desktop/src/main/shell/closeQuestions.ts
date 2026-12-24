/**
 * A close or a restart asked for by a control that can draw no question of its
 * own (a chord, the menu, `/restart`): asked for once, and what it has to ask
 * first put on the modal layer, on the one sheet that asks it.
 */

import type { AppOutcomeWire } from "../../ipc/appShell.js";
import type { AppModel } from "../../model/appModel.js";
import {
	agentId as parseAgentId,
	workspaceId as parseWorkspaceId,
	type WorkspaceId,
} from "../../model/ids.js";
import { abbreviateHome } from "../../model/location.js";
import type {
	IntentOutcome,
	WorktreeDisposition,
	UserIntent,
} from "../../model/intents.js";
import type { HomeOf } from "../../model/wire.js";
import type { PersonsAct } from "../questions/personsAct.js";
import { closingFolder, worktreeRemoval } from "../../model/worktrees.js";
import type { AgentProfiles } from "./agentProfiles.js";
import { pagesClosed } from "./lifecycle.js";
import type { RepositoryStatusWatcher } from "./repositoryStatus.js";
import { shellWindow } from "./shellWindow.js";

export interface CloseQuestionsPorts {
	/** The model as it is when asked. */
	readonly model: () => AppModel;
	/** What git last said of a Workspace's folder. */
	readonly repositories: () => Pick<
		RepositoryStatusWatcher,
		"of" | "checkoutLooked"
	>;
	readonly homeOf: HomeOf;
	readonly dispatch: (intent: UserIntent) => Promise<IntentOutcome>;
	readonly profiles: () => Pick<AgentProfiles, "toSwitchTo">;
	/** What a page is told of an intent that has ended. */
	readonly outcomeOf: (settled: IntentOutcome) => AppOutcomeWire;
}

/** Closing or restarting something, as a control that draws no question asks for it. */
export class CloseQuestions {
	readonly #ports: CloseQuestionsPorts;

	constructor(ports: CloseQuestionsPorts) {
		this.#ports = ports;
	}

	/**
	 * Getting rid of a workspace, whatever kind of workspace it is.
	 *
	 * **One path**, and this is it: the `Cmd+Q Shift+W` chord, `Cmd+Q X` on a
	 * workspace row, File ▸ Close Workspace, the sidebar's own close button and
	 * the Unavailable pane's all arrive here, because "close this" has to mean
	 * one thing. It used to mean several — the sidebar had a close button and a
	 * separate trash button and the chord only knew about the first; later the
	 * menu item and the surface pane dispatched the raw lifecycle intent — so
	 * whether a worktree survived depended on which control you happened to
	 * press.
	 *
	 * A close that failed is not a different act and has no separate entry: it
	 * is this same close, asked for again. What the model does with it is the
	 * model's, from state the model already holds.
	 *
	 * A worktree is a folder git made so that work could happen somewhere.
	 * Closing the workspace and leaving the folder behind is how a machine fills
	 * up with checkouts nobody can account for, so closing a worktree deletes
	 * it. What is *asked* is decided by whether there is anything in it to lose:
	 *
	 * - Not a worktree: the ordinary close, unchanged.
	 * - A clean worktree: removed without a question. git can rebuild it in a
	 *   second, and a question whose answer is always yes is what teaches people
	 *   to dismiss the ones that matter. Not `--force`, so if DevHub's "clean"
	 *   was a stale poll git refuses and nothing has happened. One with commits
	 *   no branch has is asked about by the close's own question, as is a dirty
	 *   one after this: git cannot rebuild those.
	 * - A dirty worktree, or one DevHub could not read: the three-way question.
	 *   Not knowing is not clean, and the question is the safe branch.
	 *
	 * # When two things are worth asking about
	 *
	 * The folder and the work inside it are two different losses, and either
	 * can apply on its own, so they are two questions in one fixed order: the
	 * **folder first**, then the **close**. The folder question is the one that
	 * cannot be undone and the one whose answer decides whether there is
	 * anything left to close, so asking it second would be asking about a
	 * checkout that may be about to be deleted anyway.
	 *
	 * Neither is asked when there is nothing to lose: a clean worktree is
	 * removed without a word, and a workspace whose Agents are all idle, on no loop
	 * and no goal, closes without one — see `agentsInspection`. So the common case still asks
	 * nothing at all, and the two-sheet case is exactly the case where two
	 * different things were at stake.
	 */
	async closeWorkspaceOrWorktree(workspaceId: string): Promise<void> {
		const act = shellWindow().modals.act();
		// Whether there is anything to ask rests on what is in the folder now.
		await this.#ports.repositories().checkoutLooked(workspaceId);
		const workspace = this.#ports
			.model()
			.workspace(parseWorkspaceId(workspaceId));
		if (!workspace) return;
		// The orchestrator holds it too: the person only lets go of it
		// (`Coordinator.closeWorkspace`), so there is no folder to ask about.
		// Nor has one that is not open.
		if ((workspace.pinned && workspace.managed) || !workspace.opened) {
			await this.#closeWorkspace(workspaceId, "keep", act);
			return;
		}
		// The same predicate the sidebar's button reads to decide what to call
		// itself, so the label and the act cannot disagree.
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
				// As every surface names a folder: from the home, not the disk's root.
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
	 * Carry out the answer to the three-way worktree question.
	 *
	 * The sheet asked which of three things should happen to the folder, and
	 * this is where two of them are said — the third is Cancel, which is the
	 * sheet dismissing itself and never gets here. The page reports *which
	 * answer*, not what to do about it: `--force` is what makes removing a
	 * worktree with uncommitted work possible at all, and that it is allowed is
	 * exactly what the person was asked, so it is named here, from the answer,
	 * and is not a flag the renderer passes.
	 *
	 * Neither answer removes anything *now*. The folder question is the first
	 * of a close's questions, and a close does nothing destructive until every
	 * question it has is answered — so the answer travels with the close and
	 * the removal happens as its `worktree` step, after the workbench has been
	 * asked about unsaved work and agreed to go.
	 */
	async answerWorktreeClose(
		workspaceId: WorkspaceId,
		answer: "close" | "delete",
	): Promise<AppOutcomeWire> {
		const act = shellWindow().modals.act();
		const settled = await this.#ports.dispatch({
			type: "request_close_workspace",
			workspaceId,
			worktree: answer === "delete" ? "remove-anyway" : "keep",
			byPerson: true,
		});
		return this.raise(this.#ports.outcomeOf(settled), act);
	}

	/**
	 * Ask to close a workspace, from a command with nobody waiting on it.
	 *
	 * The menu item and the `Cmd+Q Shift+W` chord are the same command, so they
	 * are the same line: one intent, and a failure that goes to the error
	 * surface the way every other unwatched failure does.
	 *
	 * A close that has something to ask about is *asked*, through
	 * `raise`. This used to drop the `confirmation_required`
	 * outcome on the floor, so closing a workspace with an Agent in it — or an
	 * unsaved editor — did nothing at all and said nothing about why.
	 */
	#closeWorkspace(
		workspaceId: string,
		worktree: WorktreeDisposition,
		act: PersonsAct,
	): Promise<void> {
		// One intent, whatever state the workspace is in. Choosing between a
		// fresh close and a retry used to happen here, from the workspace's own
		// state — a branch in a caller, which every other caller then had to
		// grow its own copy of or send the wrong one. A close that failed is
		// the same close, asked for again (`Coordinator.closeWorkspace`).
		return this.#asked(
			{
				type: "request_close_workspace",
				workspaceId: parseWorkspaceId(workspaceId),
				worktree,
				byPerson: true,
			},
			act,
		);
	}

	/**
	 * Close an Agent, asking first, exactly as its own row does.
	 *
	 * The row dispatches `request_close_agent` and draws the confirmation the model asks
	 * for; a chord cannot draw anything, so it opens the same confirmation on
	 * the modal layer with the same token. One question, one wording, one
	 * `confirm_close_agent` — the chord is another way to press the row's button
	 * and not a second way to close an Agent.
	 */
	closeAgent(agentId: string): Promise<void> {
		const act = shellWindow().modals.act();
		// An idle Agent is closed without a question — the model decides
		// that, from `closingInterruptsNothing` — and then there is no
		// confirmation in the outcome and nothing to open.
		return this.#asked(
			{ type: "request_close_agent", agentId: parseAgentId(agentId) },
			act,
			agentId,
		);
	}

	/**
	 * Restart an Agent's session, asking first exactly as the Sidebar's
	 * Restart Session does: `/restart` and the chord cannot draw the question,
	 * so it goes on the modal layer with the same token (`closeAgent`).
	 */
	async restartAgent(agentId: string): Promise<void> {
		const act = shellWindow().modals.act();
		await this.#asked(
			{ type: "restart_agent", agentId: parseAgentId(agentId) },
			act,
			agentId,
		);
	}

	/**
	 * The person's switch of profile (the agent page's profile picker, the
	 * command line's `agent_profile:<id>`): asked first, on the one sheet,
	 * when the Agent is busy, as Restart Session is.
	 */
	async switchProfile(agentId: string, profileId: string): Promise<void> {
		const act = shellWindow().modals.act();
		const { profile } = await this.#ports
			.profiles()
			.toSwitchTo(agentId, profileId);
		await this.#asked(
			{ type: "restart_agent", agentId: parseAgentId(agentId), profile },
			act,
			agentId,
		);
	}

	/** Ask the model for it, and put to the person what it asks back. */
	async #asked(
		intent: UserIntent,
		act: PersonsAct,
		agentId?: string,
	): Promise<void> {
		this.raise(
			this.#ports.outcomeOf(await this.#ports.dispatch(intent)),
			act,
			agentId,
		);
	}

	/**
	 * Put a question main raised on screen, if there is one to put there.
	 *
	 * Every way of closing something ends in an outcome, and an outcome that
	 * says `confirmation_required` is a question nobody has been asked yet. It
	 * goes to the one sheet that asks it — the same one a close started from
	 * the page opens — so a close cannot quietly stop halfway. The alternative
	 * was what this replaces: an outcome nobody read, and a row that stayed.
	 *
	 * `act`: the person's act that asked (`Modals.act`). Main looked at something first, and a person who has
	 * typed on meanwhile must not answer this with the words they were typing.
	 */
	raise(
		outcome: AppOutcomeWire,
		act: PersonsAct,
		agentId?: string,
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
