/**
 * A GUI Agent's conversation as the rest of main holds it.
 *
 * The conversation itself runs in DevHub's conversation engine
 * (`main/agentEngine/engine.ts`), and main holds a proxy with this surface.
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
} from "../../../model/conversation.js";
import type { LoopRequest, LoopSetter } from "../../../model/agentLoop.js";
import type { WordsToSay } from "./heldRecord.js";
import type { ConversationFacts, WriteReceipt } from "./reading.js";
import type { AsideOutcome } from "../../../model/aside.js";
import type { AskedCommand } from "./protocolAdapter.js";
import type { ConversationSnapshot } from "../../../ipc/conversation.js";

/** What became of words sent: written to the CLI, or held until the Agent can take them. */
export type SubmitOutcome = "written" | "waits";

export interface RestartOptions {
	/**
	 * The CLI comes back on another account, or on an API: a usage limit it stands
	 * stopped at was the old one's, and the turn that limit stopped is gone on
	 * with at once. Nothing is said to a CLI that stands at none.
	 */
	readonly limitLifted?: boolean;
}

export interface ConversationHandle {
	/** An engine has it, or is to: it is followed. Until then it is what is held for its Agent. */
	readonly opened: boolean;
	readonly held: readonly PendingMessage[];
	/** Have DevHub's words said: held once this returns, also before it is opened (`HeldRecord.say`). */
	say(words: WordsToSay): PendingId;
	/** Follow the journal again if the link was lost or Retry asked (`AgentConversation.reattach`). Once a round. */
	reattach(): void;
	/** The person's Retry: the next `reattach` follows again (`AgentConversation.followAgain`). */
	followAgain(): Promise<void>;
	facts(): ConversationFacts;
	snapshot(): Promise<ConversationSnapshot>;
	command(command: AskedCommand): Promise<WriteReceipt>;
	rewind(message: EntryId): Promise<RewindOutcome>;
	/** The person's message: DevHub has it once this resolves (`AgentConversation.send`). */
	send(message: SentMessage): Promise<HeldReceipt>;
	/** Whoever had DevHub's words said takes them back: whether they were still held. */
	withdraw(id: PendingId): Promise<boolean>;
	/** The person agreed to their wording, as `text`: whether they were still held. */
	agree(id: PendingId, text: string): Promise<boolean>;
	/** Words whose sender waits to hear what became of them (`AgentConversation.submit`). */
	submit(text: string, images: readonly SentImage[]): Promise<SubmitOutcome>;
	startEditingPending(id: PendingId, by: HeldEditor): Promise<void>;
	editPending(id: PendingId, text: string): Promise<void>;
	stopEditingPending(id: PendingId, by: HeldEditor): Promise<void>;
	stopEditingAll(by: HeldEditor): void;
	removePending(id: PendingId): Promise<RemovedPending>;
	putBackPending(removed: RemovedPending): Promise<void>;
	sendPendingNow(id: PendingId): Promise<void>;
	showSignIn(signIn: McpSignIn | undefined): Promise<void>;
	cancelLimitResume(): Promise<void>;
	loop(request: LoopRequest, by: LoopSetter): Promise<void>;
	resumeSession(
		sessionId: SessionId,
		history: readonly string[],
	): Promise<void>;
	restart(options?: RestartOptions): Promise<void>;
	configure(which: SettingName, id: string): Promise<void>;
	/** Ask a question on the side: its id, once it is asked (`AgentConversation.aside`). */
	aside(question: string, by?: string): Promise<string>;
	/** What became of it, once something has. */
	asideOutcome(id: string): Promise<AsideOutcome>;
	clearAsides(): Promise<void>;
	/** The Agent leaves: what is held for it goes (`HeldRecord.end`), and its host is not followed any more; the host is untouched. */
	stop(): Promise<void>;
}
