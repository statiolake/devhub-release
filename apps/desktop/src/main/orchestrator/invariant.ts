/**
 * What DevHub reads off GitHub's items, the agents and the plan for the
 * orchestrator (`docs/orchestrator.md`, "News for the member" and "What goes to the
 * leader, and how"): never a task's state — that is the loop's
 * (`model/taskState.ts`, `OrchestratorService.#pass`).
 *
 * - **A task's observations** (`InvariantReading.observations`): what its
 *   member must hear about its own pull requests — a failing check on a
 *   head, unresolved review threads, a pull request open under a closed
 *   Issue. The loop records each as a row of the ledger about the task, to
 *   its member (none while the mode keeps it waiting), and delivers it.
 * - **A task's rule-kind conditions** (`InvariantReading.leader`): what
 *   only the leader can settle — a workflow's wait with no gate
 *   (`wait_unrecorded`), an Issue in no workflow state
 *   (`workflow_unmatched`). (A gate past its expected time is the gate's,
 *   not its tasks': `LeaderLines.sayGatesOverdue`.) The loop raises
 *   each as a notice to the leader on the task (`LeaderNotices.conditions`),
 *   counted again only when its marks move.
 * - **A managed agent** bound to no open task: `agent.untasked`.
 * - **The plan's** subjects (`PlanReview.readPlan`): the external gates due a check.
 *
 * An Issue assigned to the person that no task tracks is no subject: it is
 * brought to the leader (`LeaderLines.noticeUntrackedIssues`).
 */

import { shortCommit, type IssueReference } from "../../model/github.js";
import { shortId } from "../../model/idNames.js";
import type { AgentId, WorkspaceId } from "../../model/ids.js";
import { inPopulation, ITEM_KIND_WORDS } from "../../model/github.js";
import { type CardsReading } from "./taskCards.js";
import { type Task } from "../../model/tasks.js";
import { placementWords, stateIn } from "../../model/projectWorkflow.js";
import { type Plan, taskRef } from "../../model/plan.js";
import { cardMarks, marksOfCard, type RowKind } from "../../model/condition.js";
import type { Agent } from "../../model/agent.js";
import type { TaskId } from "../../model/orchestrationIds.js";
import {
	linkNamesItem,
	issueName,
	linkKey,
	parseIssueName,
	gitHubItemKey,
	gitHubItemUrl,
	isItemOpen,
	type KnownItem,
	closedUndone,
	CLOSE_REASON_WORDS,
	ITEM_STATE_WORDS,
	linkName,
} from "../../model/github.js";
import { injected } from "../../model/injectedTexts.js";
import type { Finding, NotRead } from "../../model/row.js";
import { subjectKey, taskSubject } from "../../model/subject.js";
import type { StateEvent } from "./events.js";

/**
 * The meta key `issue assign` (and Assign Issue) writes with the item an
 * agent was started on, by URL: what the Sidebar and the person read. The
 * invariant reads it only to leave the person's own work out.
 */
export const ISSUE_LINK_KEY = "issue";

/**
 * Why an agent may not be started on `item`: one is on it already. The one
 * rule every start reads — the window's Assign Issue, `issue assign`,
 * `agent new --task` and a start held for a slot being carried out — so they
 * refuse in the same words, in their validation step, before anything is made.
 * `undefined`: nobody is on it.
 */
export function startRefusal(
	agents: readonly {
		readonly name: string;
		readonly meta?: Readonly<Record<string, string>>;
	}[],
	item: IssueReference,
): string | undefined {
	const running = agents.find((agent) =>
		linkNamesItem(agent.meta?.[ISSUE_LINK_KEY], item),
	);
	return running === undefined
		? undefined
		: `${issueName(item)} already has an agent (${running.name}). Go to it, or stop it first.`;
}

export interface InvariantInput {
	/**
	 * Every item on the registered Projects as last read, and the ones tasks
	 * link; undefined while the population is not known (GitHub not read, or
	 * not in full yet). With no Project registered, the ones tasks link alone.
	 */
	readonly items: readonly KnownItem[] | undefined;
	/** Every agent but the orchestrator. */
	readonly agents: readonly Agent[];
	/**
	 * The contacts of the open escalations (rule-based ones included):
	 * `agent.untasked` is exempt while one is.
	 */
	readonly escalated: ReadonlySet<AgentId>;
	/** A Workspace's pull request, as the Sidebar has it. */
	readonly pullOf: (workspace: WorkspaceId) => KnownItem | undefined;
	/** A Workspace as `ws=` names it. */
	readonly tokenOf: (workspace: WorkspaceId) => string;
	/** The open tasks. */
	readonly tasks: readonly Task[];
	/** A task's cards (`TaskCards.cardsOf`). */
	readonly cardsOf: (task: Task) => CardsReading;
	/**
	 * GitHub's first complete pass was made (`TaskCards.ready`): before it,
	 * nothing is made of what its cards say.
	 */
	readonly cardsReady: boolean;
	readonly plan: Plan;
	/** The plan's subjects (`PlanReview.readPlan`). */
	readonly planNeeds: readonly StateEvent[];
	/** The agents a start in flight holds, each with its task (`Members.startingAgents`): its task's already. */
	readonly starting: ReadonlyMap<AgentId, TaskId | undefined>;
	/** Whether an agent of task `id` is at work, or a member's run on it. */
	readonly working: (id: TaskId) => boolean;
	/** Whether task `id` is being put into a workflow state now (`WorkflowMoves.entering`). */
	readonly entering: (id: TaskId) => boolean;
}

/**
 * What was last read of each item a task may link, by URL key: the items of
 * the last pass, and the pull requests of the agents' Workspaces, which a
 * task may link before any pass has read them.
 */
export function readByKey(
	items: readonly KnownItem[] | undefined,
	agents: readonly Pick<Agent, "workspaceId">[],
	workspacePull: (id: Agent["workspaceId"]) => KnownItem | undefined,
): ReadonlyMap<string, KnownItem> {
	return itemsByKey([
		...(items ?? []),
		...agents.flatMap((one) => workspacePull(one.workspaceId) ?? []),
	]);
}

/** The items, by URL key, as `parkedOnBoard` looks them up. */
export function itemsByKey(
	items: readonly KnownItem[] | undefined,
): Map<string, KnownItem> {
	const byKey = new Map<string, KnownItem>();
	for (const one of items ?? []) {
		const key = gitHubItemKey(one);
		if (!byKey.has(key)) byKey.set(key, one);
	}
	return byKey;
}

/** An agent, as the invariant reads it: the counterpart of `ItemInTasks`. */
export interface AgentInTasks {
	/** The open task it is bound to. */
	readonly task?: TaskId;
	/** What of it needs the leader's action (`agent.untasked`). */
	readonly needs?: StateEvent;
}

/**
 * The rule kinds read off a task (`InvariantReading.leader`), each raised
 * to the leader as a notice on the task (`LeaderNotices.conditions`).
 */
export type LeaderReason = Extract<
	RowKind,
	"wait_unrecorded" | "workflow_unmatched"
>;

/** What a task needs the leader for, read off it now. */
export interface LeaderCondition {
	/** Every rule kind that holds. */
	readonly reasons: readonly LeaderReason[];
	/** What made them hold, and its workflow state. */
	readonly onset: string;
	/** What each is about and what settles it. */
	readonly detail: string;
	/**
	 * One token per thing that holds (`wait_unrecorded`, `workflow <name>`):
	 * a rule kind the leader settled is raised again only when they move.
	 */
	readonly marks: Readonly<Record<string, number>>;
}

/** An item read, and the open tasks it is a card of, for `status`. */
export interface ItemInTasks {
	readonly key: string;
	readonly item: KnownItem;
	readonly inPopulation: boolean;
	/** The open tasks whose cards it is. */
	readonly tasks: readonly TaskId[];
}

/**
 * What a task's member must hear: a condition of the ledger's about the
 * task, of a kind said to the member (`ci_failing`, marks `<pr>@<head>`),
 * a count where more is new (unresolved threads), and its words.
 */
export interface Observation extends Finding {
	/**
	 * Recorded as already delivered: a baseline (a card's comments as first
	 * read) or what DevHub's side wrote itself — said to nobody.
	 */
	readonly quiet?: true;
}

/** A task's observations, and what of them could not be read now. */
export interface TaskObservations {
	readonly seen: readonly Observation[];
	readonly notRead: NotRead;
}

/**
 * What of a task's member rows could not be read: those of `kind` (any,
 * absent) about `card` (any, absent; `marksOfCard`).
 */
interface ReadGap {
	readonly kind?: RowKind;
	readonly card?: string;
}

function gapsNotRead(gaps: readonly ReadGap[]): NotRead {
	if (gaps.length === 0) return () => false;
	return (row) =>
		gaps.some(
			(gap) =>
				(gap.kind === undefined || gap.kind === row.kind) &&
				(gap.card === undefined || marksOfCard(row.marks, gap.card)),
		);
}

export interface InvariantReading {
	readonly needsAction: readonly StateEvent[];
	readonly agents: ReadonlyMap<AgentId, AgentInTasks>;
	/** Every item read, by its URL key. */
	readonly items: ReadonlyMap<string, ItemInTasks>;
	/** Each open task's rule-kind conditions, when it needs the leader. */
	readonly leader: ReadonlyMap<TaskId, LeaderCondition>;
	/**
	 * Each open task's observations for its member (rows `to: member`), and
	 * what of them could not be read now (`NotRead`: a card not read, a pull
	 * request's details or REST's signals not read yet): its rows stand.
	 */
	readonly observations: ReadonlyMap<TaskId, TaskObservations>;
	/** The population is known (GitHub's items read in full). */
	readonly known: boolean;
}

/**
 * A task's own pull requests, explicitly linked to it (its cards `keys`), as
 * read: what they say is its member's to hear. Its agents' Workspaces'
 * reading (`ofWorkspaces`), where the item's own details are not read.
 */
function pullsRead(
	keys: readonly string[],
	byKey: ReadonlyMap<string, KnownItem>,
	ofWorkspaces: readonly (KnownItem | undefined)[],
): ReadonlyMap<string, KnownItem> {
	const pulls = new Map<string, KnownItem>();
	for (const key of keys) {
		const item = byKey.get(key);
		if (item?.kind === "pull") pulls.set(key, item);
	}
	for (const pull of ofWorkspaces) {
		if (pull === undefined) continue;
		const key = gitHubItemKey(pull);
		if (keys.includes(key) && pulls.get(key)?.pull === undefined)
			pulls.set(key, pull);
	}
	return pulls;
}

/**
 * Whether what shows a task moving (`no_progress`'s marks) was read: each of
 * its cards `keys`, and the checks and threads of its open pull requests.
 */
export function factsRead(
	keys: readonly string[],
	byKey: ReadonlyMap<string, KnownItem>,
	ofWorkspaces: readonly (KnownItem | undefined)[],
): boolean {
	return (
		keys.every((key) => byKey.has(key)) &&
		[...pullsRead(keys, byKey, ofWorkspaces).values()].every(
			(item) => !isItemOpen(item.state) || item.pull?.awaiting !== undefined,
		)
	);
}

/** The invariant, read off one moment's state. */
export function readInvariant(input: InvariantInput): InvariantReading {
	const { items, agents, tasks, pullOf } = input;
	const needsAction: StateEvent[] = [];
	const agentsInTasks = new Map<AgentId, AgentInTasks>();
	const itemsInTasks = new Map<string, ItemInTasks>();
	const leader = new Map<TaskId, LeaderCondition>();
	const observations = new Map<TaskId, TaskObservations>();
	const byKey = itemsByKey(items);
	const agentById = new Map<AgentId, Agent>(agents.map((one) => [one.id, one]));
	/** Its agents, by id, open or not: those its records name, and those a start of it holds. */
	const agentsOf = (task: Task) => [
		...task.agents.map((one) => one.agentId),
		...[...input.starting]
			.filter(([, id]) => id === task.id)
			.map(([agentId]) => agentId),
	];
	const taskOf = new Map<AgentId, Task>();
	for (const task of tasks)
		for (const id of agentsOf(task)) if (!taskOf.has(id)) taskOf.set(id, task);
	const cardKeys = (task: Task) => input.cardsOf(task).tree.cards;
	const linkedItems = (task: Task) =>
		cardKeys(task).flatMap((key) => {
			const item = byKey.get(key);
			return item === undefined ? [] : [item];
		});
	// The tasks.
	for (const task of tasks) {
		const cards = input.cardsOf(task);
		// Where it stands in its Project's workflow, once GitHub was read.
		const workflow = input.cardsReady ? cards.workflow : undefined;
		const state = stateIn(workflow?.reading);
		const on = agentsOf(task).flatMap((id) => {
			const agent = agentById.get(id);
			return agent === undefined ? [] : [agent];
		});
		const id = String(task.id);
		const reasons: LeaderReason[] = [];
		const onset: string[] = [];
		const where: string[] = [];
		const marks: Record<string, number> = {};
		const seen: Observation[] = [];
		const subject = taskSubject(task.id);
		const pulls = pullsRead(
			cardKeys(task),
			byKey,
			on.map((agent) => pullOf(agent.workspaceId)),
		);
		const open = [...pulls]
			.filter(([, item]) => isItemOpen(item.state))
			.map(([key, item]) => ({ key, item, url: gitHubItemUrl(item) }));
		// What could not be read now: its rows stand as they are. A card not
		// read (none before GitHub's first complete pass; the cap, the rate
		// limit, an error), a pull request's details not read yet, REST's
		// signals not read yet.
		const gaps: ReadGap[] = [];
		const unreadCards = cardKeys(task).filter((key) => !byKey.has(key));
		for (const card of unreadCards) gaps.push({ card });
		// Which pull requests stand under a closed Issue needs every card.
		// And of the same time: an Issue known closed ahead of the rest was
		// often closed by the very merge of a pull request last read as open.
		if (
			unreadCards.length > 0 ||
			linkedItems(task).some((item) => item.stateAhead === true)
		)
			gaps.push({ kind: "pr_under_closed_issue" });
		// Whether every card is closed, too.
		if (unreadCards.length > 0) gaps.push({ kind: "cards_closed" });
		// A merged or closed pull request has been read, and found to say
		// none of these (they are read only of an open one, and its rules
		// read only open ones): no gap, so its rows go — never kept unread,
		// to be said again.
		for (const one of open) {
			if (one.item.pull === undefined) {
				gaps.push({ kind: "ci_failing", card: one.key });
				gaps.push({ kind: "review_approved", card: one.key });
				gaps.push({ kind: "changes_requested", card: one.key });
			}
			if (one.item.pull?.awaiting === undefined)
				gaps.push({ kind: "review_comments", card: one.key });
		}
		const openKeys = new Set(open.map((one) => one.key));
		for (const item of linkedItems(task)) {
			const card = gitHubItemKey(item);
			if (item.comments === undefined) gaps.push({ kind: "comment", card });
			if (item.asked === undefined) gaps.push({ kind: "mention", card });
			// Read as merged or closed: its conflict is read no more, so no gap.
			if (item.conflict === undefined && openKeys.has(card))
				gaps.push({ kind: "conflict", card });
		}
		// A head whose checks still run says nothing yet: the outcome decides.
		for (const one of open.filter(
			({ item }) => item.pull?.checks?.state === "failing",
		)) {
			const ref = one.url;
			const head = one.item.pull?.head;
			seen.push({
				subject,
				kind: "ci_failing",
				marks: cardMarks(one.key, { at: head ?? "?" }),
				text: injected("event_ci_failing", {
					PR: head === undefined ? ref : `${ref} (head ${shortCommit(head)})`,
					URL: ref,
				}),
			});
		}
		// Unresolved threads whose last comment is not ours: a thread we
		// answered last waits on the reviewer, not on the member.
		for (const one of open) {
			const awaiting = one.item.pull?.awaiting ?? 0;
			if (awaiting === 0) continue;
			seen.push({
				subject,
				kind: "review_comments",
				marks: cardMarks(one.key),
				count: awaiting,
				text: injected("event_review_comments", {
					PR: one.url,
					COUNT: String(awaiting),
				}),
			});
		}
		for (const orphan of input.cardsReady ? cards.orphans : []) {
			const one = { pr: linkName(orphan.pr), issue: linkName(orphan.issue) };
			seen.push({
				subject,
				kind: "pr_under_closed_issue",
				marks: cardMarks(orphan.pr, { with: orphan.issue }),
				text: injected("pr_under_closed_issue", {
					ID: id,
					PAIRS: `PR ${one.pr} (Issue ${one.issue})`,
				}),
			});
		}
		// Its cards' conversation comments: a new one is said, unless DevHub's
		// side or the viewer (the person, or an agent with their token: GitHub
		// tells them apart by nothing) wrote it — said, it would make the
		// member run and withdraw the escalation shown. The count is the mark;
		// none yet is a baseline.
		for (const item of linkedItems(task)) {
			const comments = item.comments;
			if (comments === undefined) continue;
			const last = comments.last;
			seen.push({
				subject,
				kind: "comment",
				marks: cardMarks(gitHubItemKey(item)),
				count: comments.count,
				text: injected("event_comment", {
					WHERE: last?.url ?? gitHubItemUrl(item),
					WHO: last?.author ?? "?",
				}),
				...(last === undefined || last.devhub || last.mine
					? { quiet: true as const }
					: {}),
			});
		}
		// A pull request that no longer merges cleanly: once per conflict
		// seen anew (the mark goes when it clears).
		for (const one of open)
			if (byKey.get(one.key)?.conflict === true)
				seen.push({
					subject,
					kind: "conflict",
					marks: cardMarks(one.key),
					text: injected("event_conflict", { PR: one.url }),
				});
		// The viewer mentioned, or asked for a review, on a card: once per
		// notification.
		for (const item of linkedItems(task)) {
			if (item.asked === undefined || item.asked === null) continue;
			seen.push({
				subject,
				kind: "mention",
				marks: cardMarks(gitHubItemKey(item), { at: item.asked.at }),
				text: injected("event_mention", {
					WHERE: gitHubItemUrl(item),
					WHAT:
						item.asked.reason === "review_requested"
							? "レビューを頼まれました"
							: "メンションされました",
				}),
			});
		}
		// A review's verdict on an open pull request: approved, or changes
		// requested — once each time GitHub's decision turns to it.
		for (const one of open) {
			const review = one.item.pull?.review;
			if (review !== "approved" && review !== "changes_requested") continue;
			seen.push({
				subject,
				kind: review === "approved" ? "review_approved" : "changes_requested",
				marks: cardMarks(one.key),
				text: injected(
					review === "approved"
						? "event_review_approved"
						: "event_changes_requested",
					{ PR: one.url },
				),
			});
		}
		// Its pull requests merged or closed without merging: each once, with
		// what the member does next.
		for (const [key, item] of pulls) {
			const { state } = item;
			if (state !== "closed" && state !== "merged") continue;
			seen.push({
				subject,
				kind: "pr_closed",
				marks: cardMarks(key, { with: state }),
				text: injected(
					state === "merged" ? "event_pr_merged" : "event_pr_closed",
					{ PR: gitHubItemUrl(item) },
				),
			});
		}
		// Each of its Issues closed: once, with what the member does next — by
		// why it was closed, as GitHub says.
		for (const item of linkedItems(task)) {
			if (item.kind !== "issue" || isItemOpen(item.state)) continue;
			const url = gitHubItemUrl(item);
			const dropped = closedUndone(item);
			seen.push({
				subject,
				kind: "issue_closed",
				marks: cardMarks(gitHubItemKey(item)),
				text: injected(
					dropped ? "event_issue_dropped" : "event_issue_closed",
					dropped
						? {
								ISSUE: url,
								WHY: CLOSE_REASON_WORDS[item.stateReason!],
							}
						: { ISSUE: url },
				),
			});
		}
		// Every card closed or merged, each one read, and the task still open:
		// the one close no other event says
		// — an Issue closed with nothing open under it, the last pull request
		// merged into a closed Issue. Once per such set of cards; a task its
		// workflow closes there (`done = "auto"`) is ended before it is told.
		const allCards = cardKeys(task);
		if (
			allCards.length > 0 &&
			unreadCards.length === 0 &&
			linkedItems(task).every((item) => !isItemOpen(item.state))
		)
			seen.push({
				subject,
				kind: "cards_closed",
				marks: linkedItems(task)
					.map((item) => cardMarks(gitHubItemKey(item), { with: item.state }))
					.sort()
					.join(","),
				text: injected("event_cards_closed", {
					CARDS: linkedItems(task)
						.map(
							(item) =>
								`${ITEM_KIND_WORDS[item.kind]} ${gitHubItemUrl(item)} (${ITEM_STATE_WORDS[item.state]})`,
						)
						.join("、"),
				}),
			});
		const notRead = gapsNotRead(gaps);
		// What its workflow state mutes is not seen: the one place a state
		// decides which of its events are said (nothing is read here of
		// whose card it is).
		const muted = new Set(state?.mute ?? []);
		observations.set(task.id, {
			seen: seen.filter((one) => !muted.has(one.kind)),
			notRead,
		});
		// Blocked, and nothing recorded as waited on: neither a gate nor a task
		// before it that is not done yet. Not while an agent is at work on it
		// (処理中).
		if (
			input.cardsReady &&
			cards.state.kind === "blocked" &&
			state?.work !== "deferred" &&
			input.plan.pending(taskRef(task.id)).length === 0 &&
			!input.working(task.id)
		) {
			reasons.push("wait_unrecorded");
			marks["wait_unrecorded"] = 1;
			onset.push(
				`工程「${state?.name ?? "?"}」で待ちですが、待つものが記録されていません`,
			);
		}
		// While its member runs it still holds: the row stands, not given, so
		// a run does not start it afresh.
		if (workflow?.reading.kind === "unmatched" && !input.entering(task.id)) {
			reasons.push("workflow_unmatched");
			marks["workflow_unmatched"] = 1;
			onset.push("Issue がどの工程にも当てはまりません");
			where.push(placementWords(workflow.placement));
		}
		if (reasons.length === 0) continue;
		if (state !== undefined) marks[`workflow ${state.name}`] = 1;
		leader.set(task.id, {
			reasons,
			onset: onset.join("。"),
			detail: where.length === 0 ? "" : `(${where.join("。")})`,
			marks,
		});
	}
	// The items, each with the open tasks whose cards it is (for `status`).
	const owners = new Map<string, TaskId[]>();
	for (const task of tasks)
		for (const key of cardKeys(task))
			owners.set(key, [...(owners.get(key) ?? []), task.id]);
	for (const [key, item] of byKey)
		itemsInTasks.set(key, {
			key,
			item,
			inPopulation: inPopulation(item),
			tasks: [...new Set(owners.get(key) ?? [])],
		});
	// The agents.
	for (const agent of agents) {
		const task = taskOf.get(agent.id);
		// Its own escalation stands for it: the person has it.
		if (!agent.managed || task !== undefined || input.escalated.has(agent.id)) {
			agentsInTasks.set(agent.id, task === undefined ? {} : { task: task.id });
			continue;
		}
		const text = `${shortId(agent.id)} はどのタスクにも紐づいていません。`;
		const needs: StateEvent = {
			type: "agent.untasked",
			agent: { id: agent.id, name: agent.name },
			ws: input.tokenOf(agent.workspaceId),
			text,
			conditions: [
				{
					subject: subjectKey({ kind: "agent", id: agent.id }),
					kind: "agent_untasked",
					marks: "untasked",
					text,
				},
			],
		};
		agentsInTasks.set(agent.id, { needs });
		needsAction.push(needs);
	}
	needsAction.push(...input.planNeeds);
	return {
		needsAction,
		agents: agentsInTasks,
		items: itemsInTasks,
		leader,
		observations,
		known: items !== undefined,
	};
}

/**
 * The item a `status` reference names, in a reading: its URL, or
 * `owner/repo#N` (an Issue's or a pull request's number alike).
 */
export function findItem(
	reading: InvariantReading,
	ref: string,
): ItemInTasks | undefined {
	const named = parseIssueName(ref);
	if (named === undefined) return reading.items.get(linkKey(ref));
	return (["issue", "pull"] as const)
		.map((kind) => reading.items.get(gitHubItemKey({ ...named, kind })))
		.find((one) => one !== undefined);
}
