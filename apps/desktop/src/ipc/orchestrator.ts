/**
 * What the pages ask of the Orchestrator, and what main tells them of it
 * (`docs/orchestrator.md`): the person's own acts, the desktop's and the
 * phone's. What a command of an Agent's does is not here (`devhub --tell`).
 */

import {
	type TaskId,
	type EscalationId,
	type TroubleId,
} from "../model/orchestrationIds.js";
import { isTroubleButton, type TroubleButton } from "../model/troubles.js";
import type { ConversationEvent } from "../model/conversation.js";
import type { AgentId, WorkspaceId } from "../model/ids.js";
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
	either,
	flag,
	listOf,
	optional,
	record,
	such,
	type Take,
	type Taken,
	takes,
	text,
	upTo,
	task,
	escalation,
	trouble,
	workspace,
} from "./takes.js";

/** Just ahead of an open task, or just behind it. */
const besideTask: Take<BesideTask> = either(
	"a place beside a task",
	record({ before: task }),
	record({ after: task }),
);

/**
 * A task's ended agent's conversation (`readEndedConversation`): its events,
 * folded as a live one's are, or why DevHub cannot read it without its CLI.
 */
export type EndedConversationWire =
	| {
			readonly kind: "events";
			readonly events: readonly ConversationEvent[];
	  }
	| { readonly kind: "unreadable"; readonly reason: string };

/**
 * A picture the person attached to their words (an instruction, an answer):
 * its name and its own bytes, kept once in main (`personPictures.ts`). On
 * the phone's wire the bytes travel as `{ "$bytes": … }` (`webWire.ts`).
 */
export type PictureUpload = Taken<typeof picture>;
const picture = record({ name: text, bytes });

/** One grant of one of a Workspace's Agents, changed by the person. */
const accessChange = record({
	agentId: agent,
	grant: by(isAgentGrant, "a grant of an Agent's"),
	on: flag,
});

/** A delivery's fork, by its key. */
const fork = such(text, isForkKey, "a fork's key");

/** What the person tells the Orchestrator. */
const words = upTo(REQUEST_LIMIT);

/** What the Orchestrator screen does, and its row's and its Agents' own acts. */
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
	 * The person's handling of a trouble (one of the buttons it offers,
	 * `troubleButtons`, done in main; their words go by the task's bar):
	 * `Troubles.handleTrouble`.
	 */
	handleTrouble: call<(id: TroubleId, how: TroubleButton) => void>({
		heard: takes(
			["id", trouble],
			["how", by(isTroubleButton, "one of a trouble's buttons")],
		),
		phone: "acts",
	}),
	/**
	 * A task's stopped agent clicked (再開できる): brought back on its
	 * conversation, by the path `agent resume <id>` takes, and jumped to.
	 * The person's own act: never refused for the run queue, and it counts.
	 * Resolves with the agent now running it.
	 */
	resumeAgent: call<(agentId: AgentId) => string | undefined>({
		heard: takes(["agentId", agent]),
		phone: "acts",
	}),
	/**
	 * Direct talk on or off for an agent the orchestrator manages, from its
	 * pane's switch: the person's own act.
	 */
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
	 * A task's ended agent's conversation, read from its stored session
	 * without starting its CLI; sending needs `resumeAgent`.
	 */
	readEndedConversation: call<(agentId: AgentId) => EndedConversationWire>({
		heard: takes(["agentId", agent]),
		phone: "reads",
	}),
	/** Start the orchestrator from `[orchestrator]`, as the board's button does. */
	startOrchestrator: call<() => void>({ heard: nothing, phone: "acts" }),
	/**
	 * The Orchestrator row's メインリーダーを再起動 (`clean` false: its
	 * session again, the same conversation) and
	 * メインリーダーをクリーン再起動 (true: asked first, then a new
	 * session, `devhub.init` delivered). See `main/orchestrator/restart.ts`.
	 */
	restartOrchestrator: call<(clean: boolean) => void>({
		heard: takes(["clean", flag]),
		phone: "acts",
	}),
	/** Full, saving or off (`main/orchestrator/mode.ts`): the person's choice. */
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
	 * 取り消し: drop a waiting delivery, or a failed one held — logged as
	 * `dropped` (`person`). The person's own words are asked about first,
	 * in a native dialog.
	 */
	dropOrchestratorFork: call<(key: string) => void>({
		heard: takes(["key", fork]),
		phone: "acts",
	}),
	/** Move a graph task above or below another open task in the plan order. */
	moveOrchestratorTask: call<(task: TaskId, place: BesideTask) => void>({
		heard: takes(["task", task], ["place", besideTask]),
		phone: "acts",
	}),
	/**
	 * A node's pin (`TaskWire.pinned`): its deliveries and its start go as
	 * in full whatever the mode, past every cap, and count toward them.
	 */
	setOrchestratorTaskPinned: call<(task: TaskId, pinned: boolean) => void>({
		heard: takes(["task", task], ["pinned", flag]),
		phone: "acts",
	}),
	/**
	 * The worktrees 「タスクとワークツリーを削除」 would remove with the task
	 * (`main/orchestrator/taskDeletion.ts`): offered on its right-click only when
	 * there is one.
	 */
	orchestratorTaskWorktrees: call<(task: TaskId) => readonly string[]>({
		heard: takes(["task", task]),
		phone: "reads",
	}),
	/**
	 * 「タスクを削除」 / 「タスクとワークツリーを削除」 (`delete_task`,
	 * `delete_task_and_worktree`): main asks first, on the desktop, then
	 * stops its agents, drops the task and removes its worktrees when
	 * `worktree`. Settles when done or cancelled; a failure rejects, in words.
	 */
	deleteOrchestratorTask: call<(task: TaskId, worktree: boolean) => void>({
		heard: takes(["task", task], ["worktree", flag]),
		phone: "acts",
	}),
	/**
	 * An extension's task entry (`command.task`) on a task, from its action
	 * area: main builds the task's context and runs the entry's subcommand
	 * (`model/taskCommands.ts`); one not offered on it is refused.
	 */
	runTaskCommand: call<(task: TaskId, repository: string, id: string) => void>({
		heard: takes(["task", task], ["repository", text], ["id", text]),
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
	 * A task's popover: the person's instruction about the task, in their
	 * words and pictures: the task's `instruction`, sent by the loop to its
	 * member, logged as their decision.
	 */
	sendOrchestratorInstruction: call<
		(task: TaskId, text: string, pictures?: readonly PictureUpload[]) => void
	>({
		heard: takes(
			["task", task],
			["text", words],
			["pictures", optional(listOf(picture))],
		),
		phone: "acts",
	}),
	/** `Cmd+Q +` / the palette: open the board's request composer. */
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
