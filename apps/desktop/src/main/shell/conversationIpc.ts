/**
 * What is asked about the GUI Agents' conversations (`ipc/conversation.ts`),
 * in main: by the window's document, and by a phone's page.
 *
 * Only the window's document may attach here: it is given its port to the
 * conversation engine, which sends it what it attached. A person's words arrive here as the
 * person's: a page cannot claim to be an injection, which is the queue's
 * alone.
 */

import type { WebContents } from "electron";
import { answerCalls, type FamilyAnswers, type PageIpc } from "../pageIpc.js";
import {
	CONVERSATION_CALLS,
	CONVERSATION_STREAM_CALLS,
	PHONE_CONVERSATION_CALLS,
} from "../../ipc/conversation.js";
import type { EmbedFileWire } from "../../ipc/embeds.js";
import type { SessionElsewhere } from "../../ipc/sessions.js";
import type { HeldReceipt, SentMessage } from "../../model/conversation.js";
import type { CliDefaults, CliSetting } from "../../model/cliDefaults.js";
import type { AgentProfileChoice } from "../../model/profileChoices.js";
import type { AgentId } from "../../model/ids.js";
import type { ConversationHandle } from "../agent/conversation/handle.js";
import type { DraftLeft } from "../../model/draft.js";
import type { Drafts } from "../drafts/drafts.js";
import type { FileSelection } from "../cli/fileSelection.js";
import { fileSelection } from "../agent/conversation/pathLinks.js";
import type { GuiConversations } from "./agentConversations.js";
import type { NoticeBoard } from "./noticeBoard.js";
import { UNDO_LABEL } from "../../model/noticeWords.js";

export interface ConversationIpcOptions {
	readonly pageIpc: Pick<PageIpc, "handle" | "on">;
	/** Where the phone's half is answered (`phoneIpc`). */
	readonly phoneIpc: Pick<PageIpc, "handle" | "on">;
	readonly conversations: GuiConversations;
	/** Each GUI Agent's unsent draft, handed out with the attachment and kept as the page reports it. */
	readonly drafts: Drafts;
	/** Where the person is told what they can take back (a message removed). */
	readonly notices: Pick<NoticeBoard, "report">;
	/** The kind of CLI the Agent runs. */
	readonly cliOf: (agentId: AgentId) => string;
	/**
	 * The window's document, the one page that draws conversations, once it
	 * exists: what attaches, and is sent their events and words.
	 */
	readonly page: () => WebContents | undefined;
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
		session: SessionElsewhere,
	) => Promise<unknown>;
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
		path: string,
	) => Promise<EmbedFileWire | null>;
	/** What changes when that file does (`embedSignature`). */
	readonly embedSignature: (
		agentId: AgentId,
		path: string,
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
	 * orchestrator watches it (`DirectTalk.personSent`). What it
	 * returns goes before their words, in the same message (direct talk's
	 * notice).
	 */
	readonly personSent?: (agentId: AgentId) => string | undefined;
	/** The pages' ports to the conversation engine (`agentEngine/pagePorts.ts`). */
	readonly pagePorts: PagePorts;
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

/** What the window's document and a phone's page are answered alike. */
type AskedByBoth = Omit<
	FamilyAnswers<typeof CONVERSATION_CALLS>,
	"goal" | "loop" | "startEditingPending" | "stopEditingPending"
>;

/** How much of a message a notice says of it: enough to know it by. */
const WORDS_SHOWN = 80;

/** A message as a notice about it quotes it: its first words, or how many pictures it was. */
function wordsOf({ text, images }: SentMessage): string {
	const words = [...text.replace(/\s+/gu, " ").trim()];
	if (words.length === 0) return `画像 ${String(images.length)} 枚`;
	const shown = words.slice(0, WORDS_SHOWN).join("");
	return words.length > WORDS_SHOWN ? `「${shown}…」` : `「${shown}」`;
}

export function answerConversations(options: ConversationIpcOptions): void {
	const attached = new Set<AgentId>();

	/**
	 * The window no longer has the Agent's held messages open: none of them is
	 * being changed by it any more (`AgentConversation.stopEditingAll`), so they
	 * are written in their turn rather than waiting for an edit nobody can
	 * finish. A phone's are the phone's to give up (`web/webConversations.ts`).
	 */
	const letGoOfEdits = (agentId: AgentId) =>
		options.conversations.registry.get(agentId)?.stopEditingAll("window");
	/** Each page, watched once: its going away, crashing or loading afresh detaches it from everything. */
	const watched = new WeakSet<WebContents>();
	const watch = (page: WebContents) => {
		if (watched.has(page)) return;
		watched.add(page);
		const gone = () => {
			for (const agentId of attached) letGoOfEdits(agentId);
			attached.clear();
			options.pagePorts.gone(page);
		};
		page.once("destroyed", gone);
		page.on("render-process-gone", gone);
		page.on("did-start-navigation", (details) => {
			if (details.isMainFrame && !details.isSameDocument) gone();
		});
	};

	// A new engine replayed every conversation: the page attaches afresh.
	options.pagePorts.onReplaced(() => {
		const page = options.page();
		if (page === undefined || page.isDestroyed()) return;
		page.send(CONVERSATION_STREAM_CALLS.restarted.channel);
	});

	const stream: FamilyAnswers<typeof CONVERSATION_STREAM_CALLS> = {
		attach: async (agentId) => {
			const page = options.page();
			if (page === undefined)
				throw new Error("the window's document went away while it attached");
			watch(page);
			await options.conversations.forPage(agentId);
			attached.add(agentId);
			const draft = await options.drafts.forPage({
				kind: "agent",
				agentId,
			});
			return { port: options.pagePorts.portFor(page), draft };
		},
		detach: (agentId) => {
			attached.delete(agentId);
			letGoOfEdits(agentId);
		},
	};

	/** What was to go before the words of a message that was not held (`personSent`): the next one's. */
	const unsaid = new Map<AgentId, string>();
	/**
	 * The person's message to its conversation, which answers once it holds
	 * it: until then its words are the draft's (`Drafts`).
	 */
	const send = async (
		agentId: AgentId,
		{ id, text, images }: SentMessage,
		left: DraftLeft,
	): Promise<HeldReceipt> => {
		const draft = { kind: "agent", agentId } as const;
		options.drafts.sending(draft, id, text, images, left);
		try {
			const conversation = await options.conversations.of(agentId);
			const notice = options.personSent?.(agentId) ?? unsaid.get(agentId);
			if (notice !== undefined) unsaid.set(agentId, notice);
			const receipt = await conversation.send({
				id,
				text: notice === undefined ? text : `${notice}\n\n${text}`,
				images,
			});
			unsaid.delete(agentId);
			options.drafts.kept(draft, id);
			return receipt;
		} catch (error: unknown) {
			options.drafts.notKept(draft, id);
			throw error;
		}
	};

	/** Ask the Agent's conversation, once it is there: over when it has `done` it. */
	const ask = async (
		agentId: AgentId,
		done: (conversation: ConversationHandle) => Promise<unknown>,
	): Promise<void> => {
		await done(await options.conversations.of(agentId));
	};

	const asked: AskedByBoth = {
		send,
		editPending: (agentId, pending, text) =>
			ask(agentId, (its) => its.editPending(pending, text)),
		removePending: async (agentId, pending) => {
			const removed = await (
				await options.conversations.of(agentId)
			).removePending(pending);
			// The person's words, which are nowhere else: they can be had back.
			if (removed.message.devhub !== undefined) return;
			options.notices.report({
				level: "info",
				summary: "送信待ちのメッセージを削除しました。",
				detail: wordsOf(removed.message),
				actions: [
					{
						label: UNDO_LABEL,
						run: () => ask(agentId, (its) => its.putBackPending(removed)),
					},
				],
			});
		},
		sendPendingNow: (agentId, pending) =>
			ask(agentId, (its) => its.sendPendingNow(pending)),
		instruct: (agentId, subagent, text) =>
			ask(agentId, (its) => its.command({ kind: "instruct", subagent, text })),
		interrupt: (agentId) =>
			ask(agentId, (its) => its.command({ kind: "interrupt" })),
		askAside: (agentId, question) => ask(agentId, (its) => its.aside(question)),
		clearAsides: (agentId) => ask(agentId, (its) => its.clearAsides()),
		stopTask: (agentId, task) =>
			ask(agentId, (its) => its.command({ kind: "stop-task", task })),
		runInBackground: (agentId, call) =>
			ask(agentId, (its) => its.command({ kind: "background", call })),
		answer: async (agentId, request, answer) => {
			await ask(agentId, (its) =>
				its.command({ kind: "answer", request, answer }),
			);
			options.drafts.answered(agentId, request);
		},
		cancelLimitResume: (agentId) =>
			ask(agentId, (its) => its.cancelLimitResume()),
		followAgain: (agentId) => ask(agentId, (its) => its.followAgain()),
		rewind: async (agentId, message) =>
			(await options.conversations.of(agentId)).rewind(message),
		answerApiAsk: (agentId, choice) => options.answerApiAsk(agentId, choice),
		restartSession: async (agentId) => {
			await options.restart(agentId);
		},
		listSessions: (agentId, scope) =>
			options.conversations.pastSessions(agentId, scope),
		previewSession: (agentId, session, cwd) =>
			options.conversations.previewSession(agentId, session, cwd),
		resumeSession: async (agentId, session) => {
			await options.conversations.resume(agentId, session);
			return options.drafts.reopened(agentId, {
				cli: options.cliOf(agentId),
				session,
			});
		},
		resumeSessionElsewhere: async (agentId, session) => {
			await options.resumeElsewhere(agentId, session);
		},
		setSetting: (agentId, which, id) =>
			ask(agentId, (its) => its.configure(which, id)),
		mcp: (agentId, request) =>
			ask(agentId, (its) => its.command({ kind: "mcp", request })),
		signIn: (agentId, server) => options.conversations.signIn(agentId, server),
		signInInput: (agentId, text) =>
			options.conversations.signInInput(agentId, text),
		cancelSignIn: (agentId) => options.conversations.cancelSignIn(agentId),
		dismissSignIn: (agentId) => options.conversations.dismissSignIn(agentId),
		resolvePaths: (agentId, cwd, paths) =>
			options.resolvePaths(agentId, cwd, paths),
		readEmbedFile: (agentId, path) => options.readEmbedFile(agentId, path),
		embedSignature: (agentId, path) => options.embedSignature(agentId, path),
		openFile: (agentId, path, range, over) =>
			options.openFile(agentId, path, fileSelection(range), over ?? false),
		cliDefaults: (agentId) => options.cliDefaults(agentId),
		profileChoices: (agentId) => options.profileChoices(agentId),
		switchProfile: async (agentId, profileId) => {
			await options.switchProfile(agentId, profileId);
		},
		setCliDefault: (agentId, which, value) =>
			options.setCliDefault(agentId, which, value),
	};
	const window: FamilyAnswers<typeof CONVERSATION_CALLS> = {
		...asked,
		startEditingPending: (agentId, pending) =>
			ask(agentId, (its) => its.startEditingPending(pending, "window")),
		stopEditingPending: (agentId, pending) =>
			ask(agentId, (its) => its.stopEditingPending(pending, "window")),
		goal: (agentId, request) =>
			ask(agentId, (its) => its.command({ kind: "goal", request })),
		loop: (agentId, request) =>
			ask(agentId, (its) => its.loop(request, { kind: "person" })),
	};

	const { page, pageIpc } = options;
	answerCalls(pageIpc, CONVERSATION_STREAM_CALLS, stream, page);
	answerCalls(pageIpc, CONVERSATION_CALLS, window, page);
	answerCalls(options.phoneIpc, PHONE_CONVERSATION_CALLS, asked);
}
