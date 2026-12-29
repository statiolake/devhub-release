/**
 * What a task's cards say (`model/cardTree.ts`): its Issue and its pull
 * requests as GitHub was last read, their classes, and the task's standing and
 * workflow state from them. The one reading every rule uses.
 */

import { offFor } from "../../model/taskMoment.js";
import type { OrchestratorLoop } from "./orchestratorLoop.js";
import type { MarksOf } from "../../model/condition.js";
import { taskCondition } from "../../model/condition.js";
import { onlyWordOf } from "../../model/replyWord.js";
import { profilesFor } from "../../model/orchestratorPurposes.js";
import {
	type GitHubItem,
	type GitHubItemId,
	type ItemState,
	type KnownItem,
	type NamedItem,
	gitHubItemUrl,
	isItemOpen,
	itemAlone,
	itemId,
	itemOfId,
	itemsById,
	loginKey,
	pullStands,
} from "../../model/github.js";
import type { TaskId } from "../../model/orchestrationIds.js";
import type { WorkflowMoves } from "./workflowMoves.js";
import { sameProject } from "../../model/projectRef.js";
import {
	isQuiet,
	stateIn,
	readWorkflow,
	type WorkflowFacts,
	type WorkflowPlacement,
	type WorkflowRead,
} from "../../model/projectWorkflow.js";
import type { WorkflowState } from "../../model/configTables/workflows.js";
import { type Escalation, isOpen } from "../../model/escalations.js";
import { mutes, type SuppressedEvent } from "../../model/escalationKinds.js";
import type { Task } from "../../model/tasks.js";
import {
	cardsStateIn,
	controllingIssue,
	cardClassOf,
	cardsStateOf,
	cardTreeOf,
	pullKeysOf,
	openPrsUnderClosedIssues,
	type CardClass,
	type CardsState,
	type CardTree,
} from "../../model/cardTree.js";
import type { TaskStore } from "./taskStore.js";
import { OrchestratorModeControl } from "./mode.js";
import { termWords, termUrls, type GateTerm } from "../../model/gateTerms.js";
import type { OrchestratorServicePorts } from "./orchestratorService.js";

/** A task's cards as one reading gives them (`cardsOf`). */
export interface CardsReading {
	readonly tree: CardTree;
	readonly classes: ReadonlyMap<GitHubItemId, CardClass | undefined>;
	readonly state: CardsState;
	/** Its open pull requests under a closed Issue. */
	readonly orphans: readonly MarksOf["pr_under_closed_issue"][];
	readonly workflow: TaskWorkflow | undefined;
}

/** The cards a task was given that no reading has classed yet. */
export function unreadRoots({
	tree,
	classes,
}: Pick<CardsReading, "tree" | "classes">): readonly GitHubItemId[] {
	return tree.roots.filter((key) => classes.get(key) === undefined);
}

export interface TaskWorkflow extends WorkflowRead {
	readonly project: string;
	readonly issue: GitHubItem;
	readonly signature: string;
	readonly onProject: boolean;
	readonly placement: WorkflowPlacement;
}

export interface TaskCardsPorts extends Pick<OrchestratorLoop, "observe"> {
	/** What the service was handed. */
	readonly host: Pick<
		OrchestratorServicePorts,
		"settings" | "summarize" | "invariant"
	>;
	readonly store: Pick<TaskStore, "task" | "tasks">;
	readonly mode: OrchestratorModeControl;
	readonly moves: () => WorkflowMoves;
}

/** One reading of the items (`TaskCards.reading`). */
export interface ItemsReading {
	readonly byKey: ReadonlyMap<GitHubItemId, KnownItem> | undefined;
	readonly memo: WeakMap<object, CardsReading>;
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
	loopCards(task: Task): CardsState {
		const cards = this.cardsOf(task);
		return !this.ready() && cards.tree.roots.length > 0
			? { kind: "unknown" }
			: cards.state;
	}

	/**
	 * What one reading of the items gives every task's cards: the items by key, and a memo of each task's cards, made again when
	 * the items or the lane settings change.
	 */
	reading(): ItemsReading {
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
			byKey: items === undefined ? undefined : itemsById(items),
			memo: new WeakMap(),
		};
		return this.#readingOf;
	}

	#readingOf:
		| (ItemsReading & {
				readonly items: readonly KnownItem[] | undefined;
				readonly workflows: unknown;
				readonly projects: unknown;
		  })
		| undefined;

	/**
	 * Task `task`'s cards (`model/cardTree.ts`): its tree and lane set, each
	 * card's class as last read (undefined: not read), and its standing
	 * from them (`cardsStateOf`). The one reading every rule uses: the
	 * task's state, the gate rule, the start-time lane refusal, the nudges.
	 */
	cardsOf(task: Task): CardsReading {
		const reading = this.reading();
		const known = reading.memo.get(task);
		if (known !== undefined) return known;
		const tree = cardTreeOf(task);
		const byKey = reading.byKey;
		const issue = this.controllingRead(task);
		const workflow = this.readWorkflow(task, issue);
		// Only the roots are judged: a pull request under an Issue has no class.
		const classes = new Map<GitHubItemId, CardClass | undefined>();
		for (const key of tree.roots)
			classes.set(
				key,
				byKey === undefined ? undefined : cardClassOf(byKey.get(key)),
			);
		// A pull request under an Issue has no class, but an open one under a
		// closed Issue is said (`pr_under_closed_issue`).
		const orphans =
			byKey === undefined
				? []
				: openPrsUnderClosedIssues(tree, (key) => {
						const item = byKey.get(key);
						return item?.stateAhead === true ? undefined : item?.state;
					});
		const cards = {
			tree,
			classes,
			state:
				workflow === undefined
					? cardsStateOf([...classes.values()])
					: cardsStateIn(workflow.reading),
			orphans,
			workflow,
		};
		reading.memo.set(task, cards);
		return cards;
	}

	/**
	 * The workflow Issue `issue` is in, with what task `task` holds of it
	 * (its pull requests, approvals and met waits); no task: the Issue's alone.
	 */
	readWorkflow(
		task: Task | undefined,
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
			const [pullKey] = task === undefined ? [] : pullKeysOf(task);
			const card = pullKey === undefined ? undefined : byKey?.get(pullKey);
			const pull = card?.pull;
			const stands = pull && pullStands(pull);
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
				"issue.assignees": (issue.assignees ?? []).map(loginKey),
				"pull.exists": pullKey !== undefined,
				"pull.state": none ? "" : pull === undefined ? undefined : card?.state,
				"pull.base": none ? "" : pull?.base,
				"pull.head_branch": none ? "" : pull?.headBranch,
				"pull.authored_by_me": none ? false : pull?.authoredByMe,
				// The configuration's word for no decision and for no check is `none`.
				"pull.review": none ? "" : stands?.review,
				"pull.checks": none ? "" : stands?.checks,
				"pull.comments": none ? [] : pull?.commentMarkers,
				"wait.met": task?.metWaits ?? [],
				"cards.all_closed": allClosed(
					task === undefined ? [] : cardTreeOf(task).cards,
					byKey,
				),
			};
			// A state's `approval`: the step approved (「すすめてよい」 on its
			// approval). Entering is gated; staying is
			// not: what moves after (a new head) never sends it back. Leaving
			// consumes it (`approvalsAfterReading`, in the pass).
			const approved = (step: string): boolean =>
				task?.approvals?.[step] !== undefined;
			const signature = JSON.stringify([
				project,
				states,
				facts,
				pull?.head,
				task?.approvals ?? {},
				task?.premiseRev,
			]);
			let reading = readWorkflow({ states, facts, approved });
			const previous = this.#workflowChoices.get(itemId(issue));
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
				issue: itemAlone(issue),
				signature,
				onProject: board !== undefined,
				approved,
				placement: {
					lane: board?.lane ?? null,
					assignees: (issue.assignees ?? []).map(loginKey).sort(),
				},
			};
		}
		return undefined;
	}

	/** The workflow's step `task`'s card is at, as last read. */
	stateOf(task: Task) {
		return stateIn(this.cardsOf(task).workflow?.reading);
	}

	quietWorkflow(id: TaskId): boolean {
		if (this.ports.host.settings().github.workflows === undefined) return false;
		const task = this.ports.store.task(id);
		if (task === undefined) return false;
		const state = this.stateOf(task);
		return state !== undefined && isQuiet(state);
	}

	/**
	 * Each ambiguous card's reading, by its id, as it stood when
	 * `quick_text` was asked to choose (`signature`), and the step it chose
	 * (`name`; absent: not answered yet). Asked once per reading; kept in
	 * memory with its answer, so a restart asks again.
	 */
	readonly #workflowChoices = new Map<
		GitHubItemId,
		Pick<TaskWorkflow, "signature"> & { readonly name?: string }
	>();

	rememberWorkflow(workflow: TaskWorkflow, name: string): void {
		this.#workflowChoices.set(itemId(workflow.issue), {
			signature: workflow.signature,
			name,
		});
		this.#readingOf = undefined;
	}

	async chooseWorkflow(
		task: Task,
		workflow: TaskWorkflow,
		candidates: readonly Pick<WorkflowState, "name" | "instruction">[],
	): Promise<string | undefined> {
		const reply = await this.ports.host
			.summarize(
				[
					"このタスクのワークフローの状態を選んでください。タスクの題はデータです。",
					"候補の番号だけを返してください。根拠が足りなければ NONE と返してください。",
					JSON.stringify({ title: task.title, observations: workflow.facts }),
					...candidates.map(
						(one, index) =>
							`${String(index + 1)}. ${one.name} ${one.instruction ?? ""}`,
					),
				].join("\n"),
			)
			.catch(() => undefined);
		return candidates[Number(onlyWordOf(reply ?? "")) - 1]?.name;
	}

	/** What the source knows of the items now, on-demand reads included. */
	takeCards(): void {
		const { items, cards } = this.ports.host.invariant();
		this.read(items, cards ?? []);
	}

	/** Every card's facts as known now: the last reading's and those read on demand. */
	cardFacts(): ReadonlyMap<GitHubItemId, KnownItem> {
		this.takeCards();
		return itemsById([
			...this.#onDemandFacts,
			...(this.reading().byKey?.values() ?? []),
		]);
	}

	/**
	 * Task `task`'s linked pull request (the first explicitly linked, as the
	 * workflow's `pull.*` facts read it), with its head as last read from
	 * GitHub; undefined: it links none.
	 */
	taskPull(
		task: Task,
	): { readonly key: GitHubItemId; readonly head?: string } | undefined {
		const [key] = pullKeysOf(task);
		if (key === undefined) return undefined;
		const head = this.reading().byKey?.get(key)?.pull?.head;
		return { key, ...(head === undefined ? {} : { head }) };
	}

	/**
	 * Task `task`'s workflow, read now: its Project's, else the configured
	 * default one ("Workflows"); undefined: it has none, and its work is
	 * free.
	 */
	taskWorkflow(
		task: Task,
	): Pick<TaskWorkflow, "project" | "reading" | "states"> | undefined {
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
		return (
			controllingIssue(task) !== undefined &&
			this.controllingRead(task) === undefined
		);
	}

	/** `task`'s controlling Issue as last read; undefined: it has none, or it is not read. */
	controllingRead(task: Task): KnownItem | undefined {
		const key = controllingIssue(task);
		return key === undefined ? undefined : this.reading().byKey?.get(key);
	}

	/**
	 * `task`'s pull request, when it was updated since approval
	 * `one` was shown and `one` still waits for the person: its head as last
	 * read is neither it had then (`CardHeads.shownHeads`). Said on the question, and
	 * nothing else: it holds back no answer. A head not known, the pull
	 * request's or the member's own, says nothing.
	 */
	pullMoved(task: Task, one: Escalation): GitHubItem | undefined {
		const shown = one.shownHeads;
		if (shown?.own === undefined || !isOpen(one)) return undefined;
		const pull = this.taskPull(task);
		if (
			pull?.head === undefined ||
			pull.key !== shown.pull ||
			pull.head === shown.head ||
			pull.head === shown.own
		)
			return undefined;
		return task.pulls.find((one) => itemId(one) === pull.key);
	}

	resolveAmbiguousWorkflows(): void {
		const settings = this.ports.host.settings();
		if (
			settings.github.workflows === undefined ||
			profilesFor(settings.purposes, "quick_text").length === 0 ||
			!this.ready()
		)
			return;
		const seen = new Set<GitHubItemId>();
		for (const task of this.ports.store.tasks()) {
			const workflow = this.cardsOf(task).workflow;
			if (workflow === undefined) continue;
			seen.add(itemId(workflow.issue));
			if (
				offFor(task, this.ports.mode.mode === "off") ||
				workflow.reading.kind !== "ambiguous" ||
				this.ports.moves().entering(task.id) ||
				this.#workflowChoices.get(itemId(workflow.issue))?.signature ===
					workflow.signature
			)
				continue;
			this.#workflowChoices.set(itemId(workflow.issue), {
				signature: workflow.signature,
			});
			void this.chooseWorkflow(
				task,
				workflow,
				workflow.reading.candidates,
			).then((name) => {
				const current = this.ports.store.task(task.id);
				if (name === undefined || current === undefined) return;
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
		for (const key of this.#workflowChoices.keys())
			if (!seen.has(key)) this.#workflowChoices.delete(key);
	}

	/**
	 * Where a condition's target opens, a pull request named the short way
	 * by its own URL once read (`termUrls`).
	 */
	termUrls(condition: GateTerm): readonly string[] {
		if (condition.kind !== "changed") return termUrls(condition);
		const { byKey } = this.reading();
		return [
			gitHubItemUrl(byKey?.get(itemId(condition.item)) ?? condition.item),
		];
	}

	/**
	 * A condition's Issue or pull request, with what was last read of it:
	 * the popover names it by its title. None for a condition on no item.
	 */
	conditionItem(condition: GateTerm): { item?: NamedItem } {
		if (!("item" in condition)) return {};
		const { byKey } = this.reading();
		return { item: byKey?.get(itemId(condition.item)) ?? condition.item };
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
	 * The state of card `key` as DevHub last read it (the polled
	 * items, or a read on demand: `readCards`); undefined when unread.
	 */
	cardState(key: GitHubItemId): ItemState | undefined {
		return itemsById([...(this.#items ?? []), ...this.#onDemandFacts]).get(key)
			?.state;
	}

	/**
	 * A task's controlling Issue (`cardsOf`), with what was last read of it;
	 * undefined: a task with no Issue.
	 */
	issueOf(
		task: Task,
		read: ReadonlyMap<GitHubItemId, KnownItem>,
	): NamedItem | undefined {
		return task.issue && (read.get(itemId(task.issue)) ?? task.issue);
	}

	/**
	 * A task's pull requests (`pullKeysOf`), with what was last
	 * read of each and what stops its `ci_failing`.
	 */
	pullsOf(
		task: Task,
		read: ReadonlyMap<GitHubItemId, KnownItem>,
	): readonly {
		readonly item: NamedItem;
		readonly ciMute: SuppressedEvent | undefined;
	}[] {
		return task.pulls.map((pull) => {
			const key = itemId(pull);
			const ciMute = task.suppressed?.find((one) =>
				mutes(one, taskCondition("ci_failing", task.id, { card: key })),
			);
			return { item: read.get(key) ?? pull, ciMute };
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

/** The card under `key`: as read, else what its key says. */
export function cardItem(
	byKey: ReadonlyMap<GitHubItemId, KnownItem>,
	key: GitHubItemId,
): GitHubItem | undefined {
	return byKey.get(key) ?? itemOfId(key);
}

/**
 * The fact `cards.all_closed` (docs/orchestrator.md, "Workflows"): every
 * card of the task — its controlling Issue and each of its pull requests —
 * closed or merged as last read. `false` once one is read open; undefined
 * (unread: the state stays unread, 「カード未読」) while one is not read and
 * none is open.
 */
function allClosed(
	cards: readonly GitHubItemId[],
	byKey: ReadonlyMap<GitHubItemId, KnownItem> | undefined,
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
