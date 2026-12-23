/**
 * A GUI Agent's conversation as the rest of main holds it.
 *
 * The conversation itself — the adapter, the fold, the journal followed, the
 * held messages, the usage-limit and cache keepers — runs in DevHub's
 * conversation engine (`main/agentEngine/`), and main holds a proxy with this
 * surface.
 *
 * What main reads synchronously is `facts()`, which the engine pushes when it
 * changes; everything that reads entries (`snapshot`) is a request. Pages do
 * not read the conversation through this: they attach to the engine directly,
 * so a transcript never passes main.
 */

import type { SessionId } from "../../../model/ids.js";
import type {
	EntryId,
	PendingMessage,
	HeldEditor,
	HeldReceipt,
	SentImage,
	McpSignIn,
	PendingId,
	RemovedPending,
	RewindOutcome,
	SentMessage,
	SettingName,
	Transcript,
} from "../../../model/conversation.js";
import type { LoopRequest, LoopSetter } from "../../../model/agentLoop.js";
import type { WordsToSay } from "./heldRecord.js";
import type { ConversationFacts, WriteReceipt } from "./reading.js";
import type { AsideOutcome } from "../../../model/aside.js";
import type { AskedCommand } from "./protocolAdapter.js";

export interface ConversationSnapshot {
	readonly transcript: Transcript;
	readonly revision: number;
}

/** What whoever starts an Agent's CLI again knows of it. */
export interface RestartOptions {
	/**
	 * The CLI comes back on another account, or on an API: a usage limit it
	 * stands stopped at was the old one's. The turn the limit stopped is gone
	 * on with then, at once, as it is when the limit resets; nothing is said
	 * to a CLI that stands at none.
	 */
	readonly limitLifted?: boolean;
}

export interface ConversationHandle {
	/** An engine has it, or is to: it is followed. Until then it is what is held for its Agent. */
	readonly opened: boolean;
	/** All that is held for the Agent (`HeldRecord`). */
	readonly held: readonly PendingMessage[];
	/** Have DevHub's words said: held once this returns, also before it is opened (`HeldRecord.say`). */
	say(words: WordsToSay): PendingId;
	/** Follow the journal again if the link was lost or Retry asked (`AgentConversation.reattach`). Once a round. */
	reattach(): void;
	/** The person's Retry: the next `reattach` follows again (`AgentConversation.followAgain`). */
	followAgain(): Promise<void>;
	/** The round's reading of it, its session and its MCP servers, as last known. */
	facts(): ConversationFacts;
	/** Everything up to `revision`. A request: the transcript is the engine's. */
	snapshot(): Promise<ConversationSnapshot>;
	/** Write `command`: its receipt (`WriteReceipt`), the facts' `written` once they fold it. */
	command(command: AskedCommand): Promise<WriteReceipt>;
	rewind(message: EntryId): Promise<RewindOutcome>;
	/** The person's message: DevHub has it once this resolves (`AgentConversation.send`). */
	send(message: SentMessage): Promise<HeldReceipt>;
	/** Whoever had DevHub's words said takes them back: whether they were still held. */
	withdraw(id: PendingId): Promise<boolean>;
	/** The person agreed to their wording, as `text`: whether they were still held. */
	agree(id: PendingId, text: string): Promise<boolean>;
	/** Words whose sender waits to hear what became of them (`AgentConversation.submit`). */
	submit(text: string, images: readonly SentImage[]): Promise<void>;
	startEditingPending(id: PendingId, by: HeldEditor): Promise<void>;
	editPending(id: PendingId, text: string): Promise<void>;
	stopEditingPending(id: PendingId, by: HeldEditor): Promise<void>;
	stopEditingAll(by: HeldEditor): void;
	removePending(id: PendingId): Promise<RemovedPending>;
	putBackPending(removed: RemovedPending): Promise<void>;
	sendPendingNow(id: PendingId): Promise<void>;
	showSignIn(signIn: McpSignIn | undefined): Promise<void>;
	cancelLimitResume(): Promise<void>;
	/** A task's member goes on after its usage limit when the Orchestrator has a place for it. */
	limitResumeWhenTold(): Promise<void>;
	/** Set, pause, resume, move or stop the Agent's loop (`AgentConversation.loop`). */
	loop(request: LoopRequest, by: LoopSetter): Promise<void>;
	reconsiderSleep(): void;
	resumeSession(session: SessionId, history: readonly string[]): Promise<void>;
	restart(options?: RestartOptions): Promise<void>;
	configure(which: SettingName, id: string): Promise<void>;
	/** Ask a question on the side: its id, once it is asked (`AgentConversation.aside`). */
	aside(question: string, by?: string): Promise<string>;
	/** What became of it, once something has. */
	asideOutcome(id: string): Promise<AsideOutcome>;
	/** Take every side question away, with its answer. */
	clearAsides(): Promise<void>;
	/** The Agent leaves: what is held for it goes (`HeldRecord.end`), and its host is not followed any more; the host is untouched. */
	stop(): Promise<void>;
}
