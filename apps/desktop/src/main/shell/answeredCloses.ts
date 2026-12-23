/**
 * The close of an Agent or a Workspace, and Restart Session, for whoever cannot be
 * shown a question: a command line, a task's clean-up, DevHub's own sweeps.
 * The window asks the person as it goes (`CloseQuestions`); here every answer
 * is given with the request, one left open closes nothing and is said back,
 * and nothing is drawn. The intents are the window's own, and so are the
 * refusals: the model's (`AppModel.closeRefusal`, `agentRestart`).
 */

import type { AppModel } from "../../model/appModel.js";
import { closeFailureLabel } from "../../model/closeFailureWords.js";
import {
	CLEAN,
	inspectionLines,
	LOOSE_COMMITS,
	type CloseInspectionInputs,
	type ResourceInspection,
} from "../../model/closeInspection.js";
import { interruptsNothing } from "../../model/agent.js";
import type { AgentProfile } from "../../model/agentProfile.js";
import type { Workspace } from "../../model/workspace.js";
import type { IntentOutcome, UserIntent } from "../../model/intents.js";
import { bothRead, type Reason, Refusal } from "../../model/refusal.js";
import {
	closingAgent,
	ongoingLoss,
	ongoingReturns,
} from "../../model/ongoingWork.js";
import { domainRefusal } from "../../model/wire.js";
import {
	closingFolder,
	worktreeRemoval,
	type ClosingFolder,
} from "../../model/worktrees.js";
import type { TellCaller } from "../cli/tell/caller.js";
import { openAgent, openWorkspace } from "./openNamed.js";
import type { RepositoryStatusWatcher } from "./repositoryStatus.js";
import type { WorkspaceClosing } from "./workspaceClosing.js";
import {
	looseBeyondTold,
	looseCommitsKeepIt,
	type LooseTold,
} from "./worktreeFolder.js";

export interface AnsweredClosesPorts {
	readonly model: () => AppModel;
	readonly repositoryStatus: () => Pick<
		RepositoryStatusWatcher,
		"of" | "checkoutLooked"
	>;
	/** What a close would ask about now: the reading the window's sheet draws. */
	readonly closing: () => Pick<WorkspaceClosing, "inspection">;
	readonly dispatch: (intent: UserIntent) => Promise<IntentOutcome>;
}

/** What a stop of an Agent did. */
export interface StoppedAgent {
	/** It was not idle: the window would have asked, and its turn stopped with it. */
	readonly busy: boolean;
	/** Its loop and its goal that ended with it, and how they come back, in sentences; absent: neither went on. */
	readonly standing?: string;
	/** Its close had failed before: this was the same close, asked for again. */
	readonly retried: boolean;
}

/** What a close may end only where it was said to: one question each. */
const ENDS = ["agents", "terminalProcesses", "unsavedEditors"] as const;
export type CloseEnds = (typeof ENDS)[number];

/** Who closes it, which decides what is checked before anything does. */
export type Closer =
	/** DevHub itself, by its own rule or for the person's own act on a task. */
	| "devhub"
	| {
			/** Where the asker runs; undefined: outside any pane. */
			readonly caller: TellCaller | undefined;
			/** Asked once every question is answered, before anything closes: throws where the close is not the asker's to make. */
			readonly permitted: () => Promise<void>;
	  };

/**
 * The asker's leave to close, once every question of the close is answered
 * and before anything closes; DevHub's own close asks nobody.
 */
export async function leaveToClose(by: Closer): Promise<void> {
	if (by !== "devhub") await by.permitted();
}

/** Every question of a close, answered beforehand. */
export interface CloseAnswers {
	/** Its worktree's folder; undefined: not said. */
	readonly folder: "keep" | "remove" | undefined;
	/** What may end or be discarded with it. */
	readonly ends: Readonly<Record<CloseEnds, boolean>>;
	readonly by: Closer;
}

/** A question the answers leave open. */
export type OpenCloseQuestion =
	| { readonly of: "folder"; readonly folder: ClosingFolder }
	| { readonly of: CloseEnds; readonly lines: readonly string[] };

export type ClosedWorkspace =
	| {
			readonly kind: "closed";
			/** `none`: not a worktree; `kept` or `removed`: its folder. */
			readonly worktree: "none" | "kept" | "removed";
			readonly busyTerminalProcesses: number;
			/** The unsaved editors whose changes were discarded. */
			readonly discarded: readonly string[];
	  }
	| {
			/** Nothing was done: these are open. */
			readonly kind: "questions";
			readonly questions: readonly OpenCloseQuestion[];
	  };

/** A task's worktree, as its clean-up just read it. */
export interface ClosingTree {
	/** Whether it holds changes; absent: as the watcher says. */
	readonly dirty?: boolean | undefined;
	/** The commits no branch has the person was told of. */
	readonly told: LooseTold;
}

export interface AnsweredCloses {
	closeAgent(agentId: string): Promise<StoppedAgent>;
	/** With `profile`: the switch of profile, the same restart from that one. */
	restartAgent(
		agentId: string,
		profile?: AgentProfile,
	): Promise<{ readonly busy: boolean }>;
	closeWorkspace(
		workspaceId: string,
		answers: CloseAnswers,
		tree?: ClosingTree,
	): Promise<ClosedWorkspace>;
}

/** What is open, in a sentence: what would be lost or stopped. */
export function openQuestionWords(question: OpenCloseQuestion): string {
	switch (question.of) {
		case "folder": {
			const { root, branch, dirty } = question.folder;
			return `ワークツリーなので、フォルダ ${root}${branch === undefined ? "" : ` (${branch})`} を残すか消すかを決めてください。${dirty === true ? "コミットしていない変更があり、消すとそれも消えます" : dirty === false ? "最後に見たときは、コミットしていない変更はありませんでした" : "コミットしていない変更があるかは分からず、消すとあればそれも消えます"}`;
		}
		case "agents":
			return `${question.lines.join("、")} (閉じると止まります)`;
		case "terminalProcesses":
			return `${question.lines.join("、")} (閉じると終わります)`;
		case "unsavedEditors":
			return `${question.lines.join("、")} (閉じると捨てられます)`;
	}
}

/** Why a close with questions left open closed nothing, for a log or a notice. */
export function leftOpen(questions: readonly OpenCloseQuestion[]): Reason {
	return bothRead(questions.map(openQuestionWords).join("; "));
}

/** The questions `answers` leave open, in the order the window asks them: the folder first. */
function openQuestions(
	folder: ClosingFolder | undefined,
	inspection: CloseInspectionInputs,
	answers: CloseAnswers,
): readonly OpenCloseQuestion[] {
	const lines = inspectionLines(inspection);
	return [
		...(folder === undefined || answers.folder !== undefined
			? []
			: [{ of: "folder" as const, folder }]),
		...ENDS.filter(
			(of) => inspection[of].kind !== "clean" && !answers.ends[of],
		).map((of) => ({ of, lines: lines[of] })),
	];
}

/**
 * Commits no branch has are asked about in the window alone: nobody but the
 * person decides that they go, so no answer here takes them. Those they were
 * told of when they deleted the task (`told`) go. Not known is not none: what
 * could not be read is refused whatever they were told.
 */
function refuseLooseCommits(
	{ root }: Workspace,
	{ looseCommits }: CloseInspectionInputs,
	told: LooseTold,
): void {
	switch (looseCommits.kind) {
		case "clean":
			return;
		case "busy":
			if (looseBeyondTold(looseCommits.count, told) === 0) return;
			throw new Refusal(
				`${looseCommitsKeepIt(root, looseCommits.count)}何も閉じていません。`,
			);
		case "unknown":
			throw new Refusal(
				`${root} に、${LOOSE_COMMITS}があるか確かめられなかったため、削除しませんでした${looseCommits.reason === undefined ? "" : `（${looseCommits.reason.message}）`}。何も閉じていません。フォルダを残して閉じるか、読めるようになってから、もう一度行ってください。`,
			);
	}
}

/** Refuse the close of the Workspace its asker runs in. */
function refuseOwn(
	workspace: Workspace,
	label: string,
	caller: TellCaller | undefined,
): void {
	if (caller?.workspaceId !== workspace.id) return;
	throw new Refusal(
		`あなた${caller.agentId === undefined ? " (このターミナル)" : ""}は ${label} (${workspace.id}) の中で動いているので、閉じると自分も止まります。マスターか、別のワークスペースのエージェントに閉じてもらってください。`,
	);
}

export function answeredCloses(ports: AnsweredClosesPorts): AnsweredCloses {
	const { model, dispatch } = ports;
	return {
		async closeAgent(id) {
			const agent = openAgent(model(), id);
			const loss = ongoingLoss(closingAgent(agent));
			const stopped = {
				busy: !interruptsNothing(agent),
				retried: agent.close.kind === "failed",
				...(loss === undefined
					? {}
					: {
							standing: `${loss.shown}も終わりました。${ongoingReturns([closingAgent(agent)])}`,
						}),
			};
			const outcome = await dispatch({
				type: "request_close_agent",
				agentId: agent.id,
			});
			if (outcome.kind === "confirmation_required")
				await dispatch({
					type: "confirm_close_agent",
					confirmationId: outcome.confirmationId,
				});
			return stopped;
		},

		async restartAgent(id, profile) {
			const agent = openAgent(model(), id);
			const busy = !interruptsNothing(agent);
			const outcome = await dispatch({
				type: "restart_agent",
				agentId: agent.id,
				...(profile === undefined ? {} : { profile }),
			});
			if (outcome.kind === "confirmation_required")
				await dispatch({
					type: "confirm_restart_agent",
					confirmationId: outcome.confirmationId,
				});
			return { busy };
		},

		/**
		 * What was read is read again by the coordinator before it closes: a
		 * question that came up in between leaves its confirmation unanswered
		 * (as the sheet's Cancel does), and nothing has been closed.
		 */
		async closeWorkspace(id, answers, tree) {
			const workspace = openWorkspace(model(), id);
			const refused = model().closeRefusal(workspace.id);
			if (refused !== undefined) throw domainRefusal(refused);
			const label = model().workspaceLabel(workspace.id);
			if (answers.by !== "devhub")
				refuseOwn(workspace, label, answers.by.caller);
			if (tree?.dirty === undefined)
				await ports.repositoryStatus().checkoutLooked(workspace.id);
			const polled = closingFolder(
				ports.repositoryStatus().of(workspace.id),
				workspace.root,
			);
			const folder =
				polled === undefined
					? undefined
					: { ...polled, dirty: tree?.dirty ?? polled.dirty };
			if (folder === undefined && answers.folder === "remove")
				throw new Refusal(
					`${label} は、閉じるときに DevHub がフォルダを消すワークツリーではないので、消すフォルダがありません。フォルダを残して閉じてください。`,
				);
			const worktree =
				folder !== undefined && answers.folder === "remove"
					? worktreeRemoval(folder)
					: "keep";
			let read = await ports.closing().inspection(workspace.id, worktree);
			const open = (): readonly OpenCloseQuestion[] => {
				refuseLooseCommits(workspace, read, tree?.told ?? CLEAN);
				return openQuestions(folder, read, answers);
			};
			const before = open();
			if (before.length > 0) return { kind: "questions", questions: before };
			await leaveToClose(answers.by);
			const outcome = await dispatch({
				type: "request_close_workspace",
				workspaceId: workspace.id,
				worktree,
			});
			if (
				outcome.kind === "confirmation_required" &&
				outcome.purpose.kind === "workspace_close"
			) {
				read = outcome.purpose.inspection;
				const now = open();
				if (now.length > 0) return { kind: "questions", questions: now };
				await dispatch({
					type: "confirm_close_workspace",
					confirmationId: outcome.confirmationId,
				});
			}
			const still = model().workspace(workspace.id)?.close;
			if (still !== undefined)
				throw new Refusal(
					still.kind === "failed"
						? `${closeFailureLabel(still)} ワークスペースは開いたままで、それまでに行った処理はそのまま残ります。`
						: "閉じ終わらず、ワークスペースは開いたままです。",
				);
			return {
				kind: "closed",
				worktree:
					folder === undefined
						? "none"
						: worktree === "keep"
							? "kept"
							: "removed",
				busyTerminalProcesses: counted(read.terminalProcesses),
				discarded:
					read.unsavedEditors.kind === "unsaved"
						? read.unsavedEditors.tabs
						: [],
			};
		},
	};
}

function counted(resource: ResourceInspection): number {
	return resource.kind === "busy" ? resource.count : 0;
}
