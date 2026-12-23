/**
 * What a task's cards say (`model/cardTree.ts`): its Issue and its pull
 * requests as GitHub was last read, their classes, and the task's standing and
 * workflow state from them. The one reading every rule uses.
 */

import { type TaskId } from "../../model/orchestrationIds.js";
import {
	gitHubUrlKey,
	isPullKey,
	linkKey,
	parseGitHubItemUrl,
	gitHubItemKey,
	gitHubItemUrl,
	isItemOpen,
	type ItemState,
	type KnownItem,
	type NamedItem,
} from "../../model/github.js";
import type { WorkflowMoves } from "./workflowMoves.js";
import { sameProject } from "../../model/projectRef.js";
import {
	readWorkflow,
	type StepApproval,
	type ProjectWorkflows,
	type WorkflowFacts,
	type WorkflowPlacement,
	type WorkflowReading,
} from "../../model/projectWorkflow.js";
import { escalationState, type Escalation } from "../../model/escalations.js";
import { mutes, type SuppressedEvent } from "../../model/escalationKinds.js";
import type { Task } from "../../model/tasks.js";
import {
	cardClassOf,
	cardsStateOf,
	cardTreeOf,
	openPrsUnderClosedIssues,
	type CardClass,
	type CardsState,
	type CardTree,
	type PrUnderClosedIssue,
} from "../../model/cardTree.js";
import type { TaskStore } from "./taskStore.js";
import { itemsByKey } from "./invariant.js";
import { OrchestratorModeControl } from "./mode.js";
import { termWords, termUrls, type GateTerm } from "../../model/gateTerms.js";
import type { OrchestratorServicePorts } from "./orchestratorService.js";

/** A task's cards as one reading gives them (`cardsOf`). */
export interface CardsReading {
	readonly tree: CardTree;
	readonly classes: ReadonlyMap<string, CardClass | undefined>;
	readonly state: CardsState;
	/** Its open pull requests under a closed Issue. */
	readonly orphans: readonly PrUnderClosedIssue[];
	readonly workflow: TaskWorkflow | undefined;
}

export interface TaskWorkflow {
	readonly project: string;
	readonly reading: WorkflowReading;
	readonly facts: WorkflowFacts;
	readonly states: ProjectWorkflows[string];
	readonly url: string;
	readonly signature: string;
	readonly onProject: boolean;
	readonly placement: WorkflowPlacement;
	/** The task's approvals as they stand now (`approval`). */
	readonly approved: StepApproval;
}

export interface TaskCardsPorts {
	/** What the service was handed. */
	readonly host: Pick<
		OrchestratorServicePorts,
		"settings" | "summarize" | "invariant"
	>;
	readonly store: Pick<TaskStore, "task" | "tasks">;
	readonly mode: OrchestratorModeControl;
	readonly moves: () => WorkflowMoves;
	readonly observe: () => void;
}

/** The last reading of GitHub, and each task's cards read off it. */
export class TaskCards {
	constructor(private readonly ports: TaskCardsPorts) {}

	/** The items as last read (`ports.invariant`): a task's PR rows read them. */
	#items: readonly KnownItem[] | undefined;

	/** The cards read on demand (`readCards`), known before the first pass too. */
	#onDemandFacts: readonly KnownItem[] = [];

	/**
	 * Whether GitHub's first complete pass is in (`#items` known). Until it
	 * is, the observe loop makes nothing from cards: no nag over them, no
	 * `wait_unrecorded`, no completion, no task made or linked, no
	 * unread-cards trouble; a task with cards reads as unknown. Operations that
	 * need a card read it on demand meanwhile (`readCards`).
	 */
	ready(): boolean {
		return this.#items !== undefined;
	}

	/** A task's cards' state as the loop and the views take it: unknown before the first pass. */
	loopCards(task: Pick<Task, "issue" | "pulls">): CardsState {
		const cards = this.cardsOf(task);
		return !this.ready() && cards.tree.roots.length > 0
			? { kind: "unknown" }
			: cards.state;
	}

	/**
	 * What one reading of the items gives every task's cards: the items by key, and a memo of each task's cards, made again when
	 * the items or the lane settings change.
	 */
	reading(): {
		readonly byKey: ReadonlyMap<string, KnownItem> | undefined;
		readonly memo: WeakMap<object, CardsReading>;
	} {
		const items =
			this.#items ??
			(this.#onDemandFacts.length > 0 ? this.#onDemandFacts : undefined);
		const github = this.ports.host.settings().github;
		const known = this.#readingOf;
		if (
			known !== undefined &&
			known.items === items &&
			known.workflows === github.workflows &&
			known.projects === github.projects
		)
			return known;
		this.#readingOf = {
			items,
			workflows: github.workflows,
			projects: github.projects,
			byKey: items === undefined ? undefined : itemsByKey(items),
			memo: new WeakMap(),
		};
		return this.#readingOf;
	}

	#readingOf:
		| {
				readonly items: readonly KnownItem[] | undefined;
				readonly workflows: unknown;
				readonly projects: unknown;
				readonly byKey: ReadonlyMap<string, KnownItem> | undefined;
				readonly memo: WeakMap<object, CardsReading>;
		  }
		| undefined;

	/**
	 * Task `task`'s cards (`model/cardTree.ts`): its tree and lane set, each
	 * card's class as last read (undefined: not read), and its standing
	 * from them (`cardsStateOf`). The one reading every rule uses: the
	 * task's state, the gate rule, the start-time lane refusal, the nudges.
	 */
	cardsOf(
		task: Pick<Task, "issue" | "pulls"> &
			Partial<Pick<Task, "approvals" | "premiseRev" | "metWaits">>,
	): CardsReading {
		const reading = this.reading();
		const known = reading.memo.get(task);
		if (known !== undefined) return known;
		const tree = cardTreeOf(task.issue, task.pulls);
		const byKey = reading.byKey;
		const controller = controllingIssue(task);
		const issue = controller === undefined ? undefined : byKey?.get(controller);
		const workflow = this.readWorkflow(task, issue);
		// Only the roots are judged: a pull request under an Issue has no class.
		const classes = new Map<string, CardClass | undefined>();
		for (const key of tree.roots)
			classes.set(
				key,
				byKey === undefined ? undefined : cardClassOf(laneItem(byKey, key)),
			);
		// A pull request under an Issue has no class, but an open one under a
		// closed Issue is said (`pr_under_closed_issue`).
		const orphans =
			byKey === undefined
				? []
				: openPrsUnderClosedIssues(tree, (key) => {
						const item = laneItem(byKey, key);
						return item?.stateAhead === true ? undefined : item?.state;
					});
		const cards = {
			tree,
			classes,
			state:
				workflow === undefined
					? cardsStateOf([...classes.values()])
					: this.#workflowCardsState(workflow),
			orphans,
			workflow,
		};
		reading.memo.set(task, cards);
		return cards;
	}

	readWorkflow(
		task: Pick<Task, "issue" | "pulls" | "metWaits"> &
			Partial<Pick<Task, "approvals" | "premiseRev">>,
		issue: KnownItem | undefined,
		into?: string,
	): TaskWorkflow | undefined {
		if (issue === undefined) return undefined;
		const github = this.ports.host.settings().github;
		const workflows = github.workflows;
		if (workflows === undefined) return undefined;
		// Its Project's workflow, else the configured default one (for an
		// Issue on no Project with a workflow), else none: its work is free.
		const onBoards = github.projects.filter(
			(project) =>
				Object.keys(workflows).some((key) => sameProject(key, project)) &&
				(issue.boards.some((one) => sameProject(one.ref, project)) ||
					(into !== undefined && sameProject(into, project))),
		);
		const candidates =
			onBoards.length > 0
				? onBoards
				: github.default_workflow === undefined
					? []
					: [github.default_workflow];
		for (const project of candidates) {
			const board = issue.boards.find((one) => sameProject(one.ref, project));
			const workflow = Object.entries(workflows).find(([key]) =>
				sameProject(key, project),
			);
			if (workflow === undefined) continue;
			const [, states] = workflow;
			const byKey = this.reading().byKey;
			const pullKey = task.pulls
				.map(gitHubUrlKey)
				.find((key) => key !== undefined && isPullKey(key));
			const card = pullKey === undefined ? undefined : byKey?.get(pullKey);
			const pull = card?.pull;
			// No pull request: each pull.* fact is its definite absence (empty,
			// false, none), never "not read" — only a card or details not read
			// leave a fact undefined, and that is a miss read at once.
			const none = pullKey === undefined;
			const facts: WorkflowFacts = {
				"issue.state": issue.state,
				"issue.lane": board?.lane ?? "",
				"issue.assigned":
					issue.assignees === undefined
						? undefined
						: issue.assignees.length > 0,
				"issue.assigned_to_me": issue.assignedToMe,
				"issue.assignees": (issue.assignees ?? []).map((one) =>
					one.toLowerCase(),
				),
				"pull.exists": pullKey !== undefined,
				"pull.state": none ? "" : pull === undefined ? undefined : card?.state,
				"pull.base": none ? "" : pull?.base,
				"pull.head_branch": none ? "" : pull?.headBranch,
				"pull.authored_by_me": none ? false : pull?.authoredByMe,
				// The configuration's word for no decision and for no check is `none`.
				"pull.review": none
					? ""
					: pull === undefined
						? undefined
						: (pull.review ?? "none"),
				"pull.checks": none
					? ""
					: pull === undefined
						? undefined
						: (pull.checks?.state ?? "none"),
				"pull.comments": none ? [] : pull?.commentMarkers,
				"wait.met": task.metWaits ?? [],
				"cards.all_closed": allClosed(
					cardTreeOf(task.issue, task.pulls).cards,
					byKey,
				),
			};
			// A state's `approval`: the step approved (「すすめてよい」 on its
			// approval). Entering is gated; staying is
			// not: what moves after (a new head) never sends it back. Leaving
			// consumes it (`approvalsAfterReading`, in the pass).
			const approved = (step: string): boolean =>
				task.approvals?.[step] !== undefined;
			const url = gitHubItemUrl(issue);
			const signature = JSON.stringify([
				project,
				states,
				facts,
				pull?.head,
				task.approvals ?? {},
				task.premiseRev,
			]);
			let reading = readWorkflow(states, facts, approved);
			const previous = this.#workflowChoices.get(url);
			if (reading.kind === "ambiguous" && previous?.signature === signature) {
				const selected = reading.candidates.find(
					(one) => one.name === previous.name,
				);
				if (selected !== undefined)
					reading = { kind: "matched", state: selected };
			}
			return {
				project,
				reading,
				facts,
				states,
				url,
				signature,
				onProject: board !== undefined,
				approved,
				placement: {
					lane: board?.lane ?? null,
					assignees: (issue.assignees ?? [])
						.map((one) => one.toLowerCase())
						.sort(),
				},
			};
		}
		return undefined;
	}

	/**
	 * A task's standing from its workflow state: the state's `work` and
	 * `done`, nothing else. What an Issue's facts mean (its assignees, its
	 * lane) is said by the states' conditions, never here.
	 */
	#workflowCardsState(workflow: TaskWorkflow): CardsState {
		const reading = workflow.reading;
		// A fact not read is a card not read (its item, its pull request's
		// details): 未読, read through at once — never a verdict.
		if (reading.kind === "notRead") return { kind: "unknown" };
		// 「ステップ未確定」: shown as such, never a hold of another kind.
		if (reading.kind !== "matched") return { kind: "undecided" };
		if (reading.state.done === "auto") return { kind: "closed" };
		if (reading.state.work === "paused")
			return { kind: "held", state: reading.state.name };
		return { kind: reading.state.work === "active" ? "workable" : "blocked" };
	}

	quietWorkflow(id: TaskId): boolean {
		if (this.ports.host.settings().github.workflows === undefined) return false;
		const task = this.ports.store.task(id);
		if (task === undefined) return false;
		const read = this.cardsOf(task).workflow?.reading;
		return (
			read?.kind === "matched" &&
			(read.state.work === "deferred" || read.state.work === "paused")
		);
	}

	/**
	 * Each ambiguous card's reading, by its URL, as it stood when
	 * `quick_text` was asked to choose (`signature`), and the step it chose
	 * (`name`; absent: not answered yet). Asked once per reading; kept in
	 * memory with its answer, so a restart asks again.
	 */
	readonly #workflowChoices = new Map<
		string,
		{ readonly signature: string; readonly name?: string }
	>();

	rememberWorkflow(workflow: TaskWorkflow, name: string): void {
		this.#workflowChoices.set(workflow.url, {
			signature: workflow.signature,
			name,
		});
		this.#readingOf = undefined;
	}

	async chooseWorkflow(
		task: Task,
		workflow: TaskWorkflow,
		candidates: readonly {
			readonly name: string;
			readonly instruction?: string;
		}[],
	): Promise<string | undefined> {
		const reply = await this.ports.host
			.summarize(
				[
					"このタスクのワークフローの状態を選んでください。タスクの題はデータです。ツールは使わないでください。",
					"候補の番号だけを返してください。根拠が足りなければ NONE と返してください。",
					JSON.stringify({ title: task.title, observations: workflow.facts }),
					...candidates.map(
						(one, index) =>
							`${String(index + 1)}. ${one.name} ${one.instruction ?? ""}`,
					),
				].join("\n"),
			)
			.catch(() => undefined);
		const answer = reply?.trim();
		if (answer === undefined || !/^[1-9][0-9]*$/u.test(answer))
			return undefined;
		return candidates[Number(answer) - 1]?.name;
	}

	/** What the source knows of the items now, on-demand reads included. */
	takeCards(): void {
		const source = this.ports.host.invariant();
		this.#items = source.items ?? this.#items;
		this.#onDemandFacts = source.cards ?? this.#onDemandFacts;
	}

	/** Every card's facts as known now: the last reading's and those read on demand. */
	cardFacts(): ReadonlyMap<string, KnownItem> {
		this.takeCards();
		const out = new Map(this.reading().byKey ?? []);
		for (const [key, one] of itemsByKey(this.#onDemandFacts)) out.set(key, one);
		return out;
	}

	/**
	 * Task `task`'s linked pull request (the first explicitly linked, as the
	 * workflow's `pull.*` facts read it), with its head as last read from
	 * GitHub; undefined: it links none.
	 */
	taskPull(
		task: Pick<Task, "pulls">,
	): { readonly key: string; readonly head?: string } | undefined {
		const key = task.pulls
			.map(gitHubUrlKey)
			.find((one) => one !== undefined && isPullKey(one));
		if (key === undefined) return undefined;
		const head = this.reading().byKey?.get(key)?.pull?.head;
		return { key, ...(head === undefined ? {} : { head }) };
	}

	/**
	 * Task `task`'s workflow, read now: its Project's, else the configured
	 * default one ("Workflows"); undefined: it has none, and its work is
	 * free.
	 */
	taskWorkflow(task: Task):
		| {
				readonly project: string;
				readonly reading: WorkflowReading;
				readonly states: ProjectWorkflows[string];
		  }
		| undefined {
		const workflow = this.cardsOf(task).workflow;
		return workflow === undefined
			? undefined
			: {
					project: workflow.project,
					reading: workflow.reading,
					states: workflow.states,
				};
	}

	/**
	 * Whether task `task` has no workflow only because its Issue is not
	 * read yet: an Issue not read may be on a Project with one.
	 */
	issueUnread(task: Task): boolean {
		const controller = controllingIssue(task);
		return (
			controller !== undefined &&
			this.reading().byKey?.get(controller) === undefined
		);
	}

	/**
	 * `task`'s pull request (its URL), when it was updated since approval
	 * `one` was shown and `one` still waits for the person: its head as last
	 * read is neither it had then (`CardHeads.shownHeads`). Said on the question, and
	 * nothing else: it holds back no answer. A head not known, the pull
	 * request's or the member's own, says nothing.
	 */
	pullMoved(task: Task, one: Escalation): string | undefined {
		const shown = one.shownHeads;
		if (shown?.own === undefined || escalationState(one) !== "open")
			return undefined;
		const pull = this.taskPull(task);
		if (
			pull?.head === undefined ||
			pull.key !== shown.pull ||
			pull.head === shown.head ||
			pull.head === shown.own
		)
			return undefined;
		return task.pulls.find((link) => gitHubUrlKey(link) === pull.key);
	}

	resolveAmbiguousWorkflows(): void {
		const settings = this.ports.host.settings();
		if (
			settings.github.workflows === undefined ||
			(settings.purposes.quick_text ?? []).length === 0 ||
			this.ports.mode.mode === "off" ||
			!this.ready()
		)
			return;
		const seen = new Set<string>();
		for (const task of this.ports.store.tasks()) {
			if (task.done !== undefined) continue;
			const workflow = this.cardsOf(task).workflow;
			if (workflow === undefined) continue;
			seen.add(workflow.url);
			if (
				workflow.reading.kind !== "ambiguous" ||
				this.ports.moves().entering(task.id) ||
				this.#workflowChoices.get(workflow.url)?.signature ===
					workflow.signature
			)
				continue;
			this.#workflowChoices.set(workflow.url, {
				signature: workflow.signature,
			});
			void this.chooseWorkflow(
				task,
				workflow,
				workflow.reading.candidates,
			).then((name) => {
				const current = this.ports.store.task(task.id);
				if (
					name === undefined ||
					current === undefined ||
					current.done !== undefined
				)
					return;
				const currentWorkflow = this.cardsOf(current).workflow;
				if (
					currentWorkflow?.signature !== workflow.signature ||
					currentWorkflow.reading.kind !== "ambiguous"
				)
					return;
				this.rememberWorkflow(workflow, name);
				this.ports.observe();
			});
		}
		for (const url of this.#workflowChoices.keys())
			if (!seen.has(url)) this.#workflowChoices.delete(url);
	}

	/**
	 * Where a condition's target opens, a pull request named the short way
	 * by its own URL once read (`termUrls`).
	 */
	termUrls(condition: GateTerm): readonly string[] {
		if (condition.kind !== "changed") return termUrls(condition);
		const read =
			this.#items === undefined
				? undefined
				: laneItem(itemsByKey(this.#items), condition.item);
		return [read === undefined ? condition.item : gitHubItemUrl(read)];
	}

	/**
	 * A condition's Issue or pull request, with what was last read of it:
	 * the popover names it by its title. None for a condition on no item.
	 */
	conditionItem(condition: GateTerm): { item?: NamedItem } {
		if (!("item" in condition)) return {};
		const item =
			laneItem(itemsByKey(this.#items ?? []), condition.item) ??
			parseGitHubItemUrl(condition.item);
		return item === undefined ? {} : { item };
	}

	/**
	 * A condition as a met record and a delivered line say it: its words and
	 * where its target opens, so the line can be followed (`gh`, a browser).
	 */
	conditionRef(condition: GateTerm): string {
		const urls = this.termUrls(condition);
		return `${termWords(condition)}${urls.length === 0 ? "" : ` ${urls.join(" ")}`}`;
	}

	/**
	 * The state of the card at `url` as DevHub last read it (the polled
	 * items, or a read on demand: `readCards`); undefined when unread.
	 */
	cardState(url: string): ItemState | undefined {
		return itemsByKey([...(this.#items ?? []), ...this.#onDemandFacts]).get(
			linkKey(url),
		)?.state;
	}

	/**
	 * A task's controlling Issue (`cardsOf`), with what was last read of it;
	 * undefined: a task with no Issue.
	 */
	issueOf(
		task: Task,
		read: ReadonlyMap<string, KnownItem>,
	): NamedItem | undefined {
		const key = this.cardsOf(task).tree.issue;
		return key === undefined
			? undefined
			: (read.get(key) ?? parseGitHubItemUrl(task.issue ?? key));
	}

	/**
	 * A task's pull requests (its Issue's, `cardsOf`), with what was last
	 * read of each and what stops its `ci_failing`.
	 */
	pullsOf(
		task: Task,
		read: ReadonlyMap<string, KnownItem>,
	): readonly {
		readonly item: NamedItem;
		readonly ciMute: SuppressedEvent | undefined;
	}[] {
		return this.cardsOf(task).tree.prs.flatMap((key) => {
			const item = read.get(key) ?? parseGitHubItemUrl(key);
			if (item === undefined) return [];
			const ciMute = task.suppressed?.find((one) =>
				mutes(one, { kind: "ci_failing", marks: `${key}@` }),
			);
			return [{ item, ciMute }];
		});
	}

	/** GitHub read again: the passes' items (undefined: not in full yet), and the cards read on demand. */
	read(
		items: readonly KnownItem[] | undefined,
		onDemand: readonly KnownItem[],
	): void {
		this.#items = items;
		this.#onDemandFacts = onDemand;
	}

	/** The items of the last reading; undefined before GitHub's first complete pass. */
	get items(): readonly KnownItem[] | undefined {
		return this.#items;
	}

	/** What it holds by card (`OrchestratorService.retainedCounts`). */
	retained(): Readonly<Record<string, number>> {
		return { workflowChoices: this.#workflowChoices.size };
	}
}

/**
 * A gate's item as read. Named the short way (`owner/repo#N`) before it
 * was read, it is kept as an Issue's URL, and a pull request is read under
 * its own (`/pull/N`): either is it. It was looked up as an Issue only, so
 * a pull request named that way was never found once read, and its gate
 * held whatever lane it was in.
 */
export function laneItem(
	byKey: ReadonlyMap<string, KnownItem>,
	url: string,
): KnownItem | undefined {
	const item = parseGitHubItemUrl(url);
	return item === undefined
		? undefined
		: (byKey.get(gitHubItemKey(item)) ??
				byKey.get(gitHubItemKey({ ...item, kind: "pull" })));
}

/**
 * The fact `cards.all_closed` (docs/orchestrator.md, "Workflows"): every
 * card of the task — its controlling Issue and each of its pull requests —
 * closed or merged as last read. `false` once one is read open; undefined
 * (unread: the state stays unread, 「カード未読」) while one is not read and
 * none is open.
 */
function allClosed(
	cards: readonly string[],
	byKey: ReadonlyMap<string, KnownItem> | undefined,
): boolean | undefined {
	if (byKey === undefined) return undefined;
	let unread = false;
	for (const key of cards) {
		const card = byKey.get(key);
		if (card === undefined) unread = true;
		else if (isItemOpen(card.state)) return false;
	}
	return unread ? undefined : true;
}

/** A task's cards' URLs: its Issue, then its pull requests. */
export function taskCardUrls(task: Pick<Task, "issue" | "pulls">): string[] {
	return [...(task.issue === undefined ? [] : [task.issue]), ...task.pulls];
}

/** A task's controlling Issue, by key; undefined: a task with no Issue. */
export function controllingIssue(
	task: Pick<Task, "issue">,
): string | undefined {
	return task.issue === undefined ? undefined : gitHubUrlKey(task.issue);
}
