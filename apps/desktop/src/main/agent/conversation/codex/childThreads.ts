/**
 * The threads Codex runs subagents on: which call started each, what it is
 * called, what it is running, and what it said before DevHub knew where to draw
 * it.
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
 * between its thread starting and the call that started it being reported; a
 * bound so a thread that is never placed cannot grow without end.
 */
const HELD_LIMIT = 1000;

const SUBAGENT_TURN_UNKNOWN =
	"このサブエージェントがどのターンを実行中か Codex がまだ伝えていないため、中断する対象がありません。";

export class ChildThreads {
	/** Child thread → the tool entry that started it. */
	private readonly parents = new Map<string, EntryId>();

	private readonly labels = new Map<string, string>();

	private readonly turns = new Map<string, string>();
	/** `ThreadFacts.takesDirectInput`. */
	private readonly directInput = new Set<string>();
	/**
	 * What child threads said before DevHub knew which call started them, by
	 * thread, to be drawn once each is linked (`link`): each item's latest word
	 * and each turn's start and end, in the order first said. Deltas are not kept:
	 * the item's completion carries what they add up to.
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

	turnOf(threadId: string): string | undefined {
		return this.turns.get(threadId);
	}

	labelOf(threadId: string): string | undefined {
		return this.labels.get(threadId);
	}

	canTakeMessages(threadId: string): boolean {
		return this.directInput.has(threadId);
	}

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
			this.sayNotShown(
				thread,
				`ran subagent thread ${thread} but never said which call started it`,
			);
		}
	}

	private sayNotShown(thread: string, why: string): void {
		this.writer.noticeOnce(
			`unplaced/${thread}`,
			"warning",
			NOTICE_WORDS.subagentUnplaced(this.writer.agent),
			`${this.writer.program} ${why}, so what that thread did is not shown.`,
			undefined,
		);
	}

	/** Null: the top level. Undefined: not known yet. */
	parentOf(threadId: string): EntryId | null | undefined {
		if (threadId === this.main()) return null;
		return this.parents.get(threadId);
	}

	under(threadId: string | null): { readonly parent: EntryId | null } {
		return {
			parent: threadId === null ? null : (this.parentOf(threadId) ?? null),
		};
	}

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
			this.sayNotShown(
				threadId,
				`said more on subagent thread ${threadId} than DevHub keeps before it knows which call started the thread`,
			);
			return true;
		}
		waiting.set(key, replay);
		this.held.set(threadId, waiting);
		return true;
	}

	/**
	 * Codex names the call one of two ways (`docs/agent-gui.md`, "Subagents"), and
	 * the first call named for a thread keeps it.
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
	 * Only subagents: app-server reports no end for a command it keeps running
	 * after its call has returned (`docs/agent-gui.md`). `keep` leaves out calls
	 * about to be taken back.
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

	takesMessages(threadId: string): void {
		this.directInput.add(threadId);
		const entry = this.spawnEntry(threadId);
		if (entry === undefined || entry.spawns!.takesMessages) return;
		this.writer.emit({
			kind: "entry",
			entry: { ...entry, spawns: { ...entry.spawns!, takesMessages: true } },
		});
	}

	relabel(threadId: string, label: string): void {
		this.labels.set(threadId, label);
		const entry = this.spawnEntry(threadId);
		if (entry === undefined || entry.spawns!.label === label) return;
		this.writer.emit({
			kind: "entry",
			entry: { ...entry, spawns: { ...entry.spawns!, label } },
		});
	}

	runningThreadsOf(spawn: EntryId): readonly [string, string][] {
		return [...this.parents].flatMap(([thread, parent]) => {
			const turn = this.turns.get(thread);
			return parent === spawn && turn !== undefined ? [[thread, turn]] : [];
		});
	}
}
