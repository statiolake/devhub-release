/**
 * A stand-in for an agent's CLI, for the orchestrator's tests: what became of
 * what DevHub wrote to it, as the Transcript an adapter would have folded, read
 * as the app reads one.
 *
 * It follows the CLI's contract as the adapters see it (measured against
 * Claude's stream-json, and in each adapter's own tests):
 * - the CLI reads its input in order, so a turn that starts takes every word
 *   written and not taken yet;
 * - a turn ends with a turn-end that answers what that turn took — nothing it
 *   did not take;
 * - a maintenance turn (`/compact`, a restart's replay) takes nothing.
 *
 * Driven by the status a test sets (`status`): waiting on the person, a turn
 * goes on. A CLI started again drops what it had (`drop`); a restart of DevHub
 * keeps the conversations (the CLIs went on).
 */

import type { AgentId } from "../../model/ids.js";
import {
	aSendingMessage,
	anAssistantEntry,
	aTurnEndEntry,
	aUserEntry,
} from "../../model/conversation.testKit.js";
import { agentAtWork, type AgentStatus } from "../../model/agentStatus.js";
import {
	EMPTY_TRANSCRIPT,
	toolEntry,
	type DropReason,
	type EntryId,
	type Transcript,
	type TranscriptEntry,
	type TurnOutcome,
} from "../../model/conversation.js";
import { sendAccountOf } from "../../model/sendLedger.js";
import { wordsAfterTold, type TurnWords } from "../../model/turns.js";
import { conservationProblems } from "../agent/conversation/conservation.testKit.js";

export class ConversationFake {
	transcript: Transcript = EMPTY_TRANSCRIPT;
	/** The id of every message ever written. */
	readonly written: string[] = [];
	running: "none" | "work" | "maintenance" = "none";

	constructor(readonly agentId: AgentId) {}

	/** By DevHub, to the CLI: its send id. */
	write(text: string): string {
		const id = `${this.agentId}:send:${String(this.written.length + 1)}`;
		this.written.push(id);
		this.transcript = {
			...this.transcript,
			sending: [
				...this.transcript.sending,
				aSendingMessage({ id, text, origin: "event" }),
			],
		};
		if (this.running === "work") this.#takeAll();
		return id;
	}

	/** The status a test set, as the conversation would have it. */
	status(status: AgentStatus, maintenance = false): void {
		if (agentAtWork(status)) {
			if (this.running === "none") {
				this.running = maintenance ? "maintenance" : "work";
				if (this.running === "work") this.#takeAll();
			}
			return;
		}
		if (this.running === "none") return;
		// Waiting on the person: the turn goes on.
		if (status === "idle") this.end("completed");
		else if (status === "error") this.end("failed");
	}

	/** The turn running says `text`: its last words, unless it says more. */
	say(text: string): void {
		this.#add((id) =>
			anAssistantEntry({ id, blocks: [{ kind: "text", markdown: text }] }),
		);
	}

	/** The turn running makes the call, which went through. */
	act(command: string): void {
		this.#add((id) =>
			toolEntry({
				id,
				parentId: null,
				tool: "Bash",
				title: { verb: "Bash", target: `${command}` },
				input: { command },
				target: { text: command, as: "command" },
				status: "succeeded",
			}),
		);
	}

	/** It answers what it took. */
	end(outcome: TurnOutcome): void {
		const { taken } = sendAccountOf(this.transcript);
		this.#add((id) => aTurnEndEntry({ id, outcome, answers: taken }));
		this.running = "none";
	}

	wordsAfter(told: string): TurnWords | undefined {
		return wordsAfterTold(this.transcript.entries, told);
	}

	/** The CLI was started again, or its words taken back: what it had goes. */
	drop(reason: DropReason): void {
		const { sending, dropped } = this.transcript;
		const gone = [
			...sending.map((one) => one.id),
			...sendAccountOf(this.transcript).taken,
		];
		this.transcript = {
			...this.transcript,
			sending: [],
			dropped: [...dropped, ...gone.map((send) => ({ send, reason }))],
		};
		this.running = "none";
	}

	/** What the conservation law says is wrong of it: nothing. */
	conserved(): readonly string[] {
		return conservationProblems(this.transcript, new Set(this.written));
	}

	#takeAll(): void {
		const { sending } = this.transcript;
		this.transcript = { ...this.transcript, sending: [] };
		for (const { id: send, text } of sending)
			this.#add((id) =>
				aUserEntry({ id, text, origin: "event", rewindable: false, send }),
			);
	}

	#add(entry: (id: EntryId) => TranscriptEntry): void {
		const { entries } = this.transcript;
		const id = `${this.agentId}:entry:${String(entries.length + 1)}` as EntryId;
		this.transcript = { ...this.transcript, entries: [...entries, entry(id)] };
	}
}
