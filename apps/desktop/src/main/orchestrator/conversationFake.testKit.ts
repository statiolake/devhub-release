/**
 * A stand-in for an agent's conversation, for the orchestrator's tests: what
 * DevHub wrote to it, what its CLI took, which turn ended on what, and what
 * was dropped (`Transcript.dropped`) — the facts turns are to be read off,
 * kept beside the status the tests set.
 *
 * It follows the CLI's contract as the adapters see it (measured against
 * Claude's stream-json, and in each adapter's own tests):
 * - the CLI reads its input in order, so a turn that starts takes every word
 *   written and not taken yet;
 * - a turn ends with a turn-end that answers what that turn took — nothing
 *   it did not take;
 * - a maintenance turn (`/compact`, a restart's replay) takes nothing;
 * - every word written is, at any moment, in exactly one of: sending, taken,
 *   one turn-end's answers, dropped (`conserved`).
 *
 * Driven by the status a test sets (`status`): at work, a turn runs (taking
 * what waits); back to idle, it ends, completed; at `error`, failed;
 * waiting on the person, it goes on. A CLI started again drops what it
 * had (`drop`, the harness's `restartCli`); a restart of DevHub keeps the
 * conversations (the CLIs went on). Nothing here changes what the service
 * reads today: it only records, so the tests' assertions stay as they are.
 */

import type { DropReason } from "../../model/conversation.js";
import { toldLine, type TurnWords } from "../../model/turns.js";

/** Statuses at which a turn runs (`agentAtWork`'s, without `waiting`). */
const RUNNING = new Set(["working", "background"]);

export interface FakeTurnEnd {
	readonly id: string;
	readonly answers: readonly string[];
	readonly outcome: "completed" | "interrupted" | "failed";
	/** Its last words (`say`); absent: it said nothing. */
	readonly said?: string;
}

export class ConversationFake {
	/** Written and not taken, oldest first. */
	readonly sending: string[] = [];
	/** Taken by the turn running, not answered yet. */
	readonly taken: string[] = [];
	readonly ends: FakeTurnEnd[] = [];
	readonly dropped: { readonly send: string; readonly reason: DropReason }[] =
		[];
	/** Every send ever written, with its words. */
	readonly written: { readonly id: string; readonly text: string }[] = [];
	/** A turn runs; `maintenance`: one that takes nothing. */
	running: "none" | "work" | "maintenance" = "none";
	#next = 0;
	/** What the turn running said last (`say`). */
	#saying: string | undefined;
	/** The conversation in order, as an account reads it (`accountAfter`): each write, word and call. */
	readonly #account: { readonly send?: string; readonly line: string }[] = [];

	constructor(readonly agentId: string) {}

	/** DevHub wrote `text` to the CLI: its send id. */
	write(text: string): string {
		this.#next += 1;
		const id = `${this.agentId}:send:${String(this.#next)}`;
		this.written.push({ id, text });
		this.#account.push({ send: id, line: `[user] ${text}` });
		this.sending.push(id);
		if (this.running === "work") this.#takeAll();
		return id;
	}

	/** The status a test set, as the conversation would have it. */
	status(status: string, maintenance = false): void {
		if (RUNNING.has(status)) {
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
		this.#saying = text;
		this.#account.push({ line: `[assistant] ${text}` });
	}

	/** The turn running makes a call (`command`), which went through. */
	act(command: string): void {
		this.#account.push({ line: `[tool] ${command} (succeeded)` });
	}

	/** The turn running ends: it answers what it took. */
	end(outcome: FakeTurnEnd["outcome"]): void {
		this.ends.push({
			id: `${this.agentId}:turn:${String(this.ends.length + 1)}`,
			answers: this.taken.splice(0),
			outcome,
			...(this.#saying === undefined ? {} : { said: this.#saying }),
		});
		this.#saying = undefined;
		this.running = "none";
	}

	/**
	 * The turn that took words `told` (`wordsAfterTold`, as the app reads
	 * a transcript): the last send that carries their first line
	 * (`toldLine`), and the turn that answered it.
	 */
	wordsAfter(told: string): TurnWords | undefined {
		const line = toldLine(told);
		const send = [...this.written]
			.reverse()
			.find((one) => line !== "" && one.text.includes(line));
		if (send === undefined) return undefined;
		const end = this.ends.find((one) => one.answers.includes(send.id));
		// What it did after those words, to the end (`accountAfter`): not
		// cut at the next write.
		const after = this.#account
			.slice(this.#account.findIndex((one) => one.send === send.id) + 1)
			.map((one) => one.line);
		const did = after.length === 0 ? {} : { did: after.join("\n") };
		return end === undefined
			? { over: false, text: undefined, ...did }
			: { over: true, text: end.said, ...did };
	}

	/** The CLI was started again, or its words taken back: what it had goes. */
	drop(reason: DropReason): void {
		for (const send of [...this.sending.splice(0), ...this.taken.splice(0)])
			this.dropped.push({ send, reason });
		this.running = "none";
	}

	/** Where each send written is: exactly one place, or the conservation law is broken. */
	conserved(): readonly string[] {
		const problems: string[] = [];
		for (const { id } of this.written) {
			const places = [
				this.sending.includes(id),
				this.taken.includes(id),
				this.ends.filter((end) => end.answers.includes(id)).length === 1,
				this.dropped.some((one) => one.send === id),
			].filter(Boolean).length;
			const answered = this.ends.filter((end) => end.answers.includes(id));
			if (places !== 1 || answered.length > 1)
				problems.push(`${id} is in ${String(places)} places`);
		}
		return problems;
	}

	#takeAll(): void {
		this.taken.push(...this.sending.splice(0));
	}
}
