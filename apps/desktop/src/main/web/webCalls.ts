/**
 * What a phone may ask of DevHub (`docs/web-ui.md`, "What a phone may do"):
 * the one list, each call by the bridge member the page spells, and what in
 * main it reaches. A call not on it is refused before anything runs.
 *
 * The rule the list keeps: **what the phone asks does what the desktop
 * does**. A call whose effect is drawn on the desktop (a sheet, a native
 * dialog, a file in the Editor) runs there all the same, and the page says
 * it happened on the desktop; no call on the list is refused because it came
 * from the phone, but two: a command line, unless it is a phone command
 * (below), and an Agent's goal (`conversation.command` of kind `goal`,
 * `PHONE_GOAL_REFUSAL`) — the phone gains no capability the desktop added
 * after it. What is not on the list is what the window's pages ask about
 * themselves (their layout, tooltips, pointer, focus), which the page
 * answers itself, and what has no carrier to the phone yet (a terminal,
 * dictation).
 *
 * Three kinds of entry:
 *
 * - `channel`: the window pages' own IPC handler for that channel, reached
 *   through `pageIpcHandler`. Only handlers that read nothing of their event
 *   are on this list — each was read to be sure — so they answer the phone
 *   exactly as they answer a page, and check their arguments as they do.
 * - `conversation`: the GUI conversations' work (`ConversationWork`), whose
 *   IPC handlers let in only the window's two pages; the phone reaches the
 *   work behind that check — all of it but attaching, which is the phone's
 *   own (`webConversations.ts`).
 * - `browser`: a Workspace's browser, by the Workspace, since the phone is
 *   no page host's page: what it is, and what its Agents may do with it.
 *
 * And `runCommandLine`, a press of the pages the phone shares run as its
 * command (`shell/window/runCommandLine.ts`): only the commands of
 * `PHONE_COMMANDS` (`model/phoneCommands.ts`), each the act of a call
 * already on the list, named alone (no words, no range, no `--help`).
 * Every other line is refused, saying so, before anything is read or run.
 */

import { CHANNELS } from "../../ipc/contract.js";
import { CONVERSATION_CHANNELS } from "../../ipc/conversation.js";
import type { LineAnswer } from "../../model/commandLine.js";
import type { CommandId } from "../../model/commands.js";
import {
	NOT_A_PHONE_COMMAND,
	phoneCommandOf,
} from "../../model/phoneCommands.js";
import type { AgentId } from "../../model/domain.js";
import type { ConversationWork } from "../shell/conversationIpc.js";

/** A call refused: never run, said to the page with this status. */
export class CallRefused extends Error {
	constructor(
		readonly status: number,
		message: string,
	) {
		super(message);
	}
}

/** Reads and asks answered by the window's own handlers. */
const CHANNEL_CALLS: Readonly<Record<string, string>> = {
	getSnapshot: CHANNELS.getSnapshot,
	replay: CHANNELS.replay,
	getAppearance: CHANNELS.getAppearance,
	getRepositoryStatus: CHANNELS.getRepositoryStatus,
	getUsageLimits: CHANNELS.getUsageLimits,
	getAgentProfiles: CHANNELS.getAgentProfiles,
	getOrchestratorBoard: CHANNELS.getOrchestratorBoard,
	agentActions: CHANNELS.agentActions,
	dispatch: CHANNELS.dispatch,
	runAgentAction: CHANNELS.runAgentAction,
	answerAgentFailure: CHANNELS.answerAgentFailure,
	openModal: CHANNELS.openModal,
	closeWorkspace: CHANNELS.closeWorkspace,
	continueAgent: CHANNELS.continueAgent,
	attachContainer: CHANNELS.attachContainer,
	answerEscalation: CHANNELS.answerEscalation,
	handleTrouble: CHANNELS.handleTrouble,
	sendOrchestratorRequest: CHANNELS.sendOrchestratorRequest,
	saveOrchestratorMemory: CHANNELS.saveOrchestratorMemory,
	sendOrchestratorInstruction: CHANNELS.sendOrchestratorInstruction,
	setAgentDirect: CHANNELS.setAgentDirect,
	endDirectTalk: CHANNELS.endDirectTalk,
	setAgentAccess: CHANNELS.setAgentAccess,
	resumeAgent: CHANNELS.resumeAgent,
	startOrchestrator: CHANNELS.startOrchestrator,
	restartOrchestrator: CHANNELS.restartOrchestrator,
	setOrchestratorMode: CHANNELS.setOrchestratorMode,
	recheckOrchestrator: CHANNELS.recheckOrchestrator,
	readEndedConversation: CHANNELS.readEndedConversation,
	routeOrchestratorFork: CHANNELS.routeOrchestratorFork,
	dropOrchestratorFork: CHANNELS.dropOrchestratorFork,
	moveOrchestratorTask: CHANNELS.moveOrchestratorTask,
	setOrchestratorTaskPinned: CHANNELS.setOrchestratorTaskPinned,
	orchestratorTaskWorktrees: CHANNELS.orchestratorTaskWorktrees,
	deleteOrchestratorTask: CHANNELS.deleteOrchestratorTask,
	runTaskCommand: CHANNELS.runTaskCommand,
	openOrchestratorFile: CHANNELS.openOrchestratorFile,
	openLinkedFile: CHANNELS.openLinkedFile,
	openFileInBrowser: CHANNELS.openFileInBrowser,
	devhubSessionAgent: CHANNELS.devhubSessionAgent,
	devhubClosed: CHANNELS.devhubClosed,
	saveSlidesPdf: CHANNELS.saveSlidesPdf,
	saveSlideImages: CHANNELS.saveSlideImages,
	resolveEscalationPaths: CHANNELS.resolveEscalationPaths,
	readEscalationEmbed: CHANNELS.readEscalationEmbed,
	escalationEmbedSignature: CHANNELS.escalationEmbedSignature,
	resolveItemKinds: CHANNELS.resolveItemKinds,
};

/**
 * The conversations' channels the phone does not reach as calls: attaching
 * is its stream's (`webServer.ts`), and the rest are main's pushes.
 */
const NOT_CALLS: ReadonlySet<string> = new Set([
	"attach",
	"detach",
	"events",
	"port",
	"restarted",
]);

/** Conversation work the phone may reach, by the call the page spells (`conversation.<name>`). */
const CONVERSATION_CALLS: Readonly<Record<string, string>> = Object.fromEntries(
	Object.entries(CONVERSATION_CHANNELS)
		.filter(([name]) => !NOT_CALLS.has(name))
		.map(([name, channel]) => [`conversation.${name}`, channel]),
);

/** The pushes a phone's stream carries, by the window's channel. */
export const WEB_PUSHES: ReadonlySet<string> = new Set([
	CHANNELS.snapshotChanged,
	CHANNELS.appearanceChanged,
	CHANNELS.repositoryStatusChanged,
	CHANNELS.usageLimitsChanged,
	CHANNELS.agentProfilesChanged,
	CHANNELS.agentActionsChanged,
	CHANNELS.orchestratorBoardChanged,
	CHANNELS.themeChanged,
]);

export interface WebCallTargets {
	/** The window's handler for an invoke channel (`pageIpcHandler`). */
	handler(
		channel: string,
	): ((event: never, ...args: unknown[]) => unknown) | undefined;
	/** The conversations' work, once the Agents are wired. */
	conversationWork(): ConversationWork | undefined;
	/**
	 * The escalations a phone's page has an unsent answer for, by its
	 * stream: held for the person with the window's own
	 * (`OrchestratorService.setTyping`). Empty, or the stream closed, lets
	 * them go.
	 */
	escalationDrafts(stream: string, ids: readonly number[]): void;
	/** What Copy Link (or Copy Markdown Link) copies for a `devhub:` link: copied by the phone, to its own clipboard. */
	devhubLinkText(link: string, markdown: boolean): string;
	/**
	 * One of `PHONE_COMMANDS`, run as its key runs it and waited for:
	 * refused and why when it has nothing to act on, rejected when it fails.
	 */
	runCommand(id: CommandId): Promise<LineAnswer | null>;
}

/** What a phone's request stands for to a handler: no page of the window. */
const PHONE_EVENT = Object.freeze({ sender: null, senderFrame: null });

/**
 * Run one call from a phone, or refuse it. Attaching and detaching are not
 * here: they are the stream's (`webServer.ts`).
 */
export async function runWebCall(
	targets: WebCallTargets,
	call: string,
	args: readonly unknown[],
): Promise<unknown> {
	// Own keys only: `toString` is no call.
	const channel = Object.hasOwn(CHANNEL_CALLS, call)
		? CHANNEL_CALLS[call]
		: undefined;
	if (channel !== undefined) {
		const handler = targets.handler(channel);
		if (handler === undefined)
			throw new CallRefused(503, "DevHub はまだ起動中です。");
		return await handler(PHONE_EVENT as never, ...args);
	}
	const work = Object.hasOwn(CONVERSATION_CALLS, call)
		? CONVERSATION_CALLS[call]
		: undefined;
	if (work !== undefined) {
		const [agentId, ...rest] = args;
		if (typeof agentId !== "string" || agentId === "")
			throw new CallRefused(400, "A conversation request names an Agent.");
		if (call === "conversation.command" && isGoalCommand(rest[0]))
			throw new CallRefused(403, PHONE_GOAL_REFUSAL);
		const run = targets.conversationWork()?.get(work);
		if (run === undefined)
			throw new CallRefused(503, "DevHub はまだ起動中です。");
		return await run(agentId as AgentId, ...rest);
	}
	if (call === "runCommandLine") {
		const [line] = args;
		if (typeof line !== "string")
			throw new CallRefused(400, "A command line is a string.");
		// The whole line is the command's name, or it is refused: no words,
		// no range, no `--help` reach anything.
		const command = phoneCommandOf(line);
		if (command === undefined)
			return { kind: "refused", why: NOT_A_PHONE_COMMAND } satisfies LineAnswer;
		return await targets.runCommand(command.id);
	}
	if (call === "devhubLinkText") {
		const [link, markdown] = args;
		if (typeof link !== "string")
			throw new CallRefused(400, "A link to copy is a devhub: link.");
		return targets.devhubLinkText(link, markdown === true);
	}
	throw new CallRefused(403, `${call} is not available on the phone.`);
}

/**
 * An Agent's goal is set, paused, resumed and cleared on the desktop only:
 * the phone's surface gains no capability, and the goal came after it
 * (`docs/web-ui.md`, "What a phone may do"). Its ordinary messages are sent
 * as before.
 */
export const PHONE_GOAL_REFUSAL =
	"エージェントの目標 (/goal) の設定・一時停止・再開・取り消しはスマートフォンからはできません。デスクトップの DevHub で、そのエージェントの入力欄の /goal か、入力欄の上の目標のボタンから行ってください。ふつうのメッセージはスマートフォンからもこれまでどおり送れます。";

function isGoalCommand(wire: unknown): boolean {
	return (
		typeof wire === "object" &&
		wire !== null &&
		(wire as { readonly kind?: unknown }).kind === "goal"
	);
}

/** Every call the page may name, for the doc and the tests. */
export const WEB_CALLS: readonly string[] = [
	...Object.keys(CHANNEL_CALLS),
	...Object.keys(CONVERSATION_CALLS),
	"setEscalationDrafts",
	"devhubLinkText",
	"runCommandLine",
	"conversation.attach",
	"conversation.detach",
];
