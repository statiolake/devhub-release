/**
 * The threads Codex runs subagents on: which call started each (its entries
 * hang under that call's), what it is called, what it is running, and what it
 * said before DevHub knew where to draw it.
 */

import type { SessionId } from "../../../../model/ids.js";
import type { JsonValue } from "../../../../model/jsonValue.js";
import type { Item } from "./items.js";
import type { TurnFacts } from "./decode.js";
import type { TranscriptWriter } from "../transcriptWriter.js";
import { NOTICE_WORDS } from "../../../../model/noticeWords.js";
import {
	entryId,
	type EntryId,
	type StartedWorkState,
	type ToolEntry,
	type TranscriptEntry,
	isSpawn,
} from "../../../../model/conversation.js";

/** An item, by its thread too: what Codex says of one names both. */
export interface ItemOfThread {
	readonly threadId: string;
	readonly itemId: string;
}

/** The entry of an item: by its thread too, since a child thread numbers its items afresh. */
export function itemEntryId(threadId: string, itemId: string): EntryId {
	return entryId(`${threadId}/${itemId}`);
}

/**
 * How many words (an item, a turn's start or end) DevHub keeps of a child
 * thread it cannot place yet. Many more than a subagent says in the moment
 * between its thread starting and the call that started it being reported;
 * a bound so a thread that is never placed cannot grow without end. A thread
 * that says more is given up (`abandoned`).
 */
const HELD_LIMIT = 1000;

const SUBAGENT_TURN_UNKNOWN =
	"このサブエージェントがどのターンを実行中か Codex がまだ伝えていないため、中断する対象がありません。";

export class ChildThreads {
	/** Child thread → the tool entry that started it. */
	private readonly parents = new Map<string, EntryId>();

	private readonly labels = new Map<string, string>();

	/** The turn each child thread is running, while it runs one. */
	private readonly turns = new Map<string, string>();
	/** Child threads app-server says the person may start and steer turns of. */
	private readonly directInput = new Set<string>();
	/**
	 * What child threads said before DevHub knew which call started them, by
	 * thread, to be drawn once each is linked (`link`): each item's latest
	 * word and each turn's start and end, in the order first said, at most
	 * `HELD_LIMIT` of them a thread. Deltas are not kept: the item's
	 * completion carries what they add up to.
	 */
	private readonly held = new Map<string, Map<string, () => void>>();
	/**
	 * Child threads that said more than `HELD_LIMIT` before being placed:
	 * what they say is not drawn, even once the call that started one is
	 * named, since part of it is gone. One warning says so.
	 */
	private readonly abandoned = new Set<string>();

	constructor(
		private readonly writer: TranscriptWriter,
		/** The conversation's own thread. */
		private readonly main: () => SessionId | undefined,
	) {}

	/** app-server was replaced: what its threads were running, and said unplaced, went with it. */
	serverReplaced(): void {
		this.turns.clear();
		this.directInput.clear();
		this.held.clear();
		this.abandoned.clear();
	}

	/** The conversation goes on with another thread: none of these is a child of it. */
	forget(): void {
		this.parents.clear();
		this.labels.clear();
		this.held.clear();
		this.abandoned.clear();
	}

	turnStarted(threadId: string, turn: string): void {
		this.turns.set(threadId, turn);
		// A subagent's thread taking a turn is the subagent running, whether
		// or not a `subAgentActivity` item says so too.
		this.setState(threadId, "running", undefined);
	}

	turnEnded(threadId: string, status: TurnFacts["status"]): void {
		this.turns.delete(threadId);
		this.setState(
			threadId,
			status === "completed"
				? "succeeded"
				: status === "interrupted"
					? "interrupted"
					: "failed",
			undefined,
		);
	}

	/** The turn `threadId` is running, if it runs one. */
	turnOf(threadId: string): string | undefined {
		return this.turns.get(threadId);
	}

	/** What the call that starts `threadId` is told of it: its name, and whether it takes the person's messages. */
	labelOf(threadId: string): string | undefined {
		return this.labels.get(threadId);
	}

	canTakeMessages(threadId: string): boolean {
		return this.directInput.has(threadId);
	}

	/** The call that started `threadId`, if DevHub knows it. */
	callOf(threadId: string): EntryId | undefined {
		return this.parents.get(threadId);
	}

	/** The first thread the call `spawn` started, the one its entry is drawn for. */
	startedBy(spawn: EntryId): string | undefined {
		return [...this.parents].find(([, parent]) => parent === spawn)?.[0];
	}

	/**
	 * A turn of the conversation's thread ended. Every call a turn made is
	 * reported by its end, so a child thread still waiting to be placed was
	 * started by none DevHub was told of.
	 */
	sayUnplaced(): void {
		for (const thread of this.held.keys()) {
			this.writer.noticeOnce(
				`unplaced/${thread}`,
				"warning",
				NOTICE_WORDS.subagentUnplaced(this.writer.agent),
				`${this.writer.program} ran subagent thread ${thread} but never said which call started it, so what that thread did is not shown.`,
				undefined,
			);
		}
	}

	/** Where a thread's entries hang: the top level, under the call that started it, or nowhere known. */
	parentOf(threadId: string): EntryId | null | undefined {
		if (threadId === this.main()) return null;
		return this.parents.get(threadId);
	}

	/** Where an entry of `threadId` is written: under its Agent's, or the thread's own (none named: the thread's). */
	under(threadId: string | null): { readonly parent: EntryId | null } {
		return {
			parent: threadId === null ? null : (this.parentOf(threadId) ?? null),
		};
	}

	/**
	 * Whether what `threadId` says can be drawn now: the main thread's always,
	 * a child thread's once it is linked to the call that started it, unless
	 * it was given up before that.
	 */
	placed(threadId: string): boolean {
		return (
			!this.abandoned.has(threadId) && this.parentOf(threadId) !== undefined
		);
	}

	/**
	 * Whether what `threadId` says is not to be drawn now. If the thread
	 * waits for its link, `replay` waits under `key`: a later word under the
	 * same key (an item's completion after its start) takes the earlier one's
	 * place.
	 */
	waits(threadId: string, key: string, replay: () => void): boolean {
		if (this.placed(threadId)) return false;
		if (this.abandoned.has(threadId)) return true;
		const waiting = this.held.get(threadId) ?? new Map<string, () => void>();
		if (!waiting.has(key) && waiting.size === HELD_LIMIT) {
			this.held.delete(threadId);
			this.abandoned.add(threadId);
			this.writer.noticeOnce(
				`unplaced/${threadId}`,
				"warning",
				NOTICE_WORDS.subagentUnplaced(this.writer.agent),
				`${this.writer.program} said more on subagent thread ${threadId} than DevHub keeps before it knows which call started the thread, so what that thread did is not shown.`,
				undefined,
			);
			return true;
		}
		waiting.set(key, replay);
		this.held.set(threadId, waiting);
		return true;
	}

	/**
	 * A child thread is the work of the call `spawn`: its entries hang under
	 * that call's, and what it said before DevHub knew so is drawn now, in the
	 * order it said it. Codex names the call either way it reports one — a
	 * `collabAgentToolCall` `spawnAgent` naming the thread, or a
	 * `subAgentActivity` `started` (multi-agent v2, which draws no call
	 * item) — and the first call named for a thread keeps it.
	 */
	link(threadId: string, spawn: EntryId): void {
		if (this.parents.has(threadId)) return;
		this.parents.set(threadId, spawn);
		// Given up: how the subagent stands is not known either.
		if (this.abandoned.has(threadId))
			return this.setState(threadId, "unknown", undefined);
		const waiting = this.held.get(threadId);
		this.held.delete(threadId);
		for (const replay of waiting?.values() ?? []) replay();
	}

	/**
	 * What works in the background, as the transcript has it, after each line:
	 * every subagent running. Codex starts each on a thread of its own that
	 * runs beside the turn that started it, and tells of no other background
	 * task — a command it keeps running after its call has returned reports no
	 * end, so it cannot be listed honestly. `keep` leaves out calls about to be
	 * taken back.
	 */
	report(keep: (entry: TranscriptEntry) => boolean = () => true): void {
		const tasks = this.writer.current.entries.flatMap((entry) =>
			entry.kind === "tool" && entry.spawns?.state === "running" && keep(entry)
				? [
						{
							id: entry.id,
							kind: "subagent" as const,
							title: entry.spawns.label,
							call: entry.id,
							// Stopped by interrupting its threads' turns, once one is known.
							stoppable:
								this.runningThreadsOf(entry.id).length > 0
									? (true as const)
									: { reason: SUBAGENT_TURN_UNKNOWN },
						},
					]
				: [],
		);
		this.writer.backgroundTasks(tasks);
	}

	/** The spawn entry of a child thread, if DevHub knows it. */
	private spawnEntry(threadId: string): ToolEntry | undefined {
		const id = this.parents.get(threadId);
		const entry = id === undefined ? undefined : this.writer.entry(id);
		return isSpawn(entry) ? entry : undefined;
	}

	setState(
		threadId: string,
		state: StartedWorkState,
		about: Item | undefined,
	): void {
		const entry = this.spawnEntry(threadId);
		if (entry === undefined) {
			if (about === undefined) return; // a status report about an agent DevHub never saw started
			return this.writer.noticeOnce(
				`unstarted/${threadId}`,
				"warning",
				NOTICE_WORDS.subagentUnplaced(this.writer.agent),
				`${this.writer.program} reported on subagent thread ${threadId}, which DevHub never saw started.`,
				about as unknown as JsonValue,
			);
		}
		this.writer.spawnState(entry, state);
	}

	/** A child thread takes the person's messages: its spawn entry says so, once DevHub knows it. */
	takesMessages(threadId: string): void {
		this.directInput.add(threadId);
		const entry = this.spawnEntry(threadId);
		if (entry === undefined || entry.spawns!.takesMessages) return;
		this.writer.emit({
			type: "entry",
			entry: { ...entry, spawns: { ...entry.spawns!, takesMessages: true } },
		});
	}

	relabel(threadId: string, label: string): void {
		this.labels.set(threadId, label);
		const entry = this.spawnEntry(threadId);
		if (entry === undefined || entry.spawns!.label === label) return;
		this.writer.emit({
			type: "entry",
			entry: { ...entry, spawns: { ...entry.spawns!, label } },
		});
	}

	/** The subagent threads a spawn call started that are running a turn now, with that turn. */
	runningThreadsOf(spawn: EntryId): readonly [string, string][] {
		return [...this.parents].flatMap(([thread, parent]) => {
			const turn = this.turns.get(thread);
			return parent === spawn && turn !== undefined ? [[thread, turn]] : [];
		});
	}
}
