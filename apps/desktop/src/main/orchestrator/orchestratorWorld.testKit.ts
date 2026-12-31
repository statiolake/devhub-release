import type { LastWords } from "./orchestratorService.js";
import type { TaskDone } from "./taskEndings.js";
import type { TurnWords } from "../../model/turns.js";
import type { TaskNumber } from "../../model/orchestrationNumbers.js";
import { reread } from "../../model/tasksStorage/stored.testKit.js";
/**
 * The Orchestrator as its tests run it: a service over a store in memory, with
 * its agents, their conversations and GitHub's reading faked (`world`).
 */
import type { ModelContext } from "../../model/modelContext.js";
import { isTask } from "../../model/subject.js";
import {
	sameCondition,
	conditionSaid,
	marksText,
} from "../../model/condition.js";
import { loopTurn, nextMoment } from "../../model/waiting.testKit.js";
import { HandClock } from "../../model/clock.testKit.js";
import type { WordsOutcome } from "../agent/conversation/heldRecord.js";
import type { RaisedByDevhub } from "./troubles.js";
import { escalationsShown } from "./boardWire.testKit.js";
import {
	type AgentId,
	type EscalationId,
	sessionId,
	type SessionId,
	type TaskId,
	type TroubleId,
} from "../../model/ids.js";
import type { AgentLastTurn } from "../../model/agentReading.js";
import type { AgentStatus } from "../../model/agentStatus.js";
import type { Agent } from "../../model/agent.js";
import { aWorkspaceId, anAgentId } from "../../model/ids.testKit.js";
import { itemAt, knownItem } from "../../model/github.testKit.js";
import {
	type GitHubItem,
	type GitHubItemId,
	type KnownItem,
	gitHubItemUrl,
	itemId,
} from "../../model/github.js";
import type { TaskAgentPlace, TaskAgent } from "../../model/taskAgents.js";
import type { BrowserAskOf } from "../browser/browserAgents.js";
import type { CredentialQuestion } from "../secrets/credentials.js";
import { recordTakes } from "../../model/taskPresence.js";
import { type AgentSaid, agentAs } from "../../model/agents.testKit.js";
import type { Escalations } from "./escalations.js";
import type { LinkedDue } from "./githubItems.js";
import { expect } from "vitest";
import type {
	PermissionAsk,
	QuestionAsk,
} from "../../model/conversationReadings.js";
import { DEFAULT_ORCHESTRATOR } from "../../model/config.testKit.js";
import type { OrchestratorConfig } from "../../model/configTables/orchestrator.js";
import { TaskStore } from "./taskStore.js";
import {
	keepPictures,
	pictureFolder,
	releaseFolders,
} from "./personPictures.js";
import { makeTempDir } from "../../model/temp.testKit.js";
import type { StartCommand } from "../cli/tell/call.js";
import type { MemberResume } from "./memberWords.js";
import type { Task } from "../../model/tasks.js";
import {
	isDraft,
	type Escalation,
	type EscalationState,
	escalationState,
} from "../../model/escalations.js";
import { withAdded } from "../../model/injectedTexts.js";
import { memoryText } from "../../model/leaderMemory.js";
import {
	OrchestratorService,
	type OrchestratorServicePorts,
} from "./orchestratorService.js";
import { serviceWith } from "./servicePorts.testKit.js";
import type { OwnFailure } from "./ownFailures.js";
import { RETRY_AFTER_MS } from "../../model/failedAct.js";
import {
	OBSERVED_KINDS,
	ROW_RULES,
	rowsOf,
	type Row,
} from "../../model/row.js";
import { troubleOpen, type Trouble } from "../../model/troubles.js";
import { ConversationFake } from "./conversationFake.testKit.js";
import { THIS_MACHINE } from "../../model/machineId.js";

/** The member a question is raised for when the test names none. */
function lastActive(agents: readonly TaskAgent[]): AgentId | undefined {
	const at = (one: TaskAgent) =>
		Math.max(one.boundAt, one.seenAt ?? 0, one.stoppedAt ?? 0);
	return agents.toSorted((a, b) => at(a) - at(b)).at(-1)?.agentId;
}

/**
 * What the lane lists were, as acme/7's workflow (the board these tests'
 * items are on): a blocked lane is a `waiting` state, a quiet one `paused`,
 * any other lane `active` (docs/orchestrator.md, "Workflows").
 */
export const laneWorkflows = (
	blocked: readonly string[],
	quiet: readonly string[],
) => ({
	"acme/7": [
		...blocked.map((lane) => ({
			name: `blocked ${lane}`,
			work: "waiting" as const,
			when: [
				{ fact: "issue.state" as const, equals: "open" },
				{ fact: "issue.lane" as const, equals: lane },
			],
		})),
		...quiet.map((lane) => ({
			name: `parked ${lane}`,
			work: "paused" as const,
			when: [
				{ fact: "issue.state" as const, equals: "open" },
				{ fact: "issue.lane" as const, equals: lane },
			],
		})),
		{ name: "work", work: "active" as const, when: [] },
	],
});

/**
 * What an assignment means, said by a workflow: an open Issue not assigned
 * to the viewer waits, nobody nudged, in a paused state named for it. Nothing built in reads an assignee.
 */
export const THEIRS = {
	name: "担当が他の人",
	work: "paused" as const,
	when: [
		{ fact: "issue.state" as const, equals: "open" },
		{ fact: "issue.assigned_to_me" as const, equals: false },
	],
};

/** acme/7's workflow with `THEIRS`: any other Issue is worked on. */
export const assignmentWorkflows = {
	"acme/7": [THEIRS, { name: "work", work: "active" as const, when: [] }],
};

/** How the memory after a message starts, up to what differs with the list. */
const MEMORY_STARTS = withAdded("", memoryText([])).split(" (")[0]!;

/** A message to the main leader without the leader's memory DevHub puts after it. */
export const withoutMemory = (text: string): string =>
	text.split(MEMORY_STARTS)[0]!;

/**
 * An open Agent of a world, as the test says it (`AgentSaid`), with what
 * DevHub's browser and its secrets ask for it.
 */
interface WorldAgentSaid extends AgentSaid {
	readonly browserAsk?: Omit<BrowserAskOf, "workspaceId">;
	readonly credentialQuestions?: readonly CredentialAsked[];
}

/** One of the world's agents, which a test changes as its CLI would. */
export type WorldAgent = {
	-readonly [Name in keyof WorldAgentSaid]: WorldAgentSaid[Name];
};

/** To read or to change. */
export function agentIn(
	run: { readonly agents: readonly WorldAgent[] },
	id: AgentId,
): WorldAgent {
	const found = run.agents.find((one) => one.id === id);
	if (found === undefined) throw new Error(`no agent ${id} in this world`);
	return found;
}

/** Nobody has it open any more. */
export function closeIn(
	run: { readonly agents: WorldAgent[] },
	id: AgentId,
): void {
	run.agents.splice(run.agents.indexOf(agentIn(run, id)), 1);
}

/** An Agent opened at rest beside the world's own, a fork unless named otherwise. */
export const aWorldAgent = (
	id: AgentId,
	over: Partial<WorldAgent> = {},
): WorldAgent => ({
	id,
	name: "fork",
	workspaceId: aWorkspaceId("w"),
	status: "idle",
	close: "idle",
	presentation: "gui",
	...over,
});

export type CredentialAsked = Pick<
	CredentialQuestion,
	"id" | "title" | "what" | "since"
>;

/** Where every Agent here runs. */
export const HERE = { machine: THIS_MACHINE, folder: "/w" } as const;

/** `TaskStore.observe`, with every Agent open the ones it is given. */
export function observeAll(
	run: {
		readonly store: Pick<TaskStore, "observe">;
		readonly clock: HandClock;
	},
	live: readonly Agent[],
	place: TaskAgentPlace = HERE,
): void {
	run.store.observe(
		live,
		() => place,
		run.clock.now(),
		new Set(live.map((one) => one.id)),
	);
}

/**
 * As the first save after a restart of DevHub observes it: followed, a Claude
 * GUI agent.
 */
export function followed(
	agentId: AgentId,
	more: Partial<AgentSaid> = {},
): Agent {
	return agentAs({ named: false, ...more, id: agentId });
}

/** Its notices to the leader. */
export function noticesOf(
	run: { readonly store: TaskStore },
	id: TaskId,
): readonly Row[] {
	return rowsOf(run.store.rows(), id).filter(
		(one) => ROW_RULES[one.kind].first === "leader",
	);
}

/** If any. */
export function troubleFor(
	run: { readonly service: OrchestratorService },
	notice: Row,
): TroubleId | undefined {
	return run.service.troubles
		.all()
		.find((one) => troubleOpen(one) && sameCondition(one.condition, notice))
		?.id;
}

export function forMemberOf(
	run: { readonly store: TaskStore },
	id: TaskId,
): readonly Row[] {
	return rowsOf(run.store.rows(), id).filter(
		(one) => ROW_RULES[one.kind].first === "member",
	);
}

/**
 * Those observed on its cards (`OBSERVED_KINDS`), each as `<kind> <marks>`: the
 * no_progress row DevHub keeps beside them while the task does not move is not
 * what these tests look at.
 */
export function memberKeys(
	run: { readonly store: TaskStore },
	id: TaskId,
): string[] {
	return forMemberOf(run, id)
		.filter((one) => OBSERVED_KINDS.has(one.kind))
		.map(conditionSaid);
}

/**
 * By someone else (a real `comment` event for its task's member): its comments
 * read first as they are (a baseline, never news) when they were not read yet,
 * then one more.
 */
export function commentOn(
	run: {
		readonly invariant: { items: KnownItem[] | undefined };
		later: (ms: number) => void;
	},
	url: string,
): void {
	const set = (comments: KnownItem["comments"]) => {
		run.invariant.items = (run.invariant.items ?? []).map((one) =>
			gitHubItemUrl(one) === url ? { ...one, comments } : one,
		);
	};
	const before = run.invariant.items?.find((one) => gitHubItemUrl(one) === url)
		?.comments?.count;
	if (before === undefined) {
		set({ count: 0 });
		run.later(61_000);
	}
	const count = (before ?? 0) + 1;
	set({
		count,
		last: {
			url: `${url}#issuecomment-${String(count)}`,
			author: "carol",
			devhub: false,
			mine: false,
		},
	});
}

/** On a tracking task of its own (`Task.tracking`). */
export function onTracking(
	run: { readonly store: TaskStore },
	one: { readonly taskId: TaskId },
): boolean {
	return run.store.task(one.taskId)?.tracking === true;
}

/** As a restart of DevHub reads it: saved and read back. */
export function readBack(run: { readonly store: TaskStore }): TaskStore {
	return TaskStore.inMemory(reread(run.store.file));
}

/**
 * How the board files a task, from its state (`taskStateOf`): 回答待ち and
 * 待機 by name, the rest in progress.
 */
export function filed(service: OrchestratorService, id: TaskId): string {
	const kind = service.states.all().get(id)?.kind;
	return kind === "answer" || kind === "waiting"
		? kind
		: kind === undefined
			? "done"
			: "in_progress";
}

/** The controlling Issue a task links beside its pull requests. */
export const ISSUE1 = "https://github.com/acme/app/issues/1";

export const ORCH = anAgentId("0c0c0c0c-0000-4000-8000-000000000000");

export const WORKER = anAgentId("a1b2c3d4-0000-4000-8000-000000000000");

export const OTHER = anAgentId("e5f6a7b8-0000-4000-8000-000000000000");

export const ISSUE_URL = "https://github.com/acme/app/issues/123";

/**
 * Task `id` closed in the store itself: setup for a test about what follows
 * a completion (the plan, the loop), not about the evaluator.
 */
export function closeInStore(
	run: { readonly store: TaskStore; readonly service: OrchestratorService },
	id: TaskId,
	note = "済み",
): void {
	run.store.close(id, { what: "完了", note: note }, Date.now());
	run.service.observe();
}

/**
 * As DevHub attaches them when it reads them related to its Issue
 * (`TaskStore.syncPulls`).
 */
export function withPulls(
	run: { readonly store: TaskStore },
	task: Task,
	pulls: readonly string[],
): Task {
	return run.store.syncPulls(task.id, pulls.map(itemAt), task.updatedAt);
}

/**
 * The main leader's copy of the master's answer to escalation `id`: one
 * message, the summary with the words under it (`!12 (%3) にマスターが答えました。…`)
 * — not the answer's delivery.
 */
export function isLeaderCopy(
	each: { readonly text: string },
	id: number,
): boolean {
	return each.text.startsWith(`!${String(id)} (%`);
}

/** Those the main leader got: its copy aside. */
export function answerDeliveries(
	run: {
		readonly to: readonly {
			readonly agent: string;
			readonly text: string;
			readonly origin?: string;
			readonly pictures?: readonly string[];
		}[];
	},
	id: number,
) {
	return run.to.filter(
		(each) =>
			each.agent === ORCH &&
			each.text.startsWith(`!${String(id)} `) &&
			!isLeaderCopy(each, id),
	);
}

/** The open reports that a task stands still: whose, and at what. */
export function stalls(run: {
	readonly service: OrchestratorService;
}): (readonly [TaskId, string])[] {
	return run.service.troubles
		.all()
		.filter(troubleOpen)
		.flatMap((one) =>
			one.condition?.kind === "task_stalled" &&
			one.condition.subject.kind === "task"
				? [[one.condition.subject.id, marksText(one.condition)] as const]
				: [],
		);
}

/** The open ones (`causeOf`), and the tasks each stands on. */
export function causes(run: {
	readonly service: OrchestratorService;
}): (readonly [string, readonly TaskId[]])[] {
	return run.service.troubles
		.all()
		.filter(troubleOpen)
		.flatMap((one) =>
			one.condition?.kind === "shared_cause"
				? [[marksText(one.condition), one.taskIds ?? []] as const]
				: [],
		);
}

/** Each act that failed for task `id`, and how often in a row. */
export function failures(
	run: { readonly store: TaskStore },
	id: TaskId,
): (readonly [string, number])[] {
	return (run.store.task(id)?.failedActs ?? []).map(
		(one) => [one.act, one.tries] as const,
	);
}

/** Time passed to each of the next `times` tries of an act that failed `tried` times in a row. */
export async function retries(
	run: { readonly later: (ms: number) => void },
	tried: number,
	times: number,
): Promise<void> {
	for (let n = tried; n < tried + times; n += 1) {
		run.later(RETRY_AFTER_MS[Math.min(n, RETRY_AFTER_MS.length) - 1]!);
		await nextMoment();
		await nextMoment();
	}
}

/**
 * A service, its live agents (idle),
 * and what the invariant reads: the board's Issues and each agent's flag.
 */
export function world(
	options: {
		/** Absent: none. */
		personSaid?: string;
		prompt?: string;
		items?: KnownItem[];
		managed?: boolean;
		/** WORKER as the first reading finds it (a restart restoring it). */
		worker?: {
			status: AgentStatus;
			presentation?: "gui" | "tui";
			turnFor?: "upkeep";
			sending?: boolean;
			silentSince?: number;
			question?: QuestionAsk;
			permission?: PermissionAsk;
			managed?: boolean;
			sessionId?: SessionId;
		};
		/** Absent: read. */
		sessionsRead?: () => boolean;
		/** Absent: none. */
		startsAwaitingTrust?: OrchestratorServicePorts["startsAwaitingTrust"];
		/** The orchestrator's context; absent: unknown. */
		context?: ModelContext;
		/** The store it starts on (a restart); absent: a new one. */
		store?: TaskStore;
		/** The leader not listed yet (a restart before it is up); absent: listed. */
		leaderUnlisted?: boolean;
		/** `[orchestrator.auto_off]`; absent: disabled, so no test meets the night. */
		autoOff?: OrchestratorConfig["auto_off"];
		/** Absent: 1_000_000. */
		start?: number;
		/** Absent: full (a launch starts off). */
		mode?: "full" | "saving" | "off";
		/** The `quick_text` pick of an answer's related escalations. */
		related?: ConstructorParameters<
			typeof OrchestratorService
		>[0]["relatedEscalations"];
		/** Absent: the default. */
		maxRunning?: number;
		/**
		 * Questions name their contact agent as the CLI requires; absent, a
		 * question raised without one takes the task's latest (the tests
		 * below were written before there was one).
		 */
		strictContact?: boolean;
		/**
		 * A raise stays the task's draft until a pass shows it, as in the
		 * app. Absent: each `raise` is followed by one pass (`observe`), and
		 * one still a draft after it throws (the tests below were written
		 * when a raise was shown at once: their raiser and member stopped).
		 */
		drafts?: boolean;
		/** Absent: none. */
		readCard?: (url: string) => Promise<unknown>;
		/** A fake GitHub; absent: never written. */
		writeBlockedBy?: ConstructorParameters<
			typeof OrchestratorService
		>[0]["writeBlockedBy"];
		/** Absent: they are read. */
		blockedByProblem?: () => string | undefined;
		/** Lanes of acme/7 read as a `waiting` workflow state (`laneWorkflows`); absent: none. */
		blockingLanes?: string[];
		/** As `blockingLanes`, a `paused` state. */
		quietLanes?: string[];
		/** Absent: none. */
		branchHeads?: ConstructorParameters<
			typeof OrchestratorService
		>[0]["branchHeads"];
		/** Absent: none. */
		runStart?: (taskId: TaskId, start: StartCommand) => Promise<string>;
		/** Absent: none. */
		resumeMember?: (resume: MemberResume) => Promise<AgentId>;
		/** Absent: every type. */
		events?: string[];
		/** `fork_deliveries` on; absent: off, the router takes every delivery. */
		forks?: ConstructorParameters<typeof OrchestratorService>[0]["forks"];
		/** Absent: none. */
		finishTaskWork?: ConstructorParameters<
			typeof OrchestratorService
		>[0]["finishTaskWork"];
		/** Absent: none. */
		taskWorktrees?: ConstructorParameters<
			typeof OrchestratorService
		>[0]["taskWorktrees"];
		/** Absent: nothing is left. */
		readLeftovers?: ConstructorParameters<
			typeof OrchestratorService
		>[0]["readLeftovers"];
		/** Absent: none. */
		purposes?: OrchestratorConfig["purposes"];
		/** Absent: not known. */
		version?: () => string | undefined;
		/** Absent: none. */
		summarize?: (prompt: string) => Promise<string>;
		/** Absent: none. */
		screener?: (prompt: string) => Promise<string | undefined>;
		/** Absent: not read. */
		activity?: (agentId: AgentId) => string | undefined;
		workflows?: OrchestratorConfig["github"]["workflows"];
		changeWorkflowPlacement?: ConstructorParameters<
			typeof OrchestratorService
		>[0]["changeWorkflowPlacement"];
		/**
		 * When a send to `agent` is taken (`deliver`'s promise, as the
		 * agents' round settles it); absent: at once (in a microtask).
		 */
		taken?: (agent: string) => Promise<boolean | "withdrawn"> | undefined;
		/**
		 * The agents' conversations it starts on (a restart of DevHub: the
		 * CLIs went on); absent: none yet.
		 */
		conversations?: Map<string, ConversationFake>;
		/** Besides, as the app gives them. */
		ports?: Partial<Omit<OrchestratorServicePorts, "agent" | "agents">>;
	} = {},
) {
	const clock = new HandClock(options.start ?? 1_000_000);
	const sent: string[] = [];
	const conversations =
		options.conversations ?? new Map<string, ConversationFake>();
	const conversation = (id: AgentId): ConversationFake => {
		const known = conversations.get(id);
		if (known !== undefined) return known;
		const fresh = new ConversationFake(id);
		conversations.set(id, fresh);
		return fresh;
	};
	/** When each send was written (its id's), for the router's silent clock. */
	const writtenAt = new Map<string, number>();
	const logs: string[] = [];
	/** On the アプリ内通知 now, by key. */
	const notices = new Map<string, OwnFailure>();
	/** Each message with who it went to (and the person's pictures with it). */
	const to: {
		agent: string;
		text: string;
		pictures?: readonly string[];
		origin?: string;
	}[] = [];
	const devhubRoot = makeTempDir("devhub-pictures-");
	const agents: WorldAgent[] = (
		options.leaderUnlisted === true ? [WORKER, OTHER] : [ORCH, WORKER, OTHER]
	).map((id) => ({
		id,
		name: id === ORCH ? "orchestrator" : `agent ${id.slice(0, 2)}`,
		workspaceId: aWorkspaceId("w"),
		status: "idle",
		close: "idle",
		presentation: "gui",
		...(id === WORKER ? options.worker : {}),
		...(id === ORCH && options.context !== undefined
			? { modelContext: options.context }
			: {}),
	}));
	const invariant = {
		items: options.items as KnownItem[] | undefined,
		managed: new Set<string>(options.managed === true ? [WORKER] : []),
		/** Each Workspace's, as the Sidebar reads it. */
		pulls: new Map<string, KnownItem>(),
		due: undefined as LinkedDue | undefined,
		cards: [] as KnownItem[],
		/** By key: a `readCard` that worked, or what the test says a pass read. */
		readAt: new Map<string, number>(),
		renamed: new Map<GitHubItemId, GitHubItem>(),
	};
	const store = options.store ?? TaskStore.inMemory();
	/**
	 * Whether `one` is under the orchestrator's management where the test does
	 * not say: the leader, one the test put there, and one an open task's
	 * record takes (`OrchestratorFeed.adoptTaskAgents`).
	 */
	const managed = (one: WorldAgent): boolean =>
		one.id === ORCH ||
		invariant.managed.has(one.id) ||
		store
			.tasks()
			.some((task) =>
				task.agents.some(
					(record) =>
						recordTakes(record, { id: one.id, session: one.sessionId }, (id) =>
							agents.some((other) => other.id === id),
						) !== undefined,
				),
			);
	const answering = new Set<EscalationId>();
	const service = serviceWith(clock, {
		answering: () => answering,
		sessionsRead: options.sessionsRead,
		startsAwaitingTrust: options.startsAwaitingTrust,
		writeBlockedBy: options.writeBlockedBy,
		blockedByProblem: options.blockedByProblem,
		relatedEscalations: options.related,
		forks: options.forks,
		devhubVersion: options.version,
		summarize: options.summarize,
		screener: options.screener,
		activity: options.activity,
		changeWorkflowPlacement: options.changeWorkflowPlacement,
		finishTaskWork: options.finishTaskWork,
		taskWorktrees: options.taskWorktrees,
		readLeftovers: options.readLeftovers,
		runStart: options.runStart,
		resumeMember: options.resumeMember,
		branchHeads: options.branchHeads,
		store,
		agents: () => agents.map((one) => ({ managed: managed(one), ...one })),
		agent: (id) => {
			const one = agents.find((each) => each.id === id);
			return one && { managed: managed(one), ...one };
		},
		workspacePull: (id) => invariant.pulls.get(id),
		browserAsk: (id) => {
			const ask = agents.find((one) => one.id === id)?.browserAsk;
			return ask && { ...ask, workspaceId: aWorkspaceId("w") };
		},
		credentialQuestions: (id) =>
			(agents.find((one) => one.id === id)?.credentialQuestions ?? []).map(
				(asked) => ({ ...asked, card: { agentId: id } }) as CredentialQuestion,
			),
		settings: () => ({
			...DEFAULT_ORCHESTRATOR,
			events: options.events ?? ["*"],
			fork_deliveries: options.forks !== undefined,
			event_prompt: options.prompt ?? "{EVENT}",
			auto_off: options.autoOff ?? DEFAULT_ORCHESTRATOR.auto_off,
			...(options.purposes === undefined ? {} : { purposes: options.purposes }),
			...(options.maxRunning === undefined
				? {}
				: { max_running: options.maxRunning }),
			github: {
				...DEFAULT_ORCHESTRATOR.github,
				...(options.workflows === undefined
					? options.blockingLanes === undefined &&
						options.quietLanes === undefined
						? {}
						: {
								projects: ["acme/7"],
								workflows: laneWorkflows(
									options.blockingLanes ?? [],
									options.quietLanes ?? [],
								),
							}
					: { projects: ["acme/7"], workflows: options.workflows }),
			},
		}),
		readCard: async (item) => {
			const read = await options.readCard?.(gitHubItemUrl(item));
			invariant.readAt.set(itemId(item), clock.now());
			return read;
		},
		deliver: (agentId, { text, pictures, origin }, noLonger) => {
			to.push({
				agent: agentId,
				text,
				...(pictures === undefined || pictures.length === 0
					? {}
					: { pictures }),
				...(origin === undefined ? {} : { origin }),
			});
			sent.push(text);
			// Written once the agent took it, at the receipt its facts reach
			// on a later reading (`facts`); one it refused never reached the
			// CLI.
			const write = (): WordsOutcome => {
				writtenAt.set(conversation(agentId).write(text), clock.now());
				return {
					kind: "written",
					written: conversation(agentId).written.length,
				};
			};
			const took = options.taken?.(agentId);
			if (took === undefined) {
				const receipt = write();
				// The router's words taken at once, at their receipt (its turn
				// is read off its facts, `ForkPool`); a member's a moment later.
				return agentId === ORCH ? receipt : Promise.resolve(receipt);
			}
			const takenBack = new Promise<"withdrawn">((settle) => {
				noLonger?.addEventListener("abort", () => settle("withdrawn"));
			});
			return Promise.race([took, takenBack]).then((ok) =>
				ok === true ? write() : { kind: ok === false ? "failed" : "withdrawn" },
			);
		},
		keepPictures: (subject, prefix, pictures) =>
			keepPictures(pictureFolder(devhubRoot, subject), prefix, pictures),
		releaseFolders: (held) => {
			releaseFolders(devhubRoot, held);
		},
		report: (key: string, failure: OwnFailure) => {
			notices.set(key, failure);
		},
		resolve: (key: string) => {
			notices.delete(key);
		},
		log: (line: string) => {
			logs.push(line);
		},
		// Read at once: an agent no longer listed has none.
		lastWords: (agentId, told) =>
			agents.some((one) => one.id === agentId)
				? lastWordsOf(conversation(agentId).wordsAfter(told))
				: { kind: "gone" },
		// Its CLI ends the turn at its next checkpoint, a moment later.
		interruptTurn: async (agentId) => {
			await Promise.resolve();
			status(agentId, "idle");
		},
		publish: () => undefined,
		personMessage: () => Promise.resolve(options.personSaid),
		cardReadAt: (key) => invariant.readAt.get(key),
		invariant: () => ({
			...(invariant.due === undefined ? {} : { due: invariant.due }),
			items: invariant.items,
			cards: invariant.cards,
			renamed: invariant.renamed,
		}),
		mode: options.mode ?? "full",
		...options.ports,
	});

	if (options.strictContact !== true) {
		const raise = service.escalations.raise.bind(service.escalations);
		service.escalations.raise = (request) => {
			const latest = lastActive(store.task(request.taskId!)?.agents ?? []);
			return raise({
				...request,
				...(request.agentId === undefined && latest !== undefined
					? { agentId: latest }
					: {}),
			});
		};
	}
	/** A raise left the task's draft, whatever `drafts` says. */
	const raiseDraft = service.escalations.raise.bind(service.escalations);
	/** A member's turn runs (`inTurn`): what it raises is a draft until it stops. */
	let turn = false;
	if (options.drafts !== true) {
		const raise = raiseDraft;
		service.escalations.raise = (request) => {
			const made = raise(request);
			if (turn) return made;
			service.observe();
			const shown = service.escalations.byId(made.id) ?? made;
			if (isDraft(shown))
				throw new Error(
					`!${String(made.number)} is still a draft after a pass: its raiser or its task's member is not stopped, or the task shows another`,
				);
			return shown;
		};
	}
	// Let each test set up its tasks before the first GitHub observation.
	invariant.items = undefined;
	service.leaderTurns.assign(ORCH);
	service.observe();
	invariant.items = options.items as KnownItem[] | undefined;
	sent.length = 0;
	/**
	 * A round of the agents reads each one's conversation: its `written`,
	 * with the status the same reading has (`AgentInjection.written`). The
	 * facts reach a write only on a reading after it, never in the call
	 * that wrote it.
	 */
	const facts = () => {
		for (const agent of agents as {
			id: string;
			written?: number;
			sending?: boolean;
			silentSince?: number;
		}[]) {
			const known = conversations.get(agent.id);
			if (known === undefined) continue;
			agent.written = known.written.length;
			// The router's words untaken read as sending, silent since the
			// oldest was written (`AgentInjection.coming`, `silentSince`):
			// its turns are read off them. A member's are the tests' to set.
			if (agent.id !== ORCH) continue;
			const { sending } = known.transcript;
			if (sending.length > 0) {
				agent.sending = true;
				agent.silentSince = Math.min(
					...sending.map(({ id }) => writtenAt.get(id) ?? clock.now()),
				);
			} else {
				delete agent.sending;
				delete agent.silentSince;
			}
		}
	};
	/** What one round of the agents reads of `id`, and its conversation with it; nothing observed. */
	const setStatus = (id: AgentId, to: AgentStatus, maintenance = false) => {
		const agent = agents.find((one) => one.id === id) as {
			status: AgentStatus;
			turnFor?: "upkeep";
			lastTurn?: AgentLastTurn;
		};
		// A turn that ends is the conversation's last turn: completed, or
		// failed into an error (`AgentRoundReading.lastTurn`).
		if (agent.status === "working" && to !== "working")
			agent.lastTurn = { outcome: to === "error" ? "failed" : "completed" };
		agent.status = to;
		if (maintenance) agent.turnFor = "upkeep";
		else delete agent.turnFor;
		conversation(id).status(to, maintenance);
		facts();
	};
	const status = (id: AgentId, to: AgentStatus, maintenance = false) => {
		setStatus(id, to, maintenance);
		clock.advance(1_000);
		service.observe();
	};
	/**
	 * The router's CLI takes what it was written and ends its turn on it:
	 * the turns it carries are over, and the rows they say counted.
	 */
	const routerDone = () => {
		status(ORCH, "working");
		status(ORCH, "idle");
	};
	/** `id`'s CLI started again: what was written to it and not answered is dropped. */
	const restartCli = (id: AgentId) => {
		conversation(id).drop("cli_gone");
	};
	const conserved = () => {
		for (const one of conversations.values())
			expect(one.conserved(), one.agentId).toEqual([]);
	};
	/** Time passes, the agents' rounds with it, and a pass. */
	const later = (ms: number) => {
		if (ms > 0) facts();
		clock.advance(ms);
		service.observe();
		conserved();
	};
	/** The machine slept: `HandClock.leap`, and a pass. */
	const slept = (ms: number) => {
		clock.leap(ms);
		facts();
		service.observe();
		conserved();
	};
	const pass = (ms: number) => {
		clock.advance(ms);
	};
	const of = (type: string) =>
		service.events.recent(200).filter((entry) => entry.event.type === type);
	/**
	 * A member acts as a real one does, inside a turn: what DevHub sent it
	 * (the nag at its bind) taken and read back, `act` done while its turn
	 * runs (what it raises a draft, `turn`), and the turn over. A member is
	 * never idle and raising while DevHub's words to it are on their way
	 * (`Members.memberBusy`).
	 */
	const inTurn = async <T>(act: () => T | Promise<T>, member = WORKER) => {
		await loopTurn();
		status(member, "working");
		turn = true;
		try {
			return await act();
		} finally {
			turn = false;
			status(member, "idle");
		}
	};
	/** Shown once the member stopped. */
	const raiseInTurn = async (request: Parameters<Escalations["raise"]>[0]) => {
		const agentId =
			request.agentId ?? lastActive(store.task(request.taskId!)?.agents ?? []);
		if (agentId === undefined)
			throw new Error("raiseInTurn: no member to raise");
		const made = await inTurn(
			() => raiseDraft({ ...request, agentId }),
			agentId,
		);
		const shown = service.escalations.byId(made.id) ?? made;
		if (isDraft(shown))
			throw new Error(
				`!${String(made.number)} is still a draft once its raiser stopped`,
			);
		return shown;
	};
	/**
	 * Shown once what DevHub sent the task's member before it (the nag at its
	 * bind) is taken and its turn on it over: a draft waits while a member's run
	 * is on its way (`Members.memberBusy`). At once when nothing is.
	 */
	const raiseShown = async (request: Parameters<Escalations["raise"]>[0]) => {
		const made = raiseDraft(request);
		if (!isDraft(service.escalations.byId(made.id) ?? made)) {
			service.observe();
			return service.escalations.byId(made.id) ?? made;
		}
		service.observe();
		if (isDraft(service.escalations.byId(made.id) ?? made)) {
			await loopTurn();
			const member = lastActive(store.task(request.taskId!)?.agents ?? []);
			if (member === undefined) throw new Error("raiseShown: no member");
			status(member, "working");
			status(member, "idle");
		}
		const shown = service.escalations.byId(made.id) ?? made;
		if (isDraft(shown))
			throw new Error(
				`!${String(made.number)} is still a draft once its member's turn on DevHub's words is over`,
			);
		return shown;
	};
	return {
		service,
		answering,
		store,
		notices,
		sent,
		to,
		clock,
		raiseDraft,
		raiseInTurn,
		raiseShown,
		inTurn,
		status,
		setStatus,
		routerDone,
		restartCli,
		conversation,
		conversations,
		later,
		slept,
		pass,
		of,
		invariant,
		agents,
		logs,
		devhubRoot,
	};
}

export function issue(overrides: Partial<KnownItem> = {}): KnownItem {
	return issueAt(ISSUE_URL, overrides);
}

/** The Issue at `url`, the person's own and on a Project: one of the population unless `overrides` say. */
export function issueAt(
	url: string,
	overrides: Partial<KnownItem> = {},
): KnownItem {
	return knownItem(url, {
		title: "API整理",
		assignedToMe: true,
		boards: [{ ref: "acme/7", lane: "Todo" }],
		...overrides,
	});
}

/** acme/app#9, an Issue read as assigned to someone else (carol): a fair wait. */
export const ISSUE_9_ELSEWHERE: KnownItem = knownItem(
	"https://github.com/acme/app/issues/9",
	{ title: "upstream", assignedToMe: false, assignees: ["carol"] },
);

export function taskWithMember(
	run: { readonly service: OrchestratorService },
	fields: Parameters<OrchestratorService["tasks"]["newTask"]>[0],
	member: AgentId = WORKER,
): Task {
	const task = run.service.tasks.newTask(fields);
	run.service.tasks.bindTask(task.id, member);
	return task;
}

/** What was sent to `agent` holding `words`, oldest first. */
export const toldTo = (
	run: Pick<ReturnType<typeof world>, "to">,
	agentId: AgentId,
	words = "",
): ReturnType<typeof world>["to"] =>
	run.to.filter((one) => one.agent === agentId && one.text.includes(words));

/** The leader's lines about a member's question (`member.question`). */
export const questionLines = (
	run: Pick<ReturnType<typeof world>, "sent">,
): readonly string[] =>
	run.sent.filter((one) => one.includes("[member.question]"));

/** As the leader raises one. */
export const aRaise = (
	taskId: TaskId,
	over: Partial<Parameters<Escalations["raise"]>[0]> = {},
): Parameters<Escalations["raise"]>[0] => ({
	origin: "leader",
	kind: "question",
	recommendation: REC,
	taskId,
	title: "本番DB",
	markdown: BODY,
	...over,
});

/** As its member WORKER raises one. */
export const aMemberRaise = (
	taskId: TaskId,
	over: Partial<Parameters<Escalations["raise"]>[0]> = {},
): Parameters<Escalations["raise"]>[0] => ({
	origin: "member",
	agentId: WORKER,
	kind: "question",
	taskId,
	title: "本番DB",
	markdown: BODY,
	...over,
});

/** A member's report of a trouble (WORKER's, it blocking). */
export const aReport = (
	taskId: TaskId,
	over: Partial<
		Parameters<OrchestratorService["troubles"]["fileTrouble"]>[0]
	> = {},
): Parameters<OrchestratorService["troubles"]["fileTrouble"]>[0] => ({
	taskId,
	blocking: true,
	title: "worktree を作れない",
	markdown: "壊れた",
	origin: "member",
	raisedBy: WORKER,
	...over,
});

/** What "yes" does: a recommendation that touches nothing else. */
export const REC = { text: "推奨どおりに進める", reversible: true } as const;

export const BODY =
	"## 決めてほしいこと\nどうするか\n\n## マスターに聞く理由\n本番の挙動が変わり、取り消せない";

/** A review's body: it shows its evidence. */
export const REVIEW_BODY = `${BODY}\n\n## 実行結果\n12 passed`;

export const H = 3_600_000;

export const MIN = 60_000;

export const troubles = (run: ReturnType<typeof world>) =>
	escalationsShown(run.service).filter((one) => one.origin === "devhub");

// The service waits on promises only, never on a timer: one turn of the
// event loop lets them all through, without a 0 ms timer's millisecond.
/** A world whose fork handlers start at once and end when told. */
export const forkWorld = (options: Parameters<typeof world>[0] = {}) => {
	const started: AgentId[] = [];
	/** By the fork's id. */
	const firsts = new Map<string, string>();
	const ends = new Map<string, (summary: string) => void>();
	/**
	 * Forks started by the world's first pass, before `world` returns (a
	 * store with an answer due again): open once it has.
	 */
	const early: WorldAgent[] = [];
	const fork = (id: AgentId, now: number): WorldAgent => ({
		id,
		name: "fork",
		workspaceId: aWorkspaceId("w"),
		status: "idle",
		close: "idle",
		presentation: "gui",
		// In at once: the forks after it need not wait for it (`ForkPool`, one
		// first).
		cacheWrittenAt: now,
	});
	const made: { run?: ReturnType<typeof world> } = {};
	const run: ReturnType<typeof world> = world({
		...options,
		forks: {
			problem: () => undefined,
			start: (request) => {
				const id = anAgentId(`f${String(started.length)}${"0".repeat(30)}`);
				started.push(id);
				firsts.set(id, request.text);
				if (made.run === undefined) early.push(fork(id, 0));
				else made.run.agents.push(fork(id, made.run.clock.now()));
				return Promise.resolve(id);
			},
			finished: (id) =>
				new Promise((resolve) => {
					ends.set(id, (summary: string) => {
						resolve({ over: true, text: summary });
					});
				}),
			close: () => undefined,
		},
	});
	made.run = run;
	run.agents.push(
		...early.map((one) => ({ ...one, cacheWrittenAt: run.clock.now() })),
	);
	return { run, started, ends, firsts };
};

/** Nothing moved since its turn: what DevHub told WORKER of it. */
export const nags = (run: ReturnType<typeof world>) =>
	run.to.filter(
		(one) =>
			one.agent === WORKER &&
			/^システム: %\d+: 作業が止まっています/u.test(one.text),
	);

export const asks = (run: ReturnType<typeof world>, task: number) =>
	run.sent.filter((one) => one.startsWith(`[task.notice] %${String(task)}`));

export function startFailedOf(
	run: Pick<ReturnType<typeof world>, "store">,
	id: TaskId,
): Row | undefined {
	return run.store
		.rows()
		.find((one) => one.kind === "start_failed" && isTask(one.subject, id));
}

/** As the leader types it. */
export const newAgent = (task: TaskNumber): StartCommand => ({
	command: {
		verb: "agent-new",
		workspace: "w",
		profile: "claude",
		managed: true,
		task,
	},
	asker: "leader",
});

/** None stood for it yet. */
export function raisedNow(raised: RaisedByDevhub): Trouble {
	if (raised.kind !== "raised") throw new Error(`not raised: ${raised.kind}`);
	return raised.trouble;
}

/** A task to put its Issue's API in order, linked to that Issue. */
export const issueTask = (
	run: { readonly service: Pick<OrchestratorService, "tasks"> },
	link: string = ISSUE_URL,
): Task => run.service.tasks.newTask({ title: "API整理", issue: itemAt(link) });

export const stateOf = (
	run: { readonly service: Pick<OrchestratorService, "escalations"> },
	one: Pick<Escalation, "id">,
): EscalationState => {
	const now = run.service.escalations.byId(one.id);
	if (now === undefined) throw new Error(`no escalation ${one.id}`);
	return escalationState(now);
};

/** At work: named, its first session `s-1`. */
export const observeWorker = (run: Parameters<typeof observeAll>[0]): void =>
	observeAll(run, [
		followed(WORKER, {
			name: "worker",
			named: true,
			sessionId: sessionId("s-1"),
		}),
	]);

/** At rest: it takes what it is sent at once. */
export const theOrchestrator = (
	id: AgentId = ORCH,
	over: Partial<WorldAgent> = {},
): WorldAgent => aWorldAgent(id, { name: "orchestrator", ...over });

/** Seen from its beginning to its end. */
export async function aTurnOf(
	run: Pick<ReturnType<typeof world>, "status">,
	agentId: AgentId,
): Promise<void> {
	run.status(agentId, "working");
	await nextMoment();
	run.status(agentId, "idle");
	await nextMoment();
}

const lastWordsOf = (turn: TurnWords | undefined): LastWords =>
	turn === undefined ? { kind: "not_found" } : { kind: "turn", turn };

/** The report a `task done` put before the person. */
export function declaredOf(done: TaskDone): Escalation {
	if (done.kind !== "declared") throw new Error(`it was ${done.kind}`);
	return done.escalation;
}
