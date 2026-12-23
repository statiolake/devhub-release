import type { Ledger } from "./ledger.js";
import { type TaskId } from "../../model/orchestrationIds.js";
import {
	gitHubUrlKey,
	isPullKey,
	linkName,
	linkKey,
	gitHubItemUrl,
} from "../../model/github.js";
import { CardGoneError } from "./cardGone.js";
import { dateTime } from "../../model/clockTime.js";
import { failureText, reasonOf } from "../../model/failure.js";
import type { Task } from "../../model/tasks.js";
import type { LinkedDue } from "./githubItems.js";
import type { Gate } from "../../model/plan.js";
import { cardTreeOf } from "../../model/cardTree.js";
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
import { laneItem, controllingIssue, taskCardUrls } from "./taskCards.js";
import { because } from "../../model/notice.js";
import type { OrchestratorServicePorts } from "./orchestratorService.js";
import type { TaskCards } from "./taskCards.js";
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

export interface CardReadsPorts {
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
	readonly now: () => number;
	readonly observe: () => void;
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
	async readCards(request: {
		readonly operation: string;
		readonly tasks?: readonly TaskId[];
		readonly links?: readonly string[];
		readonly fresh?: true;
		readonly linksOnly?: true;
		/**
		 * A card that cannot be read is no failure (nothing raised, nothing
		 * thrown): the reasons come back, for the caller to say them.
		 */
		readonly tolerate?: true;
	}): Promise<
		readonly {
			readonly url: string;
			readonly reason: Reason;
			/** GitHub answered for the card itself: not found, or no access (`CardGoneError`). */
			readonly gone?: true;
			/** GitHub's rate limit refused the read: a wait, no failure. */
			readonly limited?: true;
		}[]
	> {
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
		const tried = new Set<string>();
		const unreadable: {
			url: string;
			reason: Reason;
			gone?: true;
			limited?: true;
		}[] = [];
		const target =
			request.linksOnly === true ? { links: request.links ?? [] } : request;
		// Read the requested cards, reporting all failures from the same batch.
		for (let round = 0; round < 3; round += 1) {
			this.ports.cards.takeCards();
			const wanted = (
				round === 0 && request.fresh === true
					? this.freshCards(target)
					: this.#unreadCards(target)
			).filter(([key]) => !tried.has(key));
			if (wanted.length === 0) return unreadable;
			for (const [key] of wanted) tried.add(key);
			const failures: { url: string; error: unknown }[] = [];
			await Promise.all(
				wanted.map(async ([, url]) => {
					try {
						await this.#readCard(url);
					} catch (error: unknown) {
						failures.push({ url, error });
					}
				}),
			);
			this.ports.cards.takeCards();
			if (failures.length > 0 && request.tolerate === true) {
				for (const failure of failures)
					unreadable.push({
						url: failure.url,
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
				const next = `DevHub は読めるまで読み直します。トークンのスコープ（repo, read:project）、リポジトリと Project へのアクセス、URL を確かめてください。${failures.length > 1 ? `ほかに ${String(failures.length - 1)} 件のカードも読めませんでした。` : ""}`;
				const why = reasonOf(first.error);
				throw new Refusal(
					`${request.operation}: DevHub は GitHub から ${first.url} を読めませんでした: ${why.message}。${next}`,
					`DevHub は GitHub から ${first.url} を読めませんでした: ${why.shown}\n${next}`,
				);
			}
		}
		return unreadable;
	}

	/** Card `url` read, once fewer than `CARDS_AT_ONCE` are being read. */
	async #readCard(url: string): Promise<void> {
		while (this.#cardsReading >= CARDS_AT_ONCE)
			await new Promise<void>((go) => {
				this.#cardsWaiting.push(go);
			});
		this.#cardsReading += 1;
		try {
			await this.ports.host.readCard(url);
		} finally {
			this.#cardsReading -= 1;
			this.#cardsWaiting.shift()?.();
		}
	}

	/** How many cards are being read on demand now, and those that wait to be (`#readCard`). */
	#cardsReading = 0;

	readonly #cardsWaiting: (() => void)[] = [];

	/** Every card of the lane sets of `request`'s open tasks, and its links: key → URL. */
	freshCards(request: {
		readonly tasks?: readonly TaskId[];
		readonly links?: readonly string[];
	}): [string, string][] {
		const out = new Map<string, string>();
		const consider = (key: string, links: readonly string[]) => {
			if (out.has(key)) return;
			const url =
				links
					.find((one) => gitHubUrlKey(one) === key)
					?.trim()
					.replace(/[#?].*$/u, "") ??
				(/^https?:\/\//u.test(key) ? key : undefined);
			if (url !== undefined) out.set(key, url);
		};
		for (const id of request.tasks ?? []) {
			const task = this.ports.store.task(id);
			if (task === undefined || task.done !== undefined) continue;
			for (const key of this.ports.cards.cardsOf(task).tree.cards)
				consider(key, taskCardUrls(task));
		}
		for (const link of request.links ?? []) {
			const key = gitHubUrlKey(link);
			if (key !== undefined) consider(key, request.links ?? []);
		}
		return [...out];
	}

	/** The cards `request` needs that GitHub has not been read for: key → URL. */
	#unreadCards(request: {
		readonly tasks?: readonly TaskId[];
		readonly links?: readonly string[];
	}): [string, string][] {
		const byKey = this.ports.cards.reading().byKey;
		const out = new Map<string, string>();
		const consider = (key: string, links: readonly string[]) => {
			if (out.has(key)) return;
			if (byKey !== undefined && laneItem(byKey, key) !== undefined) return;
			const url =
				links
					.find((one) => gitHubUrlKey(one) === key)
					?.trim()
					.replace(/[#?].*$/u, "") ??
				(/^https?:\/\//u.test(key) ? key : undefined);
			if (url !== undefined) out.set(key, url);
		};
		for (const id of request.tasks ?? []) {
			const task = this.ports.store.task(id);
			if (task === undefined || task.done !== undefined) continue;
			const cards = this.ports.cards.cardsOf(task);
			for (const key of cards.tree.roots)
				if (cards.classes.get(key) === undefined)
					consider(key, taskCardUrls(task));
		}
		for (const link of request.links ?? []) {
			const key = gitHubUrlKey(link);
			if (key !== undefined) consider(key, request.links ?? []);
		}
		return [...out];
	}

	/**
	 * A card an operation needed could not be read (`readCards`): the
	 * operation is refused with why (by its caller), and the card is kept as
	 * one that cannot be read (`cardUnread`) until a read of it succeeds.
	 * While it is unread its task's cards are unknown: nothing is told on it.
	 */
	#cardReadFailed(
		request: { readonly operation: string; readonly tasks?: readonly TaskId[] },
		failure: {
			readonly url: string;
			readonly error: unknown;
		},
	): void {
		const said = reasonOf(failure.error);
		this.ports.host.log(
			`[devhub] github-unread: ${failure.url} could not be read (${request.operation}): ${said.message}`,
		);
		if (isRateLimited(failure.error)) return;
		this.cardUnread(failure.url, said, failure.error instanceof CardGoneError);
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
		const urlOf = (key: string) => {
			const item = laneItem(facts, key);
			return item === undefined ? key : gitHubItemUrl(item);
		};
		const unread: string[] = [];
		for (const task of store.tasks()) {
			if (task.done !== undefined) continue;
			const issue = controllingIssue(task);
			if (issue === undefined) continue;
			const mine = task.pulls.flatMap((one) => gitHubUrlKey(one) ?? []);
			unread.push(
				...task.pulls.filter(
					(one) => laneItem(facts, gitHubUrlKey(one) ?? one) === undefined,
				),
			);
			const related = (laneItem(facts, issue)?.related ?? []).filter(
				(key) => isPullKey(key) && !mine.includes(key),
			);
			if (related.length > 0)
				store.syncPulls(task.id, [...task.pulls, ...related.map(urlOf)], now);
		}
		this.#readUnreadPulls(unread);
	}

	/**
	 * The pull requests asked of GitHub on demand this launch, by key,
	 * while an open task holds them (`#readUnreadPulls`, `OrchestratorService.#release`).
	 */
	readonly #pullsRead = new Set<string>();

	/**
	 * The open tasks' pull requests no reading has (`urls`), read on demand,
	 * once each a launch. GitHub answering for the card itself — not found,
	 * or no access (`CardGoneError`) — detaches it from every open task
	 * holding it, said in the log and to the main leader with GitHub's
	 * words; any other failure (the rate limit, a timeout, GitHub's error)
	 * leaves it as it is, unread, for the sweep to read again (`readDue`).
	 */
	#readUnreadPulls(urls: readonly string[]): void {
		const fresh = urls.filter((url) => {
			const key = gitHubUrlKey(url) ?? url;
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
					const key = gitHubUrlKey(one.url) ?? one.url;
					for (const task of store.tasks()) {
						if (task.done !== undefined) continue;
						if (
							!task.pulls.some((each) => (gitHubUrlKey(each) ?? each) === key)
						)
							continue;
						store.syncPulls(
							task.id,
							task.pulls.filter((each) => (gitHubUrlKey(each) ?? each) !== key),
							now,
						);
						this.ports.host.log(
							`[devhub] orchestrator: %${String(task.id)}'s pull request ${one.url} was detached: it is not on GitHub or not this token's to read (${one.reason.message}).`,
						);
						told.push(
							`- %${String(task.id)}「${task.title}」: PR ${linkName(key)} を外した: GitHub で見つからないか、読めない (${one.reason.message})`,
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
	readonly #dueReading = new Set<string>();

	/**
	 * The linked cards whose read on demand failed (`readDue`), by key:
	 * the URL and the failure, counted as an act's (`failedAct.ts`) — until
	 * one is read, or no longer unread or linked.
	 */
	readonly #unreadable = new Map<
		string,
		{ readonly url: string; readonly failed: FailedAct }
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
		const urls = due.read.filter((url) => {
			const key = linkKey(url);
			if (this.#dueReading.has(key)) return false;
			this.#dueReading.add(key);
			return true;
		});
		if (urls.length === 0) return;
		const done = () => {
			for (const url of urls) this.#dueReading.delete(linkKey(url));
		};
		void this.readCards({
			operation: "タスクのカードの見回り",
			links: urls,
			linksOnly: true,
			fresh: true,
			tolerate: true,
		}).then(
			(unreadable) => {
				done();
				const failed = new Map(
					unreadable.map((one) => [linkKey(one.url), one]),
				);
				let changed = false;
				for (const url of urls) {
					const key = linkKey(url);
					const failure = failed.get(key);
					if (failure === undefined) {
						changed = this.#unreadable.delete(key) || changed;
						continue;
					}
					// The rate limit is a wait, not a failure: read after its reset.
					if (failure.limited === true) {
						this.ports.host.log(
							`[devhub] github-unread: ${url} waits for the rate limit: ${failure.reason.message}`,
						);
						continue;
					}
					this.ports.host.log(
						`[devhub] github-unread: ${url} could not be read on demand: ${failure.reason.message}`,
					);
					changed =
						this.cardUnread(url, failure.reason, failure.gone === true) ||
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
				for (const url of urls) this.cardUnread(url, reason, false);
				this.ports.observe();
			},
		);
	}

	/**
	 * The read of linked card `url` failed with `reason` (`gone`: GitHub
	 * answered that it is not there for this token): counted on the card, but
	 * not what the network's absence did. Whether the tasks over it have
	 * something new to say.
	 */
	cardUnread(url: string, reason: Reason, gone: boolean): boolean {
		if (this.ports.network.excuses()) {
			if (this.ports.network.away)
				this.ports.acts.whenBack(() => {
					this.readDue({ read: [url], unread: [url] });
				});
			return false;
		}
		const key = linkKey(url);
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
		this.#unreadable.set(key, { url, failed });
		return was === undefined || (needsPerson(failed) && !needsPerson(was));
	}

	/** The failed read that keeps a card of task `task`'s unread, when one does. */
	unreadFailure(task: Pick<Task, "issue" | "pulls">): FailedAct | undefined {
		return shownFailure(
			[...cardTreeOf(task.issue, task.pulls).cards].flatMap(
				(key) => this.#unreadable.get(key)?.failed ?? [],
			),
		);
	}

	/** What the reading of task `task`'s cards waits on, while one is not read (`unreadOn`). */
	unreadWait(task: Pick<Task, "issue" | "pulls">): UnreadWait {
		return unreadOn(this.unreadFailure(task), {
			at: this.ports.now(),
			away: this.ports.network.away,
			readsHeld: this.held,
		});
	}

	/** Why `reading` of task `task`'s workflow decides no step, and what will, as an Agent reads it. */
	undecidedWords(
		task: Pick<Task, "issue" | "pulls">,
		reading: Exclude<WorkflowReading, { kind: "matched" }>,
	): string {
		return workflowStepWords(
			reading.kind === "notRead"
				? { kind: "unread", on: this.unreadWait(task) }
				: reading.kind === "ambiguous"
					? {
							kind: "ambiguous",
							candidates: reading.candidates.map((one) => one.name),
						}
					: reading,
			"message",
		);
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
		const linked = new Set(this.taskItemLinks().map(linkKey));
		const unread =
			due === undefined ? undefined : new Set(due.unread.map(linkKey));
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
		const tasks = new Set(
			this.ports.store
				.tasks()
				.filter((one) => one.done === undefined)
				.flatMap((one) => [...cardTreeOf(one.issue, one.pulls).cards]),
		);
		const prefix = "github_unread:";
		for (const key of this.ports.ownFailures.keys(prefix)) {
			const card = key.slice(prefix.length);
			if (!this.#unreadable.has(card) || tasks.has(card))
				this.ports.ownFailures.failureOver(key);
		}
		const awaited = this.ports.rereads().awaitedCards();
		for (const [key, one] of this.#unreadable) {
			if (tasks.has(key)) continue;
			this.ports.ownFailures.failure(
				`github_unread:${key}`,
				{
					...because(
						`GitHub からカードを読めません: ${one.url}`,
						one.failed.reason,
					),
					detail: [
						awaited.has(key)
							? "読み直せるまで、このカードについてのリーダーへの通知を止めています。"
							: "ゲートがこのカードを待っています。",
						`GitHub のエラー: ${one.failed.reason.shown}（${dateTime(one.failed.at)}）`,
						"トークンのスコープ（repo, read:project）と、リポジトリ・Project へのアクセスを確かめてください。",
					].join("\n"),
				},
				() => {
					this.readDue({ read: [one.url], unread: [one.url] });
				},
			);
		}
	}

	/**
	 * The item URLs of the open tasks' cards (each one's Issue and its pull
	 * requests): read by URL beside the population, so a merged or closed
	 * one is seen and a gate waiting on it is met.
	 */
	taskItemLinks(): readonly string[] {
		const open = this.ports.store
			.tasks()
			.filter((one) => one.done === undefined);
		const links = open
			.flatMap(taskCardUrls)
			.flatMap((link) => gitHubUrlKey(link) ?? []);
		// What an unmet gate is about is read the same way, linked or not.
		const watched = this.ports.store
			.gates()
			.filter((one) => one.satisfied === undefined)
			.flatMap(gateItems);
		return [...new Set([...links, ...watched])];
	}

	/** Whether a card that could not be read may be asked for again now. */
	due(url: string): boolean {
		return (
			this.ports.now() >= (this.#unreadable.get(linkKey(url))?.failed.next ?? 0)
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
		const urls = [...this.#unreadable.values()].map((one) => one.url);
		if (urls.length > 0) this.readDue({ read: urls, unread: urls });
	}

	/**
	 * Of `cards`, those that could not be read for `cause`: tried now. Their
	 * URLs, for the caller to read them (`readDue`).
	 */
	tryNow(
		cards: ReadonlySet<string>,
		cause: Cause,
		now: number,
	): readonly string[] {
		const urls: string[] = [];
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
			urls.push(one.url);
		}
		return urls;
	}

	/** A pull request read on demand is remembered while an open task holds it (`#readUnreadPulls`). */
	keepPulls(holding: ReadonlySet<string>): void {
		for (const key of [...this.#pullsRead])
			if (!holding.has(key)) this.#pullsRead.delete(key);
	}

	/** What it holds by card (`OrchestratorService.retainedCounts`). */
	retained(): Readonly<Record<string, number>> {
		return { pullsRead: this.#pullsRead.size };
	}
}

/** The Issues and pull requests a gate waits on, by URL. */
export function gateItems(gate: Pick<Gate, "conditions">): readonly string[] {
	return gate.conditions.flatMap((one) => ("item" in one ? [one.item] : []));
}
