/**
 * What is asked about the GUI Agents' conversations (`ipc/conversation.ts`),
 * in main: by the window's document, and by a phone's page.
 *
 * Only the window's document may attach here: it is given its port to the
 * conversation engine, which sends it what it attached. A person's words arrive here as the
 * person's: a page cannot claim to be an injection, which is the queue's
 * alone.
 */

import type { AgentProfileKind } from "../../model/agentProfile.js";
import { documentsHeld } from "../pageDocument.js";
import { lineTo } from "../../model/cutText.js";
import type { WebContents } from "electron";
import {
	answerCalls,
	type FamilyAnswers,
	type PageAnswers,
} from "../pageIpc.js";
import {
	CONVERSATION_CALLS,
	CONVERSATION_STREAM_CALLS,
	PHONE_CONVERSATION_CALLS,
	type ApiAnswer,
} from "../../ipc/conversation.js";
import type { EmbedFileWire } from "../../ipc/embeds.js";
import type {
	HeldEditor,
	HeldReceipt,
	SentMessage,
	SettingName,
} from "../../model/conversation.js";
import type { CliDefaults } from "../../model/cliDefaults.js";
import type { AgentId } from "../../model/ids.js";
import type { ConversationHandle } from "../agent/conversation/handle.js";
import type { DraftLeft } from "../../model/draft.js";
import type { Drafts } from "../drafts/drafts.js";
import type { GuiConversations } from "./agentConversations.js";
import type { NoticeBoard } from "./noticeBoard.js";
import { UNDO_LABEL } from "../../model/noticeWords.js";
import type { AgentProfiles } from "./agentProfiles.js";
import type { CloseQuestions } from "./closeQuestions.js";
import type { WorktreeResume } from "./worktreeResume.js";
import type { LinkedFiles } from "./linkedFiles.js";
import type { SideConversations } from "./sideConversations.js";
import type { DirectTalk } from "../orchestrator/directTalk.js";

export interface ConversationIpcOptions {
	readonly pageIpc: PageAnswers;
	readonly phoneIpc: PageAnswers;
	readonly conversations: GuiConversations;
	readonly sides: Pick<SideConversations, "say" | "close">;
	readonly drafts: Drafts;
	/** Where the person is told what they can take back (a message removed). */
	readonly notices: Pick<NoticeBoard, "report">;
	readonly cliOf: (agentId: AgentId) => AgentProfileKind;
	/**
	 * The window's document, the one page that draws conversations, once it
	 * exists: what attaches, and is sent their events and words.
	 */
	readonly page: () => WebContents | undefined;
	readonly restart: CloseQuestions["restartAgent"];
	readonly profileChoices: AgentProfiles["choicesFor"];
	readonly switchProfile: CloseQuestions["switchProfile"];
	readonly resumeElsewhere: WorktreeResume["resumeAgentSessionElsewhere"];
	readonly answerApiAsk: (agentId: AgentId, choice: ApiAnswer) => void;
	readonly resolvePaths: (
		agentId: AgentId,
		cwd: string | undefined,
		paths: readonly string[],
	) => Promise<readonly (string | null)[]>;
	readonly readEmbedFile: (
		agentId: AgentId,
		path: string,
	) => Promise<EmbedFileWire | null>;
	readonly embedSignature: (
		agentId: AgentId,
		path: string,
	) => Promise<string | null>;
	readonly openFile: LinkedFiles["openFromConversation"];
	readonly cliDefaults: (agentId: AgentId) => CliDefaults | undefined;
	readonly setCliDefault: (
		agentId: AgentId,
		which: SettingName,
		value: string,
	) => Promise<void>;
	readonly personSent?: DirectTalk["personSent"];
	readonly pagePorts: PagePorts;
}

/** Each page's port to the conversation engine, handed out as `attach` needs one. */
export interface PagePorts {
	/**
	 * The number of the port `page` has to the engine as it runs now, handed out
	 * if it has none.
	 */
	portFor(page: WebContents): number;
	gone(page: WebContents): void;
	onReplaced(listener: () => void): void;
}

type AskedByBoth = Omit<
	FamilyAnswers<typeof CONVERSATION_CALLS>,
	"goal" | "loop" | "startEditingPending" | "stopEditingPending"
>;

const WINDOW: HeldEditor = { kind: "window" };

/** How much of a message a notice says of it: enough to know it by. */
const WORDS_SHOWN = 80;

function wordsOf({ text, images }: SentMessage): string {
	const words = lineTo(text, WORDS_SHOWN);
	return words === "" ? `画像 ${String(images.length)} 枚` : `「${words}」`;
}

export function answerConversations(options: ConversationIpcOptions): void {
	const attached = new Set<AgentId>();

	/**
	 * Written in their turn rather than waiting for an edit nobody can finish. A
	 * phone's are the phone's to give up (`web/webConversations.ts`).
	 */
	const letGoOfEdits = (agentId: AgentId) =>
		options.conversations.registry.get(agentId)?.stopEditingAll(WINDOW);
	let documents = 0;
	const watch = documentsHeld((page) => () => {
		documents += 1;
		for (const agentId of attached) letGoOfEdits(agentId);
		attached.clear();
		options.pagePorts.gone(page);
	});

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
			const asking = documents;
			await options.conversations.forPage(agentId);
			// The port is the asking document's: one handed to the document after it
			// would come before that listens, and be taken for one it has.
			const stillThere = () => {
				if (asking !== documents)
					throw new Error("the window's document went away while it attached");
			};
			stillThere();
			attached.add(agentId);
			const draft = await options.drafts.forPage({
				kind: "agent",
				agentId,
			});
			stillThere();
			return { port: options.pagePorts.portFor(page), draft };
		},
		detach: (agentId) => {
			attached.delete(agentId);
			letGoOfEdits(agentId);
		},
	};

	/**
	 * What `personSent` had said before the words of a message that was not held:
	 * the next one's.
	 */
	const unsaid = new Map<AgentId, string>();
	/**
	 * The person's message to its conversation: until that holds it, its words are
	 * the draft's (`Drafts`).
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
		instruct: (agentId, subagentId, text) =>
			ask(agentId, (its) =>
				its.command({ kind: "instruct", subagentId, text }),
			),
		interrupt: (agentId) =>
			ask(agentId, (its) => its.command({ kind: "interrupt" })),
		saySide: (agentId, text) => options.sides.say(agentId, text),
		closeSide: (agentId) => options.sides.close(agentId),
		clearAsides: (agentId) => ask(agentId, (its) => its.clearAsides()),
		stopTask: (agentId, task) =>
			ask(agentId, (its) => its.command({ kind: "stop-task", task })),
		runInBackground: (agentId, callId) =>
			ask(agentId, (its) => its.command({ kind: "background", callId })),
		answer: (agentId, requestId, answer) =>
			ask(agentId, (its) => its.command({ kind: "answer", requestId, answer })),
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
		previewSession: (agentId, sessionId, cwd) =>
			options.conversations.previewSession(agentId, sessionId, cwd),
		resumeSession: async (agentId, sessionId) => {
			await options.conversations.resume(agentId, sessionId);
			return options.drafts.reopened(agentId, {
				cli: options.cliOf(agentId),
				session: sessionId,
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
			options.openFile(agentId, path, range, over ?? false),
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
			ask(agentId, (its) => its.startEditingPending(pending, WINDOW)),
		stopEditingPending: (agentId, pending) =>
			ask(agentId, (its) => its.stopEditingPending(pending, WINDOW)),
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
