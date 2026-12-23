/**
 * A stand-in for an agent's CLI, for the orchestrator's tests: what became of
 * what DevHub wrote to it, as the Transcript an adapter would have folded
 * (`transcript`). It is read as the app reads one: the words after a message
 * (`wordsAfterTold`), the account of the messages (`sendAccountOf`), the law
 * they keep (`conservationProblems`).
 *
 * It follows the CLI's contract as the adapters see it (measured against
 * Claude's stream-json, and in each adapter's own tests):
 * - the CLI reads its input in order, so a turn that starts takes every word
 *   written and not taken yet;
 * - a turn ends with a turn-end that answers what that turn took — nothing
 *   it did not take;
 * - a maintenance turn (`/compact`, a restart's replay) takes nothing.
 *
 * Driven by the status a test sets (`status`): at work, a turn runs (taking
 * what waits); back to idle, it ends, completed; at `error`, failed;
 * waiting on the person, it goes on. A CLI started again drops what it
 * had (`drop`, the harness's `restartCli`); a restart of DevHub keeps the
 * conversations (the CLIs went on).
 */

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
	/** The conversation as it stands. */
	transcript: Transcript = EMPTY_TRANSCRIPT;
	/** The id of every message ever written. */
	readonly written: string[] = [];
	/** A turn runs; `maintenance`: one that takes nothing. */
	running: "none" | "work" | "maintenance" = "none";

	constructor(readonly agentId: string) {}

	/** DevHub wrote `text` to the CLI: its send id. */
	write(text: string): string {
		const id = `${this.agentId}:send:${String(this.written.length + 1)}`;
		this.written.push(id);
		this.transcript = {
			...this.transcript,
			sending: [
				...this.transcript.sending,
				{ id, text, images: [], origin: "event" },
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
		// Waiting on the person (a prompt, a question): the turn goes on.
		if (status === "idle") this.end("completed");
		else if (status === "error") this.end("failed");
	}

	/** The turn running says `text`: its last words, unless it says more. */
	say(text: string): void {
		this.#add((id) => ({
			kind: "assistant",
			id,
			parent: null,
			blocks: [{ kind: "text", markdown: text }],
			streaming: false,
		}));
	}

	/** The turn running makes a call (`command`), which went through. */
	act(command: string): void {
		this.#add((id) =>
			toolEntry({
				id,
				parent: null,
				tool: "Bash",
				title: `Bash: ${command}`,
				input: { command },
				target: { text: command, as: "command" },
				status: "succeeded",
			}),
		);
	}

	/** The turn running ends: it answers what it took. */
	end(outcome: TurnOutcome): void {
		const { taken } = sendAccountOf(this.transcript);
		this.#add((id) => ({
			kind: "turn-end",
			id,
			outcome,
			detail: undefined,
			usage: undefined,
			durationMs: undefined,
			stopped: undefined,
			answers: taken,
		}));
		this.running = "none";
	}

	/** The turn that took words `told`, read as the app reads it. */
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
			this.#add((id) => ({
				kind: "user",
				id,
				parent: null,
				text,
				images: [],
				origin: "event",
				rewindable: false,
				send,
			}));
	}

	#add(entry: (id: EntryId) => TranscriptEntry): void {
		const { entries } = this.transcript;
		const id = `${this.agentId}:entry:${String(entries.length + 1)}` as EntryId;
		this.transcript = { ...this.transcript, entries: [...entries, entry(id)] };
	}
}
