import type { OrchestratorLoop } from "./orchestratorLoop.js";
import {
	taskMark,
	taskTag,
	type TaskId,
} from "../../model/orchestrationIds.js";
import { CARD_ACCESS_WORDS } from "../../model/projectStatus.js";
import type { Ledger } from "./ledger.js";
import {
	type GitHubItem,
	type GitHubItemId,
	distinctItems,
	gitHubItemUrl,
	issueName,
	itemId,
} from "../../model/github.js";
import { CardGoneError } from "./cardGone.js";
import { dateTime } from "../../model/clockTime.js";
import { failureText, reasonOf } from "../../model/failure.js";
import type { Task } from "../../model/tasks.js";
import type { LinkedDue } from "./githubItems.js";
import type { Gate } from "../../model/plan.js";
import {
	cardTreeOf,
	cardsOf,
	pullKeysOf,
	controllingIssue,
} from "../../model/cardTree.js";
import { conditionKey } from "../../model/row.js";
import {
	type Cause,
	type UnreadWait,
	workflowStepWords,
	unreadOn,
} from "../../model/wait.js";
import type { WorkflowReading } from "../../model/projectWorkflow.js";
import { NetworkWatch } from "./networkWatch.js";
import {
	failedAct,
	needsPerson,
	networkBack,
	shownFailure,
	triedNow,
	withFailure,
	type FailedAct,
} from "../../model/failedAct.js";
import type { TaskStore } from "./taskStore.js";
import { type Reason, Refusal } from "../../model/refusal.js";
import { because } from "../../model/notice.js";
import type { OrchestratorServicePorts } from "./orchestratorService.js";
import { cardItemsOf } from "../../model/tasks.js";
import { unreadRoots, type TaskCards } from "./taskCards.js";
import type { TaskActs } from "./taskActs.js";
import type { OwnFailures } from "./ownFailures.js";
import type { CardRereads } from "./cardRereads.js";
import { isRateLimited } from "../shell/githubHttp.js";

/**
 * How many cards are read on demand at once (`#readCards`): a line about every
 * assigned Issue asks for each of them, and GitHub refuses who asks for much
 * at one moment.
 */
const CARDS_AT_ONCE = 10;

export interface CardReadsPorts
	extends Pick<OrchestratorLoop, "now" | "observe"> {
	/** What the service was handed. */
	readonly host: Pick<OrchestratorServicePorts, "readCard" | "log">;
	readonly store: Pick<
		TaskStore,
		"gates" | "rows" | "syncPulls" | "task" | "tasks"
	>;
	readonly ledger: Pick<Ledger, "addOneOff">;
	readonly network: NetworkWatch;
	readonly cards: TaskCards;
	readonly acts: Pick<TaskActs, "whenBack">;
	readonly ownFailures: OwnFailures;
	readonly rereads: () => CardRereads;
}

/** What `readCards` is asked to read, and for what. */
export interface CardRead {
	readonly operation: string;
	readonly tasks?: readonly TaskId[];
	readonly links?: readonly GitHubItem[];
	readonly fresh?: true;
	readonly linksOnly?: true;
	/**
	 * A card that cannot be read is no failure (nothing raised, nothing
	 * thrown): the reasons come back, for the caller to say them.
	 */
	readonly tolerate?: true;
}

/** A card that could not be read, and why. */
interface UnreadCard {
	readonly item: GitHubItem;
	readonly reason: Reason;
	/** GitHub answered for the card itself: not found, or no access (`CardGoneError`). */
	readonly gone?: true;
	/** GitHub's rate limit refused the read: a wait, no failure. */
	readonly limited?: true;
}

/** A card whose read failed, and the failure. */
interface FailedRead {
	readonly item: GitHubItem;
	readonly error: unknown;
}

/**
 * The cards GitHub is asked for one by one: for an operation that needs them,
 * for a line about to be told, and for the linked ones no pass has read; and
 * those that could not be read, tried again.
 */
export class CardReads {
	constructor(private readonly ports: CardReadsPorts) {}

	/**
	 * The cards an operation needs, read first (`docs/orchestrator.md`, "One
	 * controlling Issue"): each root card of `tasks`' trees, and each of `links`
	 * (the ones about to be linked), that GitHub has not been read for is
	 * read now, that one card (`readCard`), so the gate rule, the tree and
	 * the lane set run on real facts. A card that cannot be read is fatal:
	 * DevHub raises 「困りごと:」 for it on every open task linking it
	 * (or `tasks`), superseding what is pending there (`#cardReadFailed`),
	 * and this throws the reason. The observe loop calls it only tolerant,
	 * for the cards the passes have not read (`readDue`, `#readUnreadPulls`).
	 *
	 * `fresh`, for an operation that refuses by a card's state or lane (`task
	 * done`, `task drop`, the gate rule): the first round reads every card of
	 * the tasks' lane sets again, read or not, so a reading that lags behind
	 * GitHub never refuses what GitHub allows. The one path of every such
	 * refusal; a card that cannot be read fails as above, never refused on
	 * the old reading.
	 */
	async readCards(request: CardRead): Promise<readonly UnreadCard[]> {
		// A fresh read is one a telling about its tasks may rest on too
		// (`CardRereads.freshBefore`): the same read, not a second.
		const done = this.#readCards(request);
		if (request.fresh === true)
			this.ports.rereads().noteFresh(request.tasks ?? [], done);
		return done;
	}

	async #readCards(
		request: Parameters<CardReads["readCards"]>[0],
	): ReturnType<CardReads["readCards"]> {
		const tried = new Set<GitHubItemId>();
		const unreadable: UnreadCard[] = [];
		const target =
			request.linksOnly === true ? { links: request.links ?? [] } : request;
		// Read the requested cards, reporting all failures from the same batch.
		for (let round = 0; round < 3; round += 1) {
			this.ports.cards.takeCards();
			const wanted = (
				round === 0 && request.fresh === true
					? this.freshCards(target)
					: this.#unreadCards(target)
			).filter((item) => !tried.has(itemId(item)));
			if (wanted.length === 0) return unreadable;
			for (const item of wanted) tried.add(itemId(item));
			const failures: FailedRead[] = [];
			await Promise.all(
				wanted.map(async (item) => {
					try {
						await this.#readCard(item);
					} catch (error: unknown) {
						failures.push({ item, error });
					}
				}),
			);
			this.ports.cards.takeCards();
			if (failures.length > 0 && request.tolerate === true) {
				for (const failure of failures)
					unreadable.push({
						item: failure.item,
						reason: reasonOf(failure.error),
						...(failure.error instanceof CardGoneError
							? { gone: true as const }
							: {}),
						...(isRateLimited(failure.error) ? { limited: true as const } : {}),
					});
				continue;
			}
			if (failures.length > 0) {
				for (const failure of failures) this.#cardReadFailed(request, failure);
				const first = failures[0]!;
				const next = `DevHub は読めるまで読み直します。URL と、${CARD_ACCESS_WORDS}を確かめてください。${failures.length > 1 ? `ほかに ${String(failures.length - 1)} 件のカードも読めませんでした。` : ""}`;
				const why = reasonOf(first.error);
				const url = gitHubItemUrl(first.item);
				throw new Refusal(
					`${request.operation}: DevHub は GitHub から ${url} を読めませんでした: ${why.message}。${next}`,
					`DevHub は GitHub から ${url} を読めませんでした: ${why.shown}\n${next}`,
				);
			}
		}
		return unreadable;
	}

	/** Card `item` read, once fewer than `CARDS_AT_ONCE` are being read. */
	async #readCard(item: GitHubItem): Promise<void> {
		while (this.#cardsReading >= CARDS_AT_ONCE)
			await new Promise<void>((go) => {
				this.#cardsWaiting.push(go);
			});
		this.#cardsReading += 1;
		try {
			await this.ports.host.readCard(item);
		} finally {
			this.#cardsReading -= 1;
			this.#cardsWaiting.shift()?.();
		}
	}

	/** How many cards are being read on demand now, and those that wait to be (`#readCard`). */
	#cardsReading = 0;

	readonly #cardsWaiting: (() => void)[] = [];

	/** Every card of the lane sets of `request`'s open tasks, and its links. */
	freshCards(
		request: Pick<CardRead, "tasks" | "links">,
	): readonly GitHubItem[] {
		return this.#cards(
			request,
			(task) => this.ports.cards.cardsOf(task).tree.cards,
		);
	}

	/** The cards `request` needs that GitHub has not been read for. */
	#unreadCards(
		request: Pick<CardRead, "tasks" | "links">,
	): readonly GitHubItem[] {
		const byKey = this.ports.cards.reading().byKey;
		return this.#cards(request, (task) =>
			unreadRoots(this.ports.cards.cardsOf(task)),
		).filter((item) => byKey?.get(itemId(item)) === undefined);
	}

	/** The cards `ofTask` names of each of `request`'s open tasks, and its links, each once. */
	#cards(
		request: Pick<CardRead, "tasks" | "links">,
		ofTask: (task: Task) => Iterable<GitHubItemId>,
	): readonly GitHubItem[] {
		const ofTasks = (request.tasks ?? []).flatMap((id) => {
			const task = this.ports.store.task(id);
			if (task === undefined) return [];
			const keys = new Set(ofTask(task));
			return cardItemsOf(task).filter((item) => keys.has(itemId(item)));
		});
		return distinctItems([...ofTasks, ...(request.links ?? [])]);
	}

	/**
	 * A card an operation needed could not be read (`readCards`): the
	 * operation is refused with why (by its caller), and the card is kept as
	 * one that cannot be read (`cardUnread`) until a read of it succeeds.
	 * While it is unread its task's cards are unknown: nothing is told on it.
	 */
	#cardReadFailed(
		request: Pick<CardRead, "operation" | "tasks">,
		failure: FailedRead,
	): void {
		const said = reasonOf(failure.error);
		this.ports.host.log(
			`[devhub] github-unread: ${gitHubItemUrl(failure.item)} could not be read (${request.operation}): ${said.message}`,
		);
		if (isRateLimited(failure.error)) return;
		this.cardUnread(failure.item, said, failure.error instanceof CardGoneError);
		this.#sayUnreadable();
	}

	/**
	 * The pull requests GitHub relates to an open task's Issue
	 * (`docs/orchestrator.md`, "One controlling Issue") — the Issue's closing
	 * pull requests and Development links, as read — attached to the task's
	 * record, a convenience beside `task link`. Attached only: the record
	 * is the fact, and nothing is taken off it for GitHub lacking the
	 * relation. One no reading has is read
	 * on demand, once a launch (`#readUnreadPulls`): GitHub answering that
	 * it is not there or not this token's detaches it, said with why; a
	 * failure that may pass leaves it as it is.
	 */
	syncPulls(): void {
		const facts = this.ports.cards.cardFacts();
		const store = this.ports.store;
		const now = this.ports.now();
		const unread: GitHubItem[] = [];
		for (const task of store.tasks()) {
			const issue = controllingIssue(task);
			if (issue === undefined) continue;
			const mine = pullKeysOf(task);
			unread.push(
				...task.pulls.filter((one) => facts.get(itemId(one)) === undefined),
			);
			const related = (facts.get(issue)?.related ?? []).filter(
				(one) => one.kind === "pull" && !mine.includes(itemId(one)),
			);
			if (related.length > 0)
				store.syncPulls(task.id, [...task.pulls, ...related], now);
		}
		this.#readUnreadPulls(unread);
	}

	/**
	 * The pull requests asked of GitHub on demand this launch, by key,
	 * while an open task holds them (`#readUnreadPulls`, `OrchestratorService.#release`).
	 */
	readonly #pullsRead = new Set<GitHubItemId>();

	/**
	 * The open tasks' pull requests no reading has (`pulls`), read on demand,
	 * once each a launch. GitHub answering for the card itself — not found,
	 * or no access (`CardGoneError`) — detaches it from every open task
	 * holding it, said in the log and to the main leader with GitHub's
	 * words; any other failure (the rate limit, a timeout, GitHub's error)
	 * leaves it as it is, unread, for the sweep to read again (`readDue`).
	 */
	#readUnreadPulls(pulls: readonly GitHubItem[]): void {
		const fresh = pulls.filter((pull) => {
			const key = itemId(pull);
			if (this.#pullsRead.has(key)) return false;
			this.#pullsRead.add(key);
			return true;
		});
		if (fresh.length === 0) return;
		void this.readCards({
			operation: "PR の同期",
			links: fresh,
			linksOnly: true,
			fresh: true,
			tolerate: true,
		}).then(
			(unreadable) => {
				const gone = unreadable.filter((one) => one.gone === true);
				if (gone.length === 0) return;
				const store = this.ports.store;
				const now = this.ports.now();
				const told: string[] = [];
				for (const one of gone) {
					const key = itemId(one.item);
					for (const task of store.tasks()) {
						if (!pullKeysOf(task).includes(key)) continue;
						store.syncPulls(
							task.id,
							task.pulls.filter((each) => itemId(each) !== key),
							now,
						);
						this.ports.host.log(
							`[devhub] orchestrator: ${taskMark(task.id)}'s pull request ${gitHubItemUrl(one.item)} was detached: it is not on GitHub or not this token's to read (${one.reason.message}).`,
						);
						told.push(
							`- ${taskTag(task)}: PR ${issueName(one.item)} を外した: GitHub で見つからないか、読めない (${one.reason.message})`,
						);
					}
				}
				if (told.length === 0) return;
				this.ports.ledger.addOneOff("links_changed", told);
				this.ports.observe();
			},
			(error: unknown) => {
				this.ports.host.log(
					`[devhub] orchestrator: the pull-request sync could not read its unread pull requests: ${failureText(error)}`,
				);
			},
		);
	}

	/** The linked cards read on demand by the sweep (`readDue`) now, by key. */
	readonly #dueReading = new Set<GitHubItemId>();

	/** The cards whose `github_unread` was said and stands. */
	readonly #unreadableSaid = new Set<GitHubItemId>();

	/**
	 * The linked cards whose read on demand failed (`readDue`), by key:
	 * it and the failure, counted as an act's (`failedAct.ts`) — until
	 * one is read, or no longer unread or linked.
	 */
	readonly #unreadable = new Map<
		GitHubItemId,
		{ readonly item: GitHubItem; readonly failed: FailedAct }
	>();

	/** The rate limit last said holding the reads on demand (logged once). */
	#dueHeld: string | undefined;

	/**
	 * The linked cards the passes have not read, read now (`LinkedDue.read`):
	 * the operations' path (`readCards`, one `readCard` a card, tolerant), as
	 * the loop sweeps the tasks — GitHub is read transparently, the passes
	 * only make it rarer. A card read is projected again (the source's
	 * `polled`); one that failed is kept with GitHub's words (`cardUnread`),
	 * and is the tasks' to report (`StalledTasks.step`). The rate limit is no failure: the
	 * card is read after its reset (`held`, logged once). Nothing is read
	 * while this computer has no network.
	 */
	readDue(due: LinkedDue): void {
		if (due.held !== this.#dueHeld && due.held !== undefined)
			this.ports.host.log(
				`[devhub] github-unread: ${String(due.unread.length)} linked card(s) wait for the rate limit: ${due.held}`,
			);
		this.#dueHeld = due.held;
		if (this.ports.network.away) return;
		const items = due.read.filter((item) => {
			const key = itemId(item);
			if (this.#dueReading.has(key)) return false;
			this.#dueReading.add(key);
			return true;
		});
		if (items.length === 0) return;
		const done = () => {
			for (const item of items) this.#dueReading.delete(itemId(item));
		};
		void this.readCards({
			operation: "タスクのカードの見回り",
			links: items,
			linksOnly: true,
			fresh: true,
			tolerate: true,
		}).then(
			(unreadable) => {
				done();
				const failed = new Map(
					unreadable.map((one) => [itemId(one.item), one]),
				);
				let changed = false;
				for (const item of items) {
					const key = itemId(item);
					const failure = failed.get(key);
					if (failure === undefined) {
						changed = this.#unreadable.delete(key) || changed;
						continue;
					}
					// The rate limit is a wait, not a failure: read after its reset.
					if (failure.limited === true) {
						this.ports.host.log(
							`[devhub] github-unread: ${gitHubItemUrl(item)} waits for the rate limit: ${failure.reason.message}`,
						);
						continue;
					}
					this.ports.host.log(
						`[devhub] github-unread: ${gitHubItemUrl(item)} could not be read on demand: ${failure.reason.message}`,
					);
					changed =
						this.cardUnread(item, failure.reason, failure.gone === true) ||
						changed;
				}
				if (changed) this.ports.observe();
			},
			(error: unknown) => {
				done();
				// Never a silent 未読込: each card it was to read failed, said
				// on its tasks, and read again the next pass.
				const reason = reasonOf(error);
				this.ports.host.log(
					`[devhub] github-unread: the sweep could not read its cards: ${reason.message}`,
				);
				for (const item of items) this.cardUnread(item, reason, false);
				this.ports.observe();
			},
		);
	}

	/**
	 * The read of linked card `item` failed with `reason` (`gone`: GitHub
	 * answered that it is not there for this token): counted on the card, but
	 * not what the network's absence did. Whether the tasks over it have
	 * something new to say.
	 */
	cardUnread(item: GitHubItem, reason: Reason, gone: boolean): boolean {
		if (this.ports.network.excuses()) {
			if (this.ports.network.away)
				this.ports.acts.whenBack(() => {
					this.readDue({ read: [item], unread: [item] });
				});
			return false;
		}
		const key = itemId(item);
		const was = this.#unreadable.get(key)?.failed;
		const failed = failedAct(
			withFailure(
				was === undefined ? undefined : [was],
				"read",
				reason,
				this.ports.now(),
				gone ? { card: key } : {},
			),
			"read",
		)!;
		this.#unreadable.set(key, { item, failed });
		return was === undefined || (needsPerson(failed) && !needsPerson(was));
	}

	/** The failed read that keeps a card of task `task`'s unread, when one does. */
	unreadFailure(task: Task): FailedAct | undefined {
		return shownFailure(
			[...cardTreeOf(task).cards].flatMap(
				(key) => this.#unreadable.get(key)?.failed ?? [],
			),
		);
	}

	/** What the reading of task `task`'s cards waits on, while one is not read (`unreadOn`). */
	unreadWait(task: Task): UnreadWait {
		return unreadOn(this.unreadFailure(task), {
			at: this.ports.now(),
			away: this.ports.network.away,
			readsHeld: this.held,
		});
	}

	/** Why `reading` of task `task`'s workflow decides no step, and what will, as an Agent reads it. */
	undecidedWords(
		task: Task,
		reading: Exclude<WorkflowReading, { kind: "matched" }>,
	): string {
		return workflowStepWords(reading, this.unreadWait(task), "message");
	}

	/**
	 * The cards a read failed for (`readDue`, an operation's
	 * `#cardReadFailed`, the re-read before a line, `CardRereads.freshRow`), let go once
	 * read, or no longer linked nor waited for by a line, whose own re-read
	 * goes with its row; the rest said (`#sayUnreadable`). Level: each pass.
	 */
	observeUnreadable(due: LinkedDue | undefined): void {
		const rows = new Set(this.ports.store.rows().map(conditionKey));
		this.ports.rereads().keepRows(rows);
		const linked = new Set(this.taskItems().map(itemId));
		const unread =
			due === undefined ? undefined : new Set(due.unread.map(itemId));
		const awaited = this.ports.rereads().awaitedCards();
		for (const key of [...this.#unreadable.keys()])
			if (
				!awaited.has(key) &&
				(!linked.has(key) || (unread !== undefined && !unread.has(key)))
			)
				this.#unreadable.delete(key);
		this.#sayUnreadable();
	}

	/**
	 * Each card DevHub cannot read from GitHub that only a gate or a line to
	 * the leader waits on, no open task (`github_unread`): DevHub's own
	 * failure, on the アプリ内通知 one per card — its URL, GitHub's words and
	 * when — with 「再試行」 reading it again now; taken down once it is read, or
	 * waited for no more. A task's is
	 * the task's: 未読 meanwhile, and reported on it (`StalledTasks.step`).
	 */
	#sayUnreadable(): void {
		const tasks = cardsOf(this.ports.store.tasks());
		const failureKey = (card: GitHubItemId) => `github_unread:${card}`;
		for (const card of this.#unreadableSaid)
			if (!this.#unreadable.has(card) || tasks.has(card)) {
				this.#unreadableSaid.delete(card);
				this.ports.ownFailures.failureOver(failureKey(card));
			}
		const awaited = this.ports.rereads().awaitedCards();
		for (const [key, one] of this.#unreadable) {
			if (tasks.has(key)) continue;
			this.#unreadableSaid.add(key);
			this.ports.ownFailures.failure(
				failureKey(key),
				{
					...because(
						`GitHub からカードを読めません: ${gitHubItemUrl(one.item)}`,
						one.failed.reason,
					),
					detail: [
						awaited.has(key)
							? "読み直せるまで、このカードについてのリーダーへの通知を止めています。"
							: "ゲートがこのカードを待っています。",
						`GitHub のエラー: ${one.failed.reason.shown}（${dateTime(one.failed.at)}）`,
						`${CARD_ACCESS_WORDS}を確かめてください。`,
					].join("\n"),
				},
				() => {
					this.readDue({ read: [one.item], unread: [one.item] });
				},
			);
		}
	}

	/**
	 * The open tasks' cards (each one's Issue and its pull
	 * requests): read by URL beside the population, so a merged or closed
	 * one is seen and a gate waiting on it is met.
	 */
	taskItems(): readonly GitHubItem[] {
		return distinctItems([
			...this.ports.store.tasks().flatMap(cardItemsOf),
			// What a gate is about is read the same way, linked or not.
			...this.ports.store.gates().flatMap(gateItems),
		]);
	}

	/** Whether a card that could not be read may be asked for again now. */
	due(item: GitHubItem): boolean {
		return (
			this.ports.now() >= (this.#unreadable.get(itemId(item))?.failed.next ?? 0)
		);
	}

	/** The rate limit that holds the reads on demand, in words. */
	get held(): string | undefined {
		return this.#dueHeld;
	}

	/** The network is back at `now`: each card that could not be read is tried now (`readAllUnreadable`). */
	networkBack(now: number): void {
		for (const [key, one] of this.#unreadable)
			this.#unreadable.set(key, {
				...one,
				failed: networkBack(one.failed, now),
			});
	}

	/** Every card that could not be read, read again. */
	readAllUnreadable(): void {
		const items = [...this.#unreadable.values()].map((one) => one.item);
		if (items.length > 0) this.readDue({ read: items, unread: items });
	}

	/**
	 * Of `cards`, those that could not be read for `cause`: tried now, and
	 * given to the caller to read them (`readDue`).
	 */
	tryNow(
		cards: ReadonlySet<GitHubItemId>,
		cause: Cause,
		now: number,
	): readonly GitHubItem[] {
		const items: GitHubItem[] = [];
		for (const [key, one] of [...this.#unreadable]) {
			if (
				!cards.has(key) ||
				!(cause.kind === "card"
					? cause.key === key
					: cause.kind === "github" && one.failed.card === undefined)
			)
				continue;
			this.#unreadable.set(key, {
				...one,
				failed: triedNow(one.failed, now),
			});
			items.push(one.item);
		}
		return items;
	}

	/** A pull request read on demand is remembered while an open task holds it (`#readUnreadPulls`). */
	keepPulls(holding: ReadonlySet<GitHubItemId>): void {
		for (const key of [...this.#pullsRead])
			if (!holding.has(key)) this.#pullsRead.delete(key);
	}

	/** What it holds by card (`OrchestratorService.retainedCounts`). */
	retained(): Readonly<Record<string, number>> {
		return { pullsRead: this.#pullsRead.size };
	}
}

/** The Issues and pull requests a gate waits on. */
export function gateItems(
	gate: Pick<Gate, "conditions">,
): readonly GitHubItem[] {
	return gate.conditions.flatMap((one) => ("item" in one ? [one.item] : []));
}
