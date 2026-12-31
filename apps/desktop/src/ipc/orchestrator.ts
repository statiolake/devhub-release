/**
 * What the pages ask of the Orchestrator, and what main tells them of it
 * (`docs/orchestrator.md`): the person's own acts, the desktop's and the
 * phone's. What a command of an Agent's does is not here (`devhub --tell`).
 */

import type { ExtensionKey } from "../model/extensionKey.js";
import type {
	AgentId,
	EscalationId,
	TaskId,
	TroubleId,
	WorkspaceId,
} from "../model/ids.js";
import { isTroubleButton, type TroubleButton } from "../model/troubles.js";
import type { ConversationEvent } from "../model/conversation.js";
import { isForkKey } from "../model/forkWait.js";
import { isAgentGrant } from "../model/grants.js";
import {
	isOrchestratorMode,
	type OrchestratorMode,
} from "../model/orchestratorModes.js";
import type { BesideTask } from "../model/priority.js";
import { REQUEST_LIMIT } from "../model/tasks.js";
import { call, family, nothing, push } from "./calls.js";
import {
	agent,
	by,
	bytes,
	escalation,
	extensionKey,
	flag,
	kindsOf,
	listOf,
	optional,
	record,
	such,
	type Taken,
	takes,
	task,
	text,
	trouble,
	upTo,
	workspace,
} from "./takes.js";

const besideTask = kindsOf<BesideTask, "kind">("kind", {
	before: { taskId: task },
	after: { taskId: task },
});

/**
 * Its events, folded as a live one's are, or why DevHub cannot read it without
 * its CLI.
 */
export type EndedConversationWire =
	| {
			readonly kind: "events";
			readonly events: readonly ConversationEvent[];
	  }
	| { readonly kind: "unreadable"; readonly reason: string };

/** Its name and its own bytes, kept once in main (`personPictures.ts`). */
export type PictureUpload = Taken<typeof picture>;
const picture = record({ name: text, bytes });

const accessChange = record({
	agentId: agent,
	grant: by(isAgentGrant, "a grant of an Agent's"),
	on: flag,
});

const fork = such(text, isForkKey, "a fork's key");

const words = upTo(REQUEST_LIMIT);

export const ORCHESTRATOR_CALLS = family("orchestrator", {
	/**
	 * The person's answer to an escalation. **The only way an answer is
	 * written**: no `devhub --tell` command reaches it.
	 */
	answerEscalation: call<
		(
			id: EscalationId,
			markdown: string,
			choice?: string,
			pictures?: readonly PictureUpload[],
		) => void
	>({
		heard: takes(
			["id", escalation],
			["markdown", text],
			["choice", optional(text)],
			["pictures", optional(listOf(picture))],
		),
		phone: "acts",
	}),
	/**
	 * One of the buttons it offers (`troubleButtons`), done in main; the person's
	 * words go by the task's bar.
	 */
	handleTrouble: call<(id: TroubleId, how: TroubleButton) => void>({
		heard: takes(
			["id", trouble],
			["how", by(isTroubleButton, "one of a trouble's buttons")],
		),
		phone: "acts",
	}),
	/**
	 * A task's stopped agent clicked (再開できる): brought back on its conversation,
	 * by the path `agent resume <id>` takes, and jumped to. Resolves with the
	 * agent now running it.
	 */
	resumeAgent: call<(agentId: AgentId) => string | undefined>({
		heard: takes(["agentId", agent]),
		phone: "acts",
	}),
	/** From its pane's switch: the person's own act. */
	setAgentDirect: call<(agentId: AgentId, on: boolean) => void>({
		heard: takes(["agentId", agent], ["on", flag]),
		phone: "acts",
	}),
	/**
	 * Direct talk ended from the board, where the agent's composer is not in
	 * view: what it holds stays there, unsent, and a notice says so when it
	 * holds anything (its pane's switch sends it first instead).
	 */
	endDirectTalk: call<(agentId: AgentId) => void>({
		heard: takes(["agentId", agent]),
		phone: "acts",
	}),
	/**
	 * What a Workspace's Agents may do with its browser or its terminals,
	 * from the status bar (the window's or the phone's sheet): the
	 * person's own act. The snapshot says it back (`WorkspaceWire.agentAccess`).
	 */
	setAgentAccess: call<
		(workspaceId: WorkspaceId, change: Taken<typeof accessChange>) => void
	>({
		heard: takes(["workspaceId", workspace], ["change", accessChange]),
		phone: "acts",
	}),
	/**
	 * Read from its stored session without starting its CLI; sending needs
	 * `resumeAgent`.
	 */
	readEndedConversation: call<(agentId: AgentId) => EndedConversationWire>({
		heard: takes(["agentId", agent]),
		phone: "reads",
	}),
	/** Start the orchestrator from `[orchestrator]`, as the board's button does. */
	startOrchestrator: call<() => void>({ heard: nothing, phone: "acts" }),
	/**
	 * The Orchestrator row's 「Orchestrator を再起動」 (`clean` false) and
	 * 「Orchestrator をクリーン再起動…」 (true): `main/orchestrator/restart.ts`
	 * says what each does.
	 */
	restartOrchestrator: call<(clean: boolean) => void>({
		heard: takes(["clean", flag]),
		phone: "acts",
	}),
	setOrchestratorMode: call<(mode: OrchestratorMode) => void>({
		heard: takes(["mode", by(isOrchestratorMode, "full, saving or off")]),
		phone: "acts",
	}),
	/**
	 * 「一括再確認」, the person back to work: every escalation an agent
	 * raised re-checked by its raiser, and the plan reviewed now
	 * (`Escalations.recheck`, as `orchestrator recheck`).
	 */
	recheckOrchestrator: call<() => void>({ heard: nothing, phone: "acts" }),
	/**
	 * A fork that failed: send its delivery to the orchestrator itself now,
	 * rather than when its hold runs out (`forks.ts`, `FAILED_HOLD_MS`).
	 */
	routeOrchestratorFork: call<(key: string) => void>({
		heard: takes(["key", fork]),
		phone: "acts",
	}),
	/**
	 * 取り消し: drop a waiting delivery, or a failed one held. The person's own
	 * words are asked about first, in a native dialog.
	 */
	dropOrchestratorFork: call<(key: string) => void>({
		heard: takes(["key", fork]),
		phone: "acts",
	}),
	moveOrchestratorTask: call<(taskId: TaskId, place: BesideTask) => void>({
		heard: takes(["task", task], ["place", besideTask]),
		phone: "acts",
	}),
	setOrchestratorTaskPinned: call<(taskId: TaskId, pinned: boolean) => void>({
		heard: takes(["task", task], ["pinned", flag]),
		phone: "acts",
	}),
	/**
	 * The worktrees 「タスクとワークツリーを削除」 would remove with the task
	 * (`main/orchestrator/taskDeletion.ts`).
	 */
	orchestratorTaskWorktrees: call<(taskId: TaskId) => readonly string[]>({
		heard: takes(["task", task]),
		phone: "reads",
	}),
	/**
	 * 「タスクを削除」 / 「タスクとワークツリーを削除」 (`delete_task`, `delete_task_and_worktree`;
	 * docs/orchestrator.md, "Deleting a task"). Settles when done or cancelled;
	 * a failure rejects, in words.
	 */
	deleteOrchestratorTask: call<(taskId: TaskId, worktree: boolean) => void>({
		heard: takes(["task", task], ["worktree", flag]),
		phone: "acts",
	}),
	/**
	 * An extension's task entry (`command.task`) on a task, from its action
	 * area: main builds the task's context and runs the entry's subcommand
	 * (`model/taskCommands.ts`); one not offered on it is refused.
	 */
	runTaskCommand: call<
		(taskId: TaskId, repository: ExtensionKey, id: string) => void
	>({
		heard: takes(["task", task], ["repository", extensionKey], ["id", text]),
		phone: "acts",
	}),
	/** The board's +: a 待機 task from the person's words, sent to the orchestrator. */
	sendOrchestratorRequest: call<(text: string) => void>({
		heard: takes([
			"text",
			such(words, (given) => given.trim() !== "", "a request's words"),
		]),
		phone: "acts",
	}),
	/**
	 * From the task's popover: sent by the loop to its member
	 * (`Task.instruction`), logged as the person's decision.
	 */
	sendOrchestratorInstruction: call<
		(taskId: TaskId, text: string, pictures?: readonly PictureUpload[]) => void
	>({
		heard: takes(
			["task", task],
			["text", words],
			["pictures", optional(listOf(picture))],
		),
		phone: "acts",
	}),
	/** `orchestrator_request` / the palette: open the board's request composer. */
	onOpenOrchestratorRequest: push<undefined>(),
	/**
	 * The person's edit of the leader's memory (the board's `memory`): its
	 * text, one lesson a line, made on the list whose digest was `digest`.
	 * Refused, in their words, when the list changed meanwhile or the text
	 * does not fit.
	 */
	saveOrchestratorMemory: call<(text: string, digest: string) => void>({
		heard: takes(["text", words], ["digest", text]),
		phone: "acts",
	}),
	/** 「リーダーの記憶…」 from the command line: open the board's memory editor. */
	onOpenOrchestratorMemory: push<undefined>(),
});
