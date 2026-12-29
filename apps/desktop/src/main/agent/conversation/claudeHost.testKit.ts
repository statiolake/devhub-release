/**
 * A host with Claude Code in it, as a test plays it: what the CLI prints is
 * the test's to say, and so is when a message's write is answered.
 */

import type { SentOrigin } from "../../../model/conversation.js";
import {
	claudeAnswer,
	claudeEcho,
	claudeInit,
	claudeResult,
	claudeSays,
	type WrittenToClaude,
} from "./claudeCli.testKit.js";
import { FakeHost } from "./fakeHost.testKit.js";

/** The user messages written to Claude, each after whom it was written for (`person: go`). */
export const saidToClaude = (
	host: Pick<FakeHost, "inLog">,
): readonly string[] =>
	host.inLog.flatMap(({ line }) => {
		const message = JSON.parse(line) as {
			type: string;
			devhub_origin?: SentOrigin;
			message?: { content: string };
		};
		return message.type === "user"
			? [`${String(message.devhub_origin)}: ${message.message!.content}`]
			: [];
	});

/** A host that answers a message's write when the test says so, and its CLI. */
export class FakeClaudeHost extends FakeHost {
	/** The messages the CLI was written, in order. */
	readonly messages: string[] = [];
	/** Messages' writes are answered only by `answer` or `fail`. */
	slow = false;
	/** A new CLI answers its greeting only once this is cleared. */
	starting = false;
	readonly #waiting: {
		readonly taken: (unsaid?: Error) => void;
		readonly failed: (failure: Error) => void;
	}[] = [];
	#greeting: (() => void) | undefined;
	#said = 0;

	override async write(
		line: string,
		afterOffset: number,
		at: number,
	): Promise<void> {
		const unsaid =
			this.slow && (JSON.parse(line) as WrittenToClaude).type === "user"
				? await new Promise<Error | undefined>((taken, failed) =>
						this.#waiting.push({ taken, failed }),
					)
				: undefined;
		await super.write(line, afterOffset, at);
		if (unsaid !== undefined) throw unsaid;
	}

	override onWrite = (line: string): void => {
		const message = JSON.parse(line) as WrittenToClaude;
		if (message.type === "control_request") {
			const answer = () => this.print(claudeAnswer(message));
			if (this.starting) this.#greeting = answer;
			else answer();
			return;
		}
		if (message.type !== "user") return;
		const text = message.message!.content;
		this.messages.push(text);
		this.#said += 1;
		this.print(claudeInit());
		this.print(claudeEcho(text, `u${String(this.#said)}`));
	};

	/** How many messages' writes wait for `answer` or `fail`. */
	get unanswered(): number {
		return this.#waiting.length;
	}

	/** The host takes the message whose write has waited longest. */
	answer(): void {
		this.#waiting.shift()!.taken();
	}

	/** As `answer`, but DevHub is never told, and its write fails with `unsaid`. */
	answerUnheard(unsaid: Error): void {
		this.#waiting.shift()!.taken(unsaid);
	}

	fail(failure: Error): void {
		this.#waiting.shift()!.failed(failure);
	}

	endTurn(): void {
		this.print(claudeResult());
	}

	/** The provider fails the turn. */
	failTurn(): void {
		this.print(claudeResult("API Error: 500"));
	}

	/** The CLI says something at the top level, which is a turn: one of its own when none runs. */
	says(...content: readonly object[]): void {
		this.#said += 1;
		this.print(claudeSays(this.#said, content));
	}

	/** In a turn: the CLI asks whether it may run a command, as request `id`. */
	asks(id: string): void {
		const input = { command: "touch note.txt" };
		this.says({ type: "tool_use", id: `toolu_${id}`, name: "Bash", input });
		this.print({
			type: "control_request",
			request_id: id,
			request: {
				subtype: "can_use_tool",
				tool_name: "Bash",
				input,
				tool_use_id: `toolu_${id}`,
			},
		});
	}

	/** The CLI asks no more: it was answered elsewhere. */
	asksNoMore(id: string): void {
		this.print({ type: "control_cancel_request", request_id: id });
	}

	/** In a turn: the CLI starts a command that goes on after it. */
	startsInBackground(): void {
		this.says({
			type: "tool_use",
			id: "toolu_bg",
			name: "Bash",
			input: { command: "npm run dev", run_in_background: true },
		});
		this.print({
			type: "system",
			subtype: "background_tasks_changed",
			session_id: "s-1",
			uuid: "l-1",
			tasks: [
				{ task_id: "b1", task_type: "local_bash", description: "npm run dev" },
			],
		});
		this.print({
			...claudeEcho(
				[
					{
						type: "tool_result",
						tool_use_id: "toolu_bg",
						content: "Command running in background with ID: b1",
						is_error: false,
					},
				],
				"u-bg",
			),
			tool_use_result: {
				stdout: "",
				stderr: "",
				interrupted: false,
				backgroundTaskId: "b1",
			},
		});
	}

	started(): void {
		this.starting = false;
		this.#greeting?.();
	}
}
