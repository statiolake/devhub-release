import type { OrchestratorLoop } from "./orchestratorLoop.js";
import { subjectKey } from "../../model/subject.js";
import type { Reread } from "../../model/taskMoment.js";
import type { TaskId, GateId } from "../../model/ids.js";
import {
	type GitHubItem,
	type GitHubItemId,
	gitHubItemUrl,
	itemId,
} from "../../model/github.js";
import { reasonOf } from "../../model/failure.js";
import { notReadFromGitHub } from "../../model/wait.js";
import { conditionKey, nextRung, type Row } from "../../model/row.js";
import { NetworkWatch } from "./networkWatch.js";
import type { TaskStore } from "./taskStore.js";
import { type Reason, reasonIn } from "../../model/refusal.js";
import { cardItem, type TaskCards } from "./taskCards.js";
import { gateItems, type CardRead, type CardReads } from "./cardReads.js";
import type { OrchestratorServicePorts } from "./orchestratorService.js";
import { sweptSince } from "../../model/passTimes.js";
import type { TaskActs } from "./taskActs.js";
import { isRateLimited } from "../shell/githubHttp.js";

/**
 * How long a card read again before a line stands for it (`freshRow`): a line
 * goes as soon as its cards are read, so one that did not by then could not
 * (the mode turned off, the leader gone), and is read for again.
 */
const FRESH_FOR_MS = 5 * 60_000;

/** Where a re-read before telling stands (`#readAgain`): `unread`, it failed. */
export type FreshState = "reading" | "read" | "unread";

/** What something is told of: a task, or a row about none, by its condition (`conditionKey`). */
export type ToldOf =
	| { readonly kind: "task"; readonly id: TaskId }
	| { readonly kind: "row"; readonly key: string };

const textOf = (about: ToldOf): string =>
	about.kind === "task" ? `task ${about.id}` : `row ${about.key}`;

/** What is about to be told, and the cards it rests on, read again first (`#readAgain`). */
interface Telling {
	readonly about: ToldOf;
	/** What of it is told: other conditions are another telling, read for anew. */
	readonly key: string;
	/** It, in the log. */
	readonly what: string;
	/** Its cards, as `readCards` takes them. */
	readonly cards:
		| Required<Pick<CardRead, "tasks">>
		| Required<Pick<CardRead, "links" | "linksOnly">>;
	/** A read of them already begun that serves as well: whether all were read. */
	readonly recent?: Promise<boolean> | undefined;
	/** Whether cards that could not be read may be asked for again now. */
	readonly due: () => boolean;
	/** They could not be read, for `why` (`cards`: each that was not); not for the rate limit. */
	readonly failed: (
		why: Reason,
		cards: Awaited<ReturnType<CardReads["readCards"]>>,
	) => void;
	readonly over: (read: boolean) => void;
}

export interface CardRereadsPorts
	extends Pick<OrchestratorLoop, "now" | "observe"> {
	readonly host: Pick<
		OrchestratorServicePorts,
		"readCard" | "settings" | "log"
	>;
	readonly store: Pick<TaskStore, "taskMark" | "gate" | "task">;
	readonly network: NetworkWatch;
	readonly cards: Pick<TaskCards, "cardFacts">;
	readonly acts: TaskActs;
	readonly cardReads: CardReads;
	readonly overdueBlocks: (gateId: GateId) => readonly TaskId[] | undefined;
	readonly githubPolled: () => void;
}

/**
 * GitHub read again before something is told (docs/orchestrator.md, "Reading
 * GitHub: allow on the cache, deny on a fresh read"): each telling's re-read,
 * by the task or the row it is about.
 */
export class CardRereads {
	constructor(private readonly ports: CardRereadsPorts) {}

	/**
	 * How the re-read of the cards `row` — about no task — rests on stands, begun
	 * now where it is due (`#readAgain`).
	 */
	freshRow(row: Row): FreshState {
		const links = this.#cardsUnder(row);
		const about: ToldOf = { kind: "row", key: conditionKey(row) };
		const was = this.#fresh.get(textOf(about));
		if (was?.state === "read" && this.ports.now() - was.at > FRESH_FOR_MS)
			this.freshDone(about);
		return this.#readAgain({
			about,
			// A row gone and back since is another telling.
			key: String(row.at),
			what: `${row.kind} (${subjectKey(row.subject)})`,
			cards: { links, linksOnly: true },
			due: () => links.every((item) => this.ports.cardReads.due(item)),
			failed: (why, cards) => {
				for (const one of cards.length > 0
					? cards
					: links.map((item) => ({ item, reason: why, gone: undefined })))
					this.ports.cardReads.cardUnread(
						one.item,
						one.reason,
						one.gone === true,
					);
			},
			// Judged again as after any reading, the sync's rows too; once for
			// the rows read together.
			over: () => {
				const reading = [...this.#fresh.values()].some(
					(one) => one.state === "reading" && "links" in one.cards,
				);
				if (!reading) this.ports.githubPolled();
			},
		});
	}

	/**
	 * The cards `row`, about no task, rests on (`docs/orchestrator.md`, "Reading
	 * GitHub: allow on the cache, deny on a fresh read").
	 */
	#cardsUnder(row: Row): readonly GitHubItem[] {
		const { subject } = row;
		if (subject.kind === "item") {
			return [cardItem(this.ports.cards.cardFacts(), subject.key) ?? []].flat();
		}
		const gate =
			subject.kind === "gate" ? this.ports.store.gate(subject.id) : undefined;
		if (gate === undefined) return [];
		const held =
			this.ports.host.settings().github.workflows === undefined
				? undefined
				: this.ports.overdueBlocks(gate.id);
		return this.ports.cardReads.freshCards({
			links: gateItems(gate),
			tasks: held ?? [],
		});
	}

	/**
	 * Whether what is about to be told about task `id`, on `rows`, rests on GitHub
	 * read fresh (`#readAgain`, the task's cards); none: nothing is told, and the
	 * read made for it is let go. Kept while the task stays quiescent with the
	 * same to tell; anything else (`freshDone`) lets it go, so the next telling
	 * reads again.
	 */
	freshBefore(id: TaskId, rows: readonly Row[]): boolean {
		const about: ToldOf = { kind: "task", id };
		if (rows.length === 0) {
			this.freshDone(about);
			return true;
		}
		const key = rows
			.map((one) => `${conditionKey(one)}\t${String(nextRung(one))}`)
			.sort()
			.join("\n");
		// A fresh read of the task's cards started since anyone last worked
		// on it (the turn-end check's, a refusal's) is the one: not read
		// twice in one quiescent stretch — but one that failed is no reading.
		const recent = this.#freshReads.get(id);
		return (
			this.#readAgain({
				about,
				key,
				what: this.ports.store.taskMark(id),
				cards: { tasks: [id] },
				recent:
					recent === undefined || recent.at < (this.#activeAt.get(id) ?? 0)
						? undefined
						: recent.outcome,
				due: () => this.ports.acts.actDue(this.ports.store.task(id), "read"),
				failed: (why, cards) => {
					this.ports.acts.actFailed(
						id,
						"read",
						reasonIn(why, notReadFromGitHub),
						{
							// Every one of them not there for this token: that card's
							// failure; else GitHub's, which may answer the next time.
							card:
								cards.length > 0 && cards.every((one) => one.gone === true)
									? itemId(cards[0]!.item)
									: undefined,
						},
					);
				},
				over: (read) => {
					if (!read) return;
					this.ports.acts.actWorked(id, "read");
					this.ports.observe();
				},
			}) === "read"
		);
	}

	/**
	 * GitHub read again before `telling` goes. Nothing is told while it is read;
	 * the pass after judges again on what GitHub said, and tells only what still
	 * holds — the same conditions (`Telling.key`). Not read, it is read again once
	 * `Telling.due`; refused for the rate limit, each sweep. What rests on no card
	 * is told at once, and nothing is read while the network is away.
	 */
	#readAgain(telling: Telling): FreshState {
		const { about, key, cards } = telling;
		if (this.ports.cardReads.freshCards(cards).length === 0) return "read";
		if (this.ports.network.away) return "unread";
		const was = this.#fresh.get(textOf(about));
		const again = was?.key === key ? was : undefined;
		if (
			again !== undefined &&
			(again.state !== "unread" ||
				!sweptSince(again.at, this.ports.now()) ||
				!telling.due())
		)
			return again.state;
		this.#fresh.set(textOf(about), {
			about,
			key,
			cards,
			state: "reading",
			at: this.ports.now(),
			limited: again?.limited === true,
		});
		const over = (read: boolean, limited = false): void => {
			if (this.#fresh.get(textOf(about))?.key !== key) return;
			this.#fresh.set(textOf(about), {
				about,
				key,
				cards,
				state: read ? "read" : "unread",
				at: this.ports.now(),
				limited,
			});
			telling.over(read);
		};
		const failed = (
			why: Reason,
			unreadable: Awaited<ReturnType<CardReads["readCards"]>>,
			limited: boolean,
		): void => {
			this.ports.host.log(
				`[loop] ${telling.what}: nothing told: its cards could not be read again: ${why.message}`,
			);
			if (!limited) telling.failed(why, unreadable);
			over(false, limited);
		};
		const recent = again === undefined ? telling.recent : undefined;
		if (recent !== undefined) {
			void recent.then((ok) => {
				over(ok);
			});
			return "reading";
		}
		void this.ports.cardReads
			.readCards({
				operation: `the re-read before telling ${telling.what}`,
				...cards,
				fresh: true,
				tolerate: true,
			})
			.then(
				(unreadable) => {
					if (unreadable.length === 0) {
						over(true);
						return;
					}
					failed(
						{
							message: unreadable
								.map(
									(one) => `${gitHubItemUrl(one.item)}: ${one.reason.message}`,
								)
								.join("; "),
							shown: unreadable
								.map((one) => `${gitHubItemUrl(one.item)}: ${one.reason.shown}`)
								.join("\n"),
						},
						unreadable,
						unreadable.some((one) => one.limited === true),
					);
				},
				(error: unknown) => {
					failed(reasonOf(error), [], isRateLimited(error));
				},
			);
		return "reading";
	}

	/** `about` was told, or has nothing to tell now, or is not quiescent: its fresh read is let go. */
	freshDone(about: ToldOf): void {
		this.#fresh.delete(textOf(about));
	}

	/** Each re-read before telling, by the text of what is told. */
	readonly #fresh = new Map<
		string,
		Pick<Telling, "about" | "key" | "cards"> & {
			readonly state: FreshState;
			readonly at: number;
			readonly limited: boolean;
		}
	>();

	/**
	 * A fresh read of `tasks`' cards started now (`readCards`): one a telling
	 * about them may rest on (`freshBefore`).
	 */
	noteFresh(
		taskIds: readonly TaskId[],
		done: Promise<readonly unknown[]>,
	): void {
		const outcome = done.then(
			(unreadable) => unreadable.length === 0,
			() => false,
		);
		for (const id of taskIds)
			this.#freshReads.set(id, { at: this.ports.now(), outcome });
	}

	/** When it started, and whether every card was read. */
	readonly #freshReads = new Map<
		TaskId,
		{ readonly at: number; readonly outcome: Promise<boolean> }
	>();

	/** When each task was last judged not quiescent (`OrchestratorService.#pass`): its quiescent stretch starts after. */
	readonly #activeAt = new Map<TaskId, number>();

	/** When the observation running now started (`OrchestratorService.#observe`). */
	#observedAt = 0;

	/** The cards a line about no task waits for, not read again yet (`freshRow`), by key. */
	awaitedCards(): ReadonlySet<GitHubItemId> {
		return new Set(
			[...this.#fresh.values()].flatMap((one) =>
				one.state === "read" || !("links" in one.cards)
					? []
					: one.cards.links.map(itemId),
			),
		);
	}

	/** An observation starts at `now`. */
	observing(now: number): void {
		this.#observedAt = now;
	}

	/** Task `id` is not quiescent by the observation running now. */
	active(id: TaskId): void {
		this.#activeAt.set(id, this.#observedAt);
	}

	/** When what is known of task `id`'s cards was read. */
	readAt(id: TaskId): number {
		return this.#freshReads.get(id)?.at ?? this.#observedAt;
	}

	of(about: ToldOf): Reread | undefined {
		const one = this.#fresh.get(textOf(about));
		return one === undefined
			? undefined
			: { reading: one.state === "reading", limited: one.limited };
	}

	/** Only the re-reads for rows that stand are kept (`rows`: their conditions' keys). */
	keepRows(rows: ReadonlySet<string>): void {
		for (const { about } of [...this.#fresh.values()])
			if (about.kind === "row" && !rows.has(about.key)) this.freshDone(about);
	}

	/** Only what is held of a task that is open is kept. */
	keepTasks(open: (id: TaskId) => boolean): void {
		for (const { about } of [...this.#fresh.values()])
			if (about.kind === "task" && !open(about.id)) this.freshDone(about);
		for (const map of [this.#activeAt, this.#freshReads])
			for (const id of [...map.keys()]) if (!open(id)) map.delete(id);
	}
}
