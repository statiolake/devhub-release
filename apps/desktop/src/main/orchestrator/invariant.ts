/**
 * What DevHub reads off GitHub's items, the agents and the plan for the
 * orchestrator (`docs/orchestrator.md`, "News for the member" and "What goes to
 * the leader, and how"): never a task's state — that is the loop's
 * (`model/taskState.ts`).
 *
 * A gate past its expected time is the gate's, not its tasks'
 * (`LeaderLines.sayGatesOverdue`), and an Issue assigned to the person that no
 * task tracks is no subject: it is brought to the leader
 * (`LeaderLines.noticeUntrackedIssues`).
 */

import { type Moment, READ_NOTICES } from "../../model/taskMoment.js";
import type { OrchestratorServicePorts } from "./orchestratorService.js";
import {
	shortCommit,
	type IssueReference,
	type GitHubItemId,
	linkId,
	ITEM_KIND_WORDS,
	issueName,
	itemsById,
	parseGitHubItemUrl,
	parseIssueName,
	itemId,
	gitHubItemUrl,
	isItemOpen,
	isPullRead,
	type KnownItem,
	closedUndone,
	CLOSE_REASON_WORDS,
	ITEM_STATE_WORDS,
	linkName,
} from "../../model/github.js";
import { shortId } from "../../model/idNames.js";
import type { AgentId, TaskId } from "../../model/ids.js";
import type { Task } from "../../model/tasks.js";
import { placementWords, stateIn } from "../../model/projectWorkflow.js";
import { type RowKind, isOfCard } from "../../model/condition.js";
import type { Agent } from "../../model/agent.js";
import { injected } from "../../model/injectedTexts.js";
import type { Finding, NotRead } from "../../model/row.js";
import { taskSubject } from "../../model/subject.js";
import type { StateEvent } from "./events.js";
import type { TaskCards } from "./taskCards.js";
import type { WorkflowMoves } from "./workflowMoves.js";
import type { MemberRuns } from "./runBackground.js";

/**
 * The meta key `issue assign` (and Assign Issue) writes with the item an
 * agent was started on, by URL: what the Sidebar and the person read. The
 * invariant reads it only to leave the person's own work out.
 */
export const ISSUE_LINK_KEY = "issue";

/**
 * The one rule every start reads, in its validation step, before anything is
 * made, so they refuse in the same words. `undefined`: nobody is on it.
 */
export function startRefusal(
	agents: readonly Pick<Agent, "name" | "meta">[],
	item: IssueReference,
): string | undefined {
	const running = agents.find(
		(agent) => linkId(agent.meta[ISSUE_LINK_KEY] ?? "") === itemId(item),
	);
	return running === undefined
		? undefined
		: `${issueName(item)} にはもうエージェント (${running.name}) がいます。何も始めていません。そのエージェントに続けさせるか、止めてからもう一度始めてください。`;
}

export interface InvariantInput extends Pick<Moment, "cardsReady" | "plan"> {
	/**
	 * Every item on the registered Projects as last read, and the ones tasks link;
	 * undefined while the population is not known (GitHub not read, or not in full
	 * yet).
	 */
	readonly items: readonly KnownItem[] | undefined;
	/** Every agent but the orchestrator. */
	readonly agents: readonly Agent[];
	/**
	 * The contacts of the open escalations (rule-based ones included): exempt from
	 * `agent.untasked`.
	 */
	readonly escalated: ReadonlySet<AgentId>;
	readonly pullOf: OrchestratorServicePorts["workspacePull"];
	readonly tokenOf: OrchestratorServicePorts["workspaceToken"];
	/** The open ones. */
	readonly tasks: readonly Task[];
	readonly cardsOf: TaskCards["cardsOf"];
	readonly planNeeds: readonly StateEvent[];
	/** Held by a start in flight, each with its task: its task's already. */
	readonly starting: ReadonlyMap<AgentId, TaskId | undefined>;
	readonly working: MemberRuns["working"];
	readonly entering: WorkflowMoves["entering"];
}

/**
 * The items of the last pass, and the pull requests of the agents' Workspaces,
 * which a task may link before any pass has read them.
 */
export function readByKey(
	items: readonly KnownItem[] | undefined,
	agents: readonly Pick<Agent, "workspaceId">[],
	workspacePull: OrchestratorServicePorts["workspacePull"],
): ReadonlyMap<GitHubItemId, KnownItem> {
	return itemsById([
		...(items ?? []),
		...agents.flatMap((one) => workspacePull(one.workspaceId) ?? []),
	]);
}

export interface AgentInTasks {
	/** The open task it is bound to. */
	readonly taskId?: TaskId;
	readonly needs?: StateEvent;
}

/**
 * The rule kinds read off a task, each raised to the leader as a notice on it
 * (`LeaderNotices.conditions`).
 */
export type LeaderReason = (typeof READ_NOTICES)[number];

export interface LeaderCondition {
	readonly reasons: readonly LeaderReason[];
	/** And its workflow state. */
	readonly onset: string;
	/** What each is about and what settles it. */
	readonly detail: string;
	/** The workflow state it is in; absent: none. */
	readonly state?: string;
}

export interface ItemInTasks {
	readonly item: KnownItem;
	readonly taskIds: readonly TaskId[];
}

/**
 * What a task's member must hear: its marks, and a count where more is new
 * (unresolved threads).
 */
export type Observation = Finding & {
	/**
	 * Recorded as already delivered: a baseline (a card's comments as first
	 * read) or what DevHub's side wrote itself — said to nobody.
	 */
	readonly quiet?: true;
};

export interface TaskObservations {
	readonly seen: readonly Observation[];
	readonly notRead: NotRead;
}

/** Any kind, or any card, where absent (`isOfCard`). */
interface ReadGap {
	readonly kind?: RowKind;
	readonly card?: GitHubItemId;
}

function gapsNotRead(gaps: readonly ReadGap[]): NotRead {
	if (gaps.length === 0) return () => false;
	return (row) =>
		gaps.some(
			(gap) =>
				(gap.kind === undefined || gap.kind === row.kind) &&
				(gap.card === undefined || isOfCard(row, gap.card)),
		);
}

export interface InvariantReading {
	readonly needsAction: readonly StateEvent[];
	readonly agents: ReadonlyMap<AgentId, AgentInTasks>;
	readonly items: ReadonlyMap<GitHubItemId, ItemInTasks>;
	/** Of each open task that needs the leader. */
	readonly leader: ReadonlyMap<TaskId, LeaderCondition>;
	/** Of each open task, for its member. */
	readonly observations: ReadonlyMap<TaskId, TaskObservations>;
	/** The population is known (GitHub's items read in full). */
	readonly known: boolean;
}

/**
 * A task's own pull requests (its cards `keys`), as read. Its agents'
 * Workspaces' reading (`ofWorkspaces`), where the item's own details are not
 * read.
 */
function pullsRead(
	keys: readonly GitHubItemId[],
	byKey: ReadonlyMap<GitHubItemId, KnownItem>,
	ofWorkspaces: readonly (KnownItem | undefined)[],
): ReadonlyMap<GitHubItemId, KnownItem> {
	const pulls = new Map<GitHubItemId, KnownItem>();
	for (const key of keys) {
		const item = byKey.get(key);
		if (item?.kind === "pull") pulls.set(itemId(item), item);
	}
	for (const pull of ofWorkspaces) {
		if (pull === undefined) continue;
		const key = itemId(pull);
		if (keys.includes(key) && !isPullRead(pulls.get(key))) pulls.set(key, pull);
	}
	return pulls;
}

/** A merged or closed one's are read no more, and count as read. */
function threadsRead(pull: KnownItem): boolean {
	return !isItemOpen(pull.state) || pull.pull?.awaiting !== undefined;
}

/**
 * Each of its cards `keys`, and the checks and threads of its open pull
 * requests.
 */
export function factsRead(
	keys: readonly GitHubItemId[],
	byKey: ReadonlyMap<GitHubItemId, KnownItem>,
	ofWorkspaces: readonly (KnownItem | undefined)[],
): boolean {
	return (
		keys.every((key) => byKey.has(key)) &&
		[...pullsRead(keys, byKey, ofWorkspaces).values()].every(threadsRead)
	);
}

/** Read off one moment's state. */
export function readInvariant(input: InvariantInput): InvariantReading {
	const { items, agents, tasks, pullOf } = input;
	const needsAction: StateEvent[] = [];
	const agentsInTasks = new Map<AgentId, AgentInTasks>();
	const itemsInTasks = new Map<GitHubItemId, ItemInTasks>();
	const leader = new Map<TaskId, LeaderCondition>();
	const observations = new Map<TaskId, TaskObservations>();
	const byKey = itemsById(items);
	const agentById = new Map<AgentId, Agent>(agents.map((one) => [one.id, one]));
	/** By id, open or not: those its records name, and those a start of it holds. */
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
		// Once GitHub was read.
		const workflow = input.cardsReady ? cards.workflow : undefined;
		const state = stateIn(workflow?.reading);
		const on = agentsOf(task).flatMap((id) => {
			const agent = agentById.get(id);
			return agent === undefined ? [] : [agent];
		});
		const id = String(task.number);
		const reasons: LeaderReason[] = [];
		const onset: string[] = [];
		const where: string[] = [];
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
		// Its rows stand as they are. A card is not read before GitHub's first
		// complete pass, or for the cap, the rate limit, an error.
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
			if (!isPullRead(one.item)) {
				gaps.push({ kind: "ci_failing", card: one.key });
				gaps.push({ kind: "review_approved", card: one.key });
				gaps.push({ kind: "changes_requested", card: one.key });
			}
			if (!threadsRead(one.item))
				gaps.push({ kind: "review_comments", card: one.key });
		}
		const openKeys = new Set(open.map((one) => one.key));
		for (const item of linkedItems(task)) {
			const card = itemId(item);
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
				marks: {
					card: one.key,
					...(head === undefined ? {} : { head }),
				},
				text: injected("event_ci_failing", {
					PR: head === undefined ? ref : `${ref} (head ${shortCommit(head)})`,
					URL: ref,
				}),
			});
		}
		// A thread we answered last waits on the reviewer, not on the member.
		for (const one of open) {
			const awaiting = one.item.pull?.awaiting ?? 0;
			if (awaiting === 0) continue;
			seen.push({
				subject,
				kind: "review_comments",
				marks: one.key,
				count: awaiting,
				text: injected("event_review_comments", {
					PR: one.url,
					COUNT: String(awaiting),
				}),
			});
		}
		for (const orphan of input.cardsReady ? cards.orphans : []) {
			const one = { pr: linkName(orphan.card), issue: linkName(orphan.issue) };
			seen.push({
				subject,
				kind: "pr_under_closed_issue",
				marks: orphan,
				text: injected("pr_under_closed_issue", {
					ID: id,
					PAIRS: `PR ${one.pr} (Issue ${one.issue})`,
				}),
			});
		}
		// A new one is said, unless DevHub's side or the viewer (the person, or an
		// agent with their token: GitHub tells them apart by nothing) wrote it —
		// said, it would make the member run and withdraw the escalation shown. None
		// yet is a baseline.
		for (const item of linkedItems(task)) {
			const comments = item.comments;
			if (comments === undefined) continue;
			const last = comments.last;
			seen.push({
				subject,
				kind: "comment",
				marks: itemId(item),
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
		// Once per conflict seen anew (the mark goes when it clears).
		for (const one of open)
			if (byKey.get(one.key)?.conflict === true)
				seen.push({
					subject,
					kind: "conflict",
					marks: one.key,
					text: injected("event_conflict", { PR: one.url }),
				});
		// Once per notification.
		for (const item of linkedItems(task)) {
			if (item.asked === undefined || item.asked === null) continue;
			seen.push({
				subject,
				kind: "mention",
				marks: { card: itemId(item), at: item.asked.at },
				text: injected("event_mention", {
					WHERE: gitHubItemUrl(item),
					WHAT:
						item.asked.reason === "review_requested"
							? "レビューを頼まれました"
							: "メンションされました",
				}),
			});
		}
		// Once each time GitHub's decision turns to it.
		for (const one of open) {
			const review = one.item.pull?.review;
			if (review !== "approved" && review !== "changes_requested") continue;
			seen.push({
				subject,
				kind: review === "approved" ? "review_approved" : "changes_requested",
				marks: one.key,
				text: injected(
					review === "approved"
						? "event_review_approved"
						: "event_changes_requested",
					{ PR: one.url },
				),
			});
		}
		// Each once.
		for (const [key, item] of pulls) {
			const { state } = item;
			if (isItemOpen(state)) continue;
			seen.push({
				subject,
				kind: "pr_closed",
				marks: { card: key, state },
				text: injected(
					state === "merged" ? "event_pr_merged" : "event_pr_closed",
					{ PR: gitHubItemUrl(item) },
				),
			});
		}
		// Once each, by why it was closed, as GitHub says.
		for (const item of linkedItems(task)) {
			if (item.kind !== "issue" || isItemOpen(item.state)) continue;
			const url = gitHubItemUrl(item);
			const dropped = closedUndone(item);
			seen.push({
				subject,
				kind: "issue_closed",
				marks: itemId(item),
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
		// The one close no other event says: an Issue closed with nothing open under
		// it, the last pull request merged into a closed Issue. Once per such set of
		// cards; a task its workflow closes there (`done = "auto"`) is ended before
		// it is told.
		const allCards = cardKeys(task);
		if (
			allCards.length > 0 &&
			unreadCards.length === 0 &&
			linkedItems(task).every((item) => !isItemOpen(item.state))
		)
			seen.push({
				subject,
				kind: "cards_closed",
				marks: linkedItems(task).map((item) => ({
					card: itemId(item),
					state: item.state,
				})),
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
		// The one place a state decides which of its events are said.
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
			input.plan.taskState(task.id) === "runnable" &&
			!input.working(task.id)
		) {
			reasons.push("wait_unrecorded");
			onset.push(
				`工程「${state?.name ?? "?"}」で待ちですが、待つものが記録されていません`,
			);
		}
		// While its member runs it still holds: the row stands, not given, so
		// a run does not start it afresh.
		if (workflow?.reading.kind === "unmatched" && !input.entering(task.id)) {
			reasons.push("workflow_unmatched");
			onset.push("Issue がどの工程にも当てはまりません");
			where.push(placementWords(workflow.placement));
		}
		if (reasons.length === 0) continue;
		leader.set(task.id, {
			reasons,
			onset: onset.join("。"),
			detail: where.length === 0 ? "" : `(${where.join("。")})`,
			...(state === undefined ? {} : { state: state.name }),
		});
	}
	const owners = new Map<GitHubItemId, TaskId[]>();
	for (const task of tasks)
		for (const link of cardKeys(task)) {
			const item = byKey.get(link);
			if (item === undefined) continue;
			const key = itemId(item);
			owners.set(key, [...(owners.get(key) ?? []), task.id]);
		}
	for (const [key, item] of byKey)
		itemsInTasks.set(key, {
			item,
			taskIds: [...new Set(owners.get(key) ?? [])],
		});
	// The agents.
	for (const agent of agents) {
		const task = taskOf.get(agent.id);
		// Its own escalation stands for it: the person has it.
		if (!agent.managed || task !== undefined || input.escalated.has(agent.id)) {
			agentsInTasks.set(
				agent.id,
				task === undefined ? {} : { taskId: task.id },
			);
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
					subject: { kind: "agent", id: agent.id },
					kind: "agent_untasked",
					marks: null,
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

/** Its URL, or `owner/repo#N` (an Issue's or a pull request's number alike). */
export function findItem(
	reading: InvariantReading,
	ref: string,
): ItemInTasks | undefined {
	const named = parseIssueName(ref) ?? parseGitHubItemUrl(ref.toLowerCase());
	if (named === undefined) return undefined;
	return reading.items.get(itemId(named));
}
