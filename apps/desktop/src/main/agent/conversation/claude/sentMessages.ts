/**
 * The messages DevHub wrote to a Claude Code CLI, each until it is answered.
 * The CLI says nothing of a message but to echo most of those it reads, and
 * the end of each turn: which message an echo, a command it ran or a turn's
 * end is about is told here, by what was measured of it, and so is one it
 * passed over or is late to take.
 */

import { firstSaid, named } from "../../../../model/cutText.js";
import { textsOf, type ClaudeLine, type SentLine } from "./decode.js";
import type { TranscriptWriter } from "../transcriptWriter.js";
import { NOTICE_WORDS } from "../../../../model/noticeWords.js";
import {
	entryId,
	type EntryId,
	type SendingMessage,
} from "../../../../model/conversation.js";

/** A user message DevHub wrote, waiting for the end of the turn that answers it. */
export interface UnansweredMessage {
	readonly uuid: string | undefined;
	readonly message: SendingMessage;
	/** The CLI echoed it into the conversation: drawn as an entry, no longer sending. */
	taken: boolean;
}

/** Messages as a notice names them: by id, with the start of their words. */
function listed(messages: readonly UnansweredMessage[]): string {
	return messages
		.map((each) => `${each.message.id} ${quoted(each.message.text)}`)
		.join(", ");
}

/**
 * Words DevHub wrote, as a notice names them: the first line, cut at 60
 * characters, quoted — enough to tell which, never the whole of what the
 * person or DevHub wrote.
 */
function quoted(text: string): string {
	return JSON.stringify(named(firstSaid(text)));
}

/**
 * The command a line invokes: the `/name` of a slash command, or `!` of a
 * shell-mode one; nothing for words to the model.
 */
export function invocation(text: string): string | undefined {
	return /^\s*(\/\S+|!)/u.exec(text)?.[1];
}

/** The oldest of `waiting` that invokes `name`; without one, the oldest that are words to the model. */
function invoking(
	waiting: readonly UnansweredMessage[],
	name: string | undefined,
): UnansweredMessage | undefined {
	return waiting.find((each) => invocation(each.message.text) === name);
}

/** The command that sets the effort to `value`. */
export const effortCommand = (value: string): string => `/effort ${value}`;

/** What `/effort` sets, in a message that is one (`effortCommand`). */
export function effortOf(text: string): string | undefined {
	return /^\/effort\s+(\S+)\s*$/u.exec(text)?.[1];
}

/** The entry that says message `send` is overdue. */
const overdueNotice = (send: string): EntryId =>
	entryId(`notice:overdue:${send}`);

/** Whom a turn's end answers, and what about it is to be said. */
interface TurnAnswered {
	readonly answered: readonly UnansweredMessage[];
	readonly problem: string | undefined;
}

export class ClaudeSentMessages {
	/** How many user messages DevHub has written: what names each while it is sending. */
	private written = 0;
	/**
	 * The user messages DevHub wrote that the CLI has not answered yet,
	 * oldest first: each until the end of the turn that took it in answers
	 * it (`answered`), or it is dropped: passed over (`passOver`), or the
	 * CLI started again. `taken` once the CLI echoed it into the
	 * conversation; until then it is drawn as sending.
	 */
	private unanswered: UnansweredMessage[] = [];
	/**
	 * The message next in line for the CLI (`sayOverdue`): the oldest not
	 * taken when a turn's end settled, or one written while the CLI had no
	 * turn open and nothing else waiting — the CLI reads it at once. The
	 * next turn's end should take it, or answer it.
	 */
	private nextUp: string | undefined;
	/**
	 * The command a local command's own account drew in the turn under way
	 * (`ran`), with no message of DevHub's yet: the one its result names as
	 * written takes this place (`drawUnechoed`).
	 */
	private ranCommand: EntryId | undefined;

	constructor(private readonly writer: TranscriptWriter) {}

	/** Whether any still waits for the end of a turn that answers it. */
	get waiting(): boolean {
		return this.unanswered.length > 0;
	}

	/** DevHub wrote a message. */
	wrote(sent: Extract<SentLine, { type: "user" }>): void {
		this.written += 1;
		const id = `sent:${this.written}`;
		// Nothing ahead of it and no turn open: the CLI reads it now.
		if (
			!this.writer.current.turnOpen &&
			!this.unanswered.some((each) => !each.taken)
		)
			this.nextUp = id;
		this.unanswered.push({
			uuid: sent.uuid,
			message: {
				id,
				text: sent.text,
				images: sent.images,
				origin: sent.origin,
			},
			taken: false,
		});
		this.tellSending();
	}

	/** The last `/effort` written and not answered, and whether it waits for the turn running. */
	effortAsked():
		| { readonly value: string; readonly waits: boolean }
		| undefined {
		// The last one asked for is what the session comes to run at.
		const effort = this.unanswered
			.flatMap(({ message }) => {
				const value = effortOf(message.text);
				return value === undefined ? [] : [{ id: message.id, value }];
			})
			.at(-1);
		return effort && { value: effort.value, waits: effort.id !== this.nextUp };
	}

	/** The CLI that was to answer them was replaced: none waits on the new one. */
	cliReplaced(): void {
		this.unanswered = [];
		this.nextUp = undefined;
		this.ranCommand = undefined;
	}

	/** `taken` is in the conversation now, no longer sending. Said in the step that drew it, so it is never drawn twice or not at all. */
	took(taken: UnansweredMessage): void {
		taken.taken = true;
		this.tellSending();
		this.notOverdue(taken);
	}

	/**
	 * `taken` came after all, so what was said of it as overdue is taken back:
	 * the CLI had begun a turn by itself as it was written, and that turn's
	 * end was the one it was missed at. Left standing, the notice would have
	 * the person send it again.
	 */
	private notOverdue({ message }: UnansweredMessage): void {
		const said = overdueNotice(message.id);
		if (this.writer.entry(said) !== undefined)
			this.writer.emit({ type: "retracted", entries: [said] });
	}

	/** Those not taken, as a notice names them: by id and uuid. */
	untaken(): string {
		return (
			this.unanswered
				.filter((each) => !each.taken)
				.map((each) => `${each.message.id} ${each.uuid ?? "no uuid"}`)
				.join(", ") || "none"
		);
	}

	/** A local command said what it ran itself, drawn as `command`. */
	ran(command: EntryId): void {
		this.ranCommand = command;
	}

	/**
	 * The oldest command waiting that invokes the one `line` names, never
	 * another by its place: the CLI names the command as it was written. One
	 * that nothing waiting invokes, while commands do wait, is a `mismatch`.
	 */
	commandNamed(line: string): {
		readonly taken: UnansweredMessage | undefined;
		readonly mismatch: string | undefined;
	} {
		const waiting = this.commands();
		const taken = invoking(waiting, invocation(line));
		return {
			taken,
			mismatch:
				taken !== undefined || waiting.length === 0
					? undefined
					: `${this.writer.program} ran ${quoted(line)}, which no command DevHub wrote and is waiting on invokes (waiting: ${listed(waiting)}): taken as none of them`,
		};
	}

	/** The commands not taken yet. */
	private commands(): readonly UnansweredMessage[] {
		return this.unanswered.filter(
			(each) => !each.taken && invocation(each.message.text) !== undefined,
		);
	}

	/** A turn's end, in the transcript now, answered `messages`. */
	answered(messages: readonly UnansweredMessage[]): void {
		for (const each of messages)
			this.unanswered.splice(this.unanswered.indexOf(each), 1);
		if (messages.some((each) => !each.taken)) this.tellSending();
		for (const each of messages) this.notOverdue(each);
	}

	/** The turn ended: what a command said of itself in it is no later one's. */
	turnEnded(): void {
		this.ranCommand = undefined;
	}

	/** The messages written and not yet taken, as the transcript shows them sending. */
	tellSending(): void {
		this.writer.emit({
			type: "sending",
			sending: this.unanswered.flatMap((each) =>
				each.taken ? [] : [each.message],
			),
		});
	}

	echoed(
		line: Extract<ClaudeLine, { type: "user" }>,
	): UnansweredMessage | undefined {
		const waiting = this.unanswered.filter((each) => !each.taken);
		const name = line.echoOf ?? line.uuid;
		const named =
			name === undefined
				? undefined
				: waiting.find((each) => each.uuid === name);
		if (named !== undefined || line.replay) return named;
		// Not marked as an echo: its text is the only way to tell a message of
		// DevHub's from one the CLI made.
		const texts = textsOf(line.content);
		if (
			texts.length === 0 &&
			!line.content.some((block) => block.kind === "image")
		)
			return undefined;
		const text = texts.join("\n");
		return waiting.find((each) => each.message.text === text);
	}

	/**
	 * The words DevHub wrote before `taken` that the CLI has not taken. It
	 * reads its input in order, so having taken `taken` it passed them over,
	 * and will never answer them: DevHub's account of what it wrote broke
	 * (`passed_over`, DevHub's bug). They are dropped in the
	 * step that took `taken`, and leave `unanswered`, so no turn's end
	 * answers them as well. Logged each time, and said in the transcript.
	 *
	 * A command written before it is not passed over: measured (2.1.336),
	 * words written during a turn with priority next join that turn and
	 * overtake a command written before them, which then runs after the
	 * turn with a result of its own (`localCommandOf`); one that never comes
	 * is overdue (`sayOverdue`).
	 */
	passOver(taken: UnansweredMessage): void {
		const passed = this.unanswered
			.slice(0, this.unanswered.indexOf(taken))
			.filter(
				(each) => !each.taken && invocation(each.message.text) === undefined,
			);
		if (passed.length === 0) return;
		const sends = passed.map((each) => each.message.id);
		this.writer.emit({ type: "dropped", sends, reason: "passed_over" });
		// Out of `unanswered` once the transcript has the drop.
		for (const each of passed)
			this.unanswered.splice(this.unanswered.indexOf(each), 1);
		const said = `${this.writer.program} took ${taken.message.id} before ${passed.map((each) => `${each.message.id} (${quoted(each.message.text)})`).join(", ")}, written earlier: it reads its input in order, so ${passed.length === 1 ? "that one" : "those"} will never be answered (passed over — DevHub's bug)`;
		this.writer.notice(
			"error",
			NOTICE_WORDS.passedOver(this.writer.agent),
			said,
		);
	}

	/**
	 * The messages a turn's end answers, out of those waiting for one: the
	 * ones the turn took in (echoed), and no other — the CLI echoes every
	 * message it reads (measured: words, a prompt command of the person's
	 * own, an unknown command, a prompt whose request the API refused, one
	 * interrupted at once, one interrupted while the API was retried), so
	 * words it never echoed it never read, and they keep waiting (one
	 * written before a message it took is passed over, `passOver`). The one
	 * exception is a command the CLI runs by itself, without the model and
	 * without an echo (`localCommandOf`). With nothing answered, the turn
	 * was one the CLI started by itself. Read only: the caller settles them
	 * once the turn's end is in the transcript (`answered`), and says
	 * `problem`.
	 */
	answeredBy(line: Extract<ClaudeLine, { type: "result" }>): TurnAnswered {
		const taken = this.unanswered.filter((each) => each.taken);
		if (taken.length > 0) return { answered: taken, problem: undefined };
		return this.localCommandOf(line);
	}

	/**
	 * The command a turn's end that took nothing answers: a local command's
	 * end, by what it says of itself — the two things every local command
	 * measured says (`/compact` that compacted or had nothing to, `/cost`,
	 * `/effort`, `/clear` and its aliases `/reset` and `/new`, on 2.1.284
	 * and 2.1.336). `local_command` names the command as it was written
	 * (`reset`, not `clear`): the oldest message waiting that invokes that
	 * name is the one, never another by its place; a name nothing waiting
	 * invokes is said, and answers nothing. `num_turns` 0 with no name (a
	 * CLI that names none) answers the oldest command waiting. Anything else
	 * asked the model — the CLI started it — and a command waits for its own
	 * end.
	 */
	private localCommandOf(
		line: Extract<ClaudeLine, { type: "result" }>,
	): TurnAnswered {
		const waiting = this.commands();
		if (line.localCommand !== undefined) {
			const name = `/${line.localCommand}`;
			const named = invoking(waiting, name);
			if (named !== undefined) return { answered: [named], problem: undefined };
			return {
				answered: [],
				problem: `${this.writer.program} ended a local command, ${name}, that no command DevHub wrote and is waiting on invokes${waiting.length === 0 ? "" : ` (waiting: ${listed(waiting)})`}: it answers none of them`,
			};
		}
		if (line.modelTurns === 0 && waiting[0] !== undefined)
			return { answered: [waiting[0]], problem: undefined };
		return { answered: [], problem: undefined };
	}

	/** A command a turn's end answered with no echo, drawn where it was sending: the command line with what the CLI said. */
	drawUnechoed(
		message: SendingMessage,
		line: Extract<ClaudeLine, { type: "result" }>,
	): void {
		// Drawn already by its own account of what it ran: that is the place.
		const ran =
			this.ranCommand === undefined
				? undefined
				: this.writer.entry(this.ranCommand);
		this.writer.emit({
			type: "entry",
			entry:
				ran?.kind === "command" && ran.send === undefined
					? { ...ran, send: message.id }
					: {
							kind: "command",
							id: entryId(`command:${message.id}`),
							parent: null,
							line: message.text.trim(),
							// What the CLI said, answering without the model.
							output:
								line.result === undefined || line.result === ""
									? undefined
									: line.result,
							failed: line.isError,
							send: message.id,
						},
		});
		this.sayWhyRan(message);
	}

	/** Under a command the person did not ask for: why it ran. */
	sayWhyRan(message: SendingMessage): void {
		if (message.origin === "auto-compact")
			this.writer.notice("info", NOTICE_WORDS.autoCompacted(), undefined);
	}

	/**
	 * At a turn's end: the message that was next in line (`nextUp`) and is
	 * still neither taken nor answered is overdue — the CLI reads its input
	 * in order, and a turn has ended since it was first up. Logged and said,
	 * once a message; it still waits, and is not overdue once it is taken
	 * (`notOverdue`). Words and commands alike, written
	 * during a turn or while none was open. The measured order of a queue
	 * (a command written during a turn waits for that turn's end, then runs
	 * with a result of its own; words join the running turn or take the
	 * next) never makes one overdue. Then the next in line is the oldest
	 * not taken. A CLI that goes silent prints no end to say it at: that is
	 * the turn's to call stuck.
	 */
	sayOverdue(): void {
		const due = this.unanswered.find(
			(each) => each.message.id === this.nextUp && !each.taken,
		);
		this.nextUp = this.unanswered.find((each) => !each.taken)?.message.id;
		if (due === undefined) return;
		const id = overdueNotice(due.message.id);
		if (this.writer.entry(id) !== undefined) return;
		const said = `${this.writer.program} ended a turn without taking ${due.message.id} (${quoted(due.message.text)}), next in line since the turn's end before it or written with nothing ahead: it still waits, and may never be answered`;
		console.warn(`[devhub] ${said}`);
		this.writer.notice(
			"warning",
			NOTICE_WORDS.overdue(this.writer.agent),
			said,
			undefined,
			{ id, logged: true },
		);
	}
}
