/**
 * The window document's side of the GUI Agents' conversations, in main.
 *
 * Only that page may attach, and it is sent the events of exactly the
 * conversations it attached. A person's words arrive here as the person's:
 * the page cannot claim to be an injection, which is the queue's alone.
 */

import type { IpcMainInvokeEvent, WebContents } from "electron";
import { requestFailure, type PageIpc } from "../pageIpc.js";
import {
	CONVERSATION_CHANNELS,
	type ConversationAttachReply,
	type ConversationCommandWire,
	type EmbedFileWire,
} from "../../ipc/conversation.js";
import {
	attachedImages,
	entryId,
	pendingId,
	type ConversationEvent,
	type ImageRef,
	type PendingId,
	type RewindOutcome,
} from "../../model/conversation.js";
import {
	isCliSetting,
	type CliDefaults,
	type CliSetting,
} from "../../model/cliDefaults.js";
import type { GoalRequest } from "../../model/goal.js";
import type { AgentProfileChoice } from "../../model/profileChoices.js";
import type { AgentId, AgentPresentation } from "../../model/domain.js";
import { sessionScope } from "../agent/conversation/resume.js";
import type {
	ConversationCommand,
	SettingName,
} from "../agent/conversation/protocolAdapter.js";
import type { AgentDrafts } from "../agent/conversation/drafts.js";
import type { FileSelection } from "../cli/fileSelection.js";
import { fileSelection } from "../agent/conversation/pathLinks.js";
import type { GuiConversations } from "./agentWiring.js";
import type { PastSessionWire } from "../../ipc/contract.js";

export interface ConversationIpcOptions {
	readonly pageIpc: Pick<PageIpc, "handle">;
	/** When the queued events are sent: after this turn of the loop (`setImmediate`); tests pass their own. */
	readonly defer?: (send: () => void) => void;
	readonly conversations: GuiConversations;
	/** Each GUI Agent's unsent draft, handed out with the attachment and kept as the page reports it. */
	readonly drafts: AgentDrafts;
	/**
	 * The window's document, the one page that draws conversations, once it
	 * exists: what attaches, and is sent their events and words.
	 */
	readonly page: () => WebContents | undefined;
	/** Ask the model to carry an Agent on in the other presentation, resuming this session. */
	readonly continueIn: (
		agentId: AgentId,
		presentation: AgentPresentation,
		session: string | undefined,
	) => Promise<unknown>;
	/** Ask the model to restart an Agent's session: the one way the Sidebar and the chord go too. */
	readonly restart: (agentId: AgentId) => Promise<unknown>;
	/** The profiles the Agent can be switched to (`ConversationApi.profileChoices`). */
	readonly profileChoices: (agentId: AgentId) => readonly AgentProfileChoice[];
	/** The same restart, from another profile of its CLI (`ConversationApi.switchProfile`). */
	readonly switchProfile: (
		agentId: AgentId,
		profileId: string,
	) => Promise<unknown>;
	/**
	 * `/resume` on a session of another worktree of the Agent's repository:
	 * gone on with there, in a new Agent, and this one left as it is.
	 */
	readonly resumeElsewhere: (
		agentId: AgentId,
		session: PastSessionWire,
	) => Promise<unknown>;
	/** The session a terminal Agent's CLI is in (`AgentWiring.terminalSession`). */
	readonly terminalSession: (agentId: AgentId) => Promise<string>;
	/** The answer to Claude's 5-hour-limit question (`claudeBilling.ts`). */
	readonly answerApiAsk: (agentId: AgentId, choice: "api" | "wait") => void;
	/** Which of a conversation's path candidates are files on the Agent's machine (`resolvePathCandidates`). */
	readonly resolvePaths: (
		agentId: AgentId,
		cwd: string | undefined,
		paths: readonly string[],
	) => Promise<readonly (string | null)[]>;
	/** A file a conversation embeds, read from the Agent's machine (`readEmbedFile`). */
	readonly readEmbedFile: (
		agentId: AgentId,
		path: unknown,
	) => Promise<EmbedFileWire | null>;
	/** What changes when that file does (`embedSignature`). */
	readonly embedSignature: (
		agentId: AgentId,
		path: unknown,
	) => Promise<string | null>;
	/** Open a file a conversation links to, in the editor `routeAgentOpen` says. */
	readonly openFile: (
		agentId: AgentId,
		path: string,
		selection: FileSelection | undefined,
		over: boolean,
	) => Promise<void>;
	/** The defaults of the Agent's CLI's new sessions (`ConversationApi.cliDefaults`). */
	readonly cliDefaults: (agentId: AgentId) => CliDefaults | undefined;
	/** Change one in DevHub's settings (`ConversationApi.setCliDefault`). */
	readonly setCliDefault: (
		agentId: AgentId,
		which: CliSetting,
		value: string,
	) => Promise<void>;
	/**
	 * The person sent an Agent a message from its composer: the one door that
	 * is theirs alone (`agent send` and the injections submit elsewhere). The
	 * orchestrator watches it (`OrchestratorService.personSent`). What it
	 * returns goes before their words, in the same message (direct talk's
	 * notice).
	 */
	readonly personSent?: (agentId: AgentId) => string | undefined;
	/**
	 * The pages' ports to the conversation engine (`agentEngine/pagePorts.ts`),
	 * for the conversations it runs (`ConversationHandle.pagePort`).
	 */
	readonly pagePorts?: PagePorts;
}

/** Each page's port to the conversation engine, handed out as `attach` needs one. */
export interface PagePorts {
	/** The engine generation `page` has a port to, handed out now if it has none to this one. */
	portFor(page: WebContents): number;
	/** The page went away: its port is let go of. */
	gone(page: WebContents): void;
	/** The engine was replaced: pages attach again. */
	onReplaced(listener: () => void): void;
}

/**
 * What each conversation request does once its sender has been let in: the
 * work of a channel, by channel, for the phone's page (`web/webCalls.ts`),
 * which reaches the same work without being one of the window's pages.
 */
export type ConversationWork = ReadonlyMap<
	string,
	(agentId: AgentId, ...rest: unknown[]) => Promise<unknown>
>;

export function registerConversationIpc(
	options: ConversationIpcOptions,
): ConversationWork {
	const works = new Map<
		string,
		(agentId: AgentId, ...rest: unknown[]) => Promise<unknown>
	>();
	const attached = new Set<AgentId>();

	/**
	 * The page no longer has the Agent's held messages open: none of them is
	 * being changed any more (`AgentConversation.stopEditingAll`), so they are
	 * written in their turn rather than waiting for an edit nobody can finish.
	 */
	const letGoOfEdits = (agentId: AgentId) =>
		options.conversations.registry.get(agentId)?.stopEditingAll();
	/** Each page, watched once: its going away, crashing or loading afresh detaches it from everything. */
	const watched = new WeakSet<WebContents>();
	const watch = (page: WebContents) => {
		if (watched.has(page)) return;
		watched.add(page);
		const gone = () => {
			for (const agentId of attached) letGoOfEdits(agentId);
			attached.clear();
			options.pagePorts?.gone(page);
		};
		page.once("destroyed", gone);
		page.on("render-process-gone", gone);
		page.on("did-start-navigation", (details) => {
			if (details.isMainFrame && !details.isSameDocument) gone();
		});
	};

	/**
	 * The events not yet sent, sent together once this turn of the loop is
	 * over (`ConversationEventBatch`). Order is kept: one queue for every
	 * Agent. An attachment's answer can overtake the events queued before it
	 * was read; each of those is already in the snapshot it answered with, and
	 * the page drops it by its revision.
	 */
	let queued: [AgentId, number, ConversationEvent][] = [];
	const flush = () => {
		const batch = queued;
		queued = [];
		const page = options.page();
		// A page that went away took its attachments with it; the one that
		// replaces it attaches afresh.
		if (page === undefined || page.isDestroyed()) {
			attached.clear();
			return;
		}
		page.send(CONVERSATION_CHANNELS.events, batch);
	};
	options.conversations.registry.onEvent((agentId, revision, event) => {
		if (!attached.has(agentId)) return;
		if (queued.length === 0) (options.defer ?? setImmediate)(flush);
		queued.push([agentId, revision, event]);
	});

	// A new engine replayed every conversation: the page attaches afresh.
	options.pagePorts?.onReplaced(() => {
		const page = options.page();
		if (page === undefined || page.isDestroyed()) return;
		page.send(CONVERSATION_CHANNELS.restarted);
	});

	/**
	 * Every request: from the window's document, about an
	 * Agent. Its failures are named where every IPC failure is (`pageIpc`),
	 * and for the phone, which reaches `works` without IPC, by the same
	 * `requestFailure`.
	 */
	const handle = <T>(
		channel: string,
		work: (agentId: AgentId, ...rest: unknown[]) => Promise<T> | T,
	) => {
		works.set(channel, async (agentId, ...rest) => {
			try {
				return await work(agentId, ...rest);
			} catch (error: unknown) {
				throw requestFailure(error, channel);
			}
		});
		options.pageIpc.handle(
			channel,
			async (
				event: IpcMainInvokeEvent,
				agentId: unknown,
				...rest: unknown[]
			) => {
				const from = event.sender;
				if (from !== options.page()) {
					throw new Error(
						"only the window's document reaches the GUI Agents' conversations",
					);
				}
				if (typeof agentId !== "string")
					throw new Error("a conversation request names no Agent");
				return await work(agentId as AgentId, ...rest);
			},
		);
	};

	handle(
		CONVERSATION_CHANNELS.attach,
		async (agentId): Promise<ConversationAttachReply> => {
			const page = options.page();
			if (page === undefined)
				throw new Error("the window's document went away while it attached");
			watch(page);
			const conversation = await options.conversations.of(agentId);
			// Subscribed before the snapshot is taken, so no event can fall between
			// them; the page drops what the snapshot already holds by its revision.
			attached.add(agentId);
			const draft = options.drafts.get(agentId);
			if (conversation.pagePort && options.pagePorts !== undefined) {
				return { port: options.pagePorts.portFor(page), draft };
			}
			return { ...(await conversation.snapshot()), draft };
		},
	);

	handle(CONVERSATION_CHANNELS.detach, (agentId) => {
		attached.delete(agentId);
		letGoOfEdits(agentId);
	});

	handle(CONVERSATION_CHANNELS.saveDraft, (agentId, text) => {
		if (typeof text !== "string")
			throw new Error(`${JSON.stringify(text)} is not a draft`);
		options.drafts.set(agentId, text);
	});

	handle(CONVERSATION_CHANNELS.continueInTerminal, async (agentId) => {
		// Before the CLI names a session (its first turn) there is nothing to
		// resume: the terminal Agent starts a new one, in the same place.
		const session = await options.conversations.session(agentId);
		await options.continueIn(agentId, "tui", session);
	});

	handle(CONVERSATION_CHANNELS.answerApiAsk, (agentId, choice) => {
		if (choice !== "api" && choice !== "wait")
			throw new Error(
				`${JSON.stringify(choice)} is not an answer to the 5-hour limit`,
			);
		options.answerApiAsk(agentId, choice);
	});

	handle(CONVERSATION_CHANNELS.continueInGui, async (agentId) => {
		const session = await options.terminalSession(agentId);
		await options.continueIn(agentId, "gui", session);
	});

	handle(CONVERSATION_CHANNELS.restartSession, async (agentId) => {
		await options.restart(agentId);
	});

	handle(CONVERSATION_CHANNELS.listSessions, (agentId, scope) =>
		options.conversations.pastSessions(agentId, sessionScope(scope)),
	);

	handle(CONVERSATION_CHANNELS.previewSession, (agentId, session, cwd) => {
		if (typeof session !== "string" || typeof cwd !== "string")
			throw new Error("a preview names no session and directory");
		return options.conversations.previewSession(agentId, session, cwd);
	});

	handle(CONVERSATION_CHANNELS.resumeSession, (agentId, session) => {
		if (typeof session !== "string")
			throw new Error(`${JSON.stringify(session)} is not a session to resume`);
		return options.conversations.resume(agentId, session);
	});

	handle(
		CONVERSATION_CHANNELS.resumeSessionElsewhere,
		async (agentId, session) => {
			await options.resumeElsewhere(agentId, pastSessionWire(session));
		},
	);

	handle(CONVERSATION_CHANNELS.mcpSignIn, (agentId, server) => {
		if (typeof server !== "string")
			throw new Error(`${JSON.stringify(server)} is not an MCP server`);
		return options.conversations.signIn(agentId, server);
	});

	handle(CONVERSATION_CHANNELS.mcpSignInInput, (agentId, text) => {
		if (typeof text !== "string")
			throw new Error(`${JSON.stringify(text)} is not a line to type`);
		return options.conversations.signInInput(agentId, text);
	});

	handle(CONVERSATION_CHANNELS.mcpSignInCancel, (agentId) =>
		options.conversations.cancelSignIn(agentId),
	);

	handle(CONVERSATION_CHANNELS.mcpSignInDismiss, (agentId) =>
		options.conversations.dismissSignIn(agentId),
	);

	handle(CONVERSATION_CHANNELS.resolvePaths, (agentId, cwd, paths) => {
		if (cwd !== undefined && typeof cwd !== "string")
			throw new Error(`${JSON.stringify(cwd)} is not a directory`);
		if (
			!Array.isArray(paths) ||
			!paths.every((path): path is string => typeof path === "string")
		)
			throw new Error(`${JSON.stringify(paths)} is not a list of paths`);
		return options.resolvePaths(agentId, cwd, paths);
	});

	// The path is checked where it is read (`embedPath`): absolute, and a
	// type an embed draws.
	handle(CONVERSATION_CHANNELS.readEmbedFile, (agentId, path) =>
		options.readEmbedFile(agentId, path),
	);
	handle(CONVERSATION_CHANNELS.embedSignature, (agentId, path) =>
		options.embedSignature(agentId, path),
	);

	handle(CONVERSATION_CHANNELS.openFile, (agentId, path, range, over) => {
		if (typeof path !== "string" || !path.startsWith("/"))
			throw new Error(`${JSON.stringify(path)} is not a file to open`);
		return options.openFile(agentId, path, fileSelection(range), over === true);
	});

	handle(CONVERSATION_CHANNELS.cliDefaults, (agentId) =>
		options.cliDefaults(agentId),
	);

	handle(CONVERSATION_CHANNELS.profileChoices, (agentId) =>
		options.profileChoices(agentId),
	);

	handle(CONVERSATION_CHANNELS.switchProfile, async (agentId, profileId) => {
		if (typeof profileId !== "string")
			throw new Error(`${JSON.stringify(profileId)} is not a profile`);
		await options.switchProfile(agentId, profileId);
	});

	handle(CONVERSATION_CHANNELS.setCliDefault, (agentId, which, value) => {
		if (!isCliSetting(which))
			throw new Error(`${JSON.stringify(which)} has no default to set`);
		if (typeof value !== "string")
			throw new Error(`${JSON.stringify(value)} is not a ${String(which)}`);
		return options.setCliDefault(agentId, which, value);
	});

	handle(
		CONVERSATION_CHANNELS.rewind,
		async (agentId, message): Promise<RewindOutcome> => {
			if (typeof message !== "string") {
				throw new Error(
					`${JSON.stringify(message)} is not a message to rewind to`,
				);
			}
			const conversation = await options.conversations.of(agentId);
			return conversation.rewind(entryId(message));
		},
	);

	handle(CONVERSATION_CHANNELS.command, async (agentId, wire) => {
		const request = requestFrom(wire);
		const conversation = await options.conversations.of(agentId);
		switch (request.kind) {
			case "set-setting":
				return conversation.configure(request.which, request.id);
			case "submit": {
				const notice = options.personSent?.(agentId);
				return conversation.submit(
					notice === undefined ? request.text : `${notice}\n\n${request.text}`,
					request.images,
				);
			}
			case "start-editing-pending":
				return conversation.startEditingPending(request.pending);
			case "edit-pending":
				return conversation.editPending(request.pending, request.text);
			case "stop-editing-pending":
				return conversation.stopEditingPending(request.pending);
			case "remove-pending":
				return conversation.removePending(request.pending);
			case "send-pending-now":
				return conversation.sendPendingNow(request.pending);
			case "cancel-limit-resume":
				return conversation.cancelLimitResume();
			case "follow-again":
				return conversation.followAgain();
			default:
				return conversation.command(request);
		}
	});
	return works;
}

/** What the page asked for, checked; a person's words are the person's. */
function requestFrom(wire: unknown):
	| Exclude<ConversationCommand, { readonly kind: "send" }>
	| {
			readonly kind: "submit";
			readonly text: string;
			readonly images: readonly ImageRef[];
	  }
	| {
			readonly kind: "edit-pending";
			readonly pending: PendingId;
			readonly text: string;
	  }
	| {
			readonly kind:
				| "remove-pending"
				| "send-pending-now"
				| "start-editing-pending"
				| "stop-editing-pending";
			readonly pending: PendingId;
	  }
	| {
			readonly kind: "set-setting";
			readonly which: SettingName;
			readonly id: string;
	  }
	| { readonly kind: "cancel-limit-resume" }
	| { readonly kind: "follow-again" } {
	const command = wire as ConversationCommandWire;
	switch (command?.kind) {
		case "send":
			if (typeof command.text !== "string") break;
			return {
				kind: "submit",
				text: command.text,
				images: attachedImages(command.images),
			};
		case "edit-pending":
			if (
				typeof command.pending !== "string" ||
				typeof command.text !== "string"
			)
				break;
			return {
				kind: "edit-pending",
				pending: pendingId(command.pending),
				text: command.text,
			};
		case "remove-pending":
		case "send-pending-now":
		case "start-editing-pending":
		case "stop-editing-pending":
			if (typeof command.pending !== "string") break;
			return { kind: command.kind, pending: pendingId(command.pending) };
		case "instruct":
			if (
				typeof command.subagent !== "string" ||
				typeof command.text !== "string"
			)
				break;
			return {
				kind: "instruct",
				subagent: entryId(command.subagent),
				text: command.text,
			};
		case "interrupt":
			return { kind: "interrupt" };
		case "cancel-limit-resume":
			return { kind: "cancel-limit-resume" };
		case "follow-again":
			return { kind: "follow-again" };
		case "stop-task":
			if (typeof command.task !== "string") break;
			return { kind: "stop-task", task: command.task };
		case "background":
			if (command.call !== undefined && typeof command.call !== "string") break;
			return {
				kind: "background",
				call: command.call === undefined ? undefined : entryId(command.call),
			};
		case "answer":
			if (
				typeof command.request !== "string" ||
				typeof command.answer !== "object"
			)
				break;
			return {
				kind: "answer",
				request: command.request,
				answer: command.answer,
			};
		case "set-setting":
			if (
				!["model", "effort", "mode"].includes(command.which) ||
				typeof command.id !== "string"
			) {
				break;
			}
			return { kind: "set-setting", which: command.which, id: command.id };
		case "goal": {
			const request = goalRequestWire(command.request);
			if (request === undefined) break;
			return { kind: "goal", request };
		}
		case "mcp": {
			const request = command.request as Partial<{
				action: unknown;
				server: unknown;
			}> | null;
			if (request?.action === "refresh")
				return { kind: "mcp", request: { action: "refresh" } };
			if (
				(request?.action === "reconnect" ||
					request?.action === "enable" ||
					request?.action === "disable") &&
				typeof request.server === "string"
			) {
				return {
					kind: "mcp",
					request: { action: request.action, server: request.server },
				};
			}
			break;
		}
	}
	throw new Error(`${JSON.stringify(wire)} is not a conversation command`);
}

/** A goal request as the page sent it, checked field by field (`model/goal.ts`). */
function goalRequestWire(value: unknown): GoalRequest | undefined {
	const request = value as Partial<Record<string, unknown>> | null;
	switch (request?.["action"]) {
		case "pause":
		case "resume":
		case "clear":
			return { action: request["action"] };
		case "set": {
			const objective = request["objective"];
			const budget = request["tokenBudget"];
			if (typeof objective !== "string" || objective.trim() === "") return;
			if (
				budget !== undefined &&
				!(
					typeof budget === "number" &&
					Number.isSafeInteger(budget) &&
					budget > 0
				)
			)
				return;
			return { action: "set", objective, tokenBudget: budget };
		}
	}
	return undefined;
}

/**
 * A listed session as the page sent it back, checked: the fields the resume
 * reads, each of the type the listing gave it.
 */
function pastSessionWire(value: unknown): PastSessionWire {
	if (typeof value !== "object" || value === null)
		throw new Error(`${JSON.stringify(value)} is not a listed session`);
	const session = value as Record<string, unknown>;
	const worktree = session["worktree"] as Record<string, unknown> | undefined;
	if (
		typeof session["id"] !== "string" ||
		typeof session["title"] !== "string" ||
		(session["cwd"] !== undefined && typeof session["cwd"] !== "string") ||
		typeof worktree !== "object" ||
		worktree === null ||
		typeof worktree["root"] !== "string" ||
		typeof worktree["present"] !== "boolean" ||
		(worktree["branch"] !== undefined && typeof worktree["branch"] !== "string")
	)
		throw new Error(
			`${JSON.stringify(value)} is not a session of another worktree`,
		);
	return value as PastSessionWire;
}
