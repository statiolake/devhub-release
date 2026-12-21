import { ResumeRefused, obstacleSaid } from "../../../model/resumeObstacle.js";
import { maskedData, Redactions } from "../../../model/redactions.js";
import { type TerminalAccess } from "../../../model/terminalModes.js";
import type { CheckoutAnswer } from "../../shell/git.js";
import { injected } from "../../../model/injectedTexts.js";
import { GRANT_HEAD } from "../../../model/orchestratorPermissions.js";
import type { SettingsProblem } from "../../../model/settingsProblems.js";
import type { TreeRules } from "../../../model/workspaceSettings.js";
import {
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { answerAbout, answeredNext } from "../../orchestrator/events.js";
import type { StartCommand } from "../../../model/tasks.js";
import type { SessionContext } from "../../orchestrator/sessionContext.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { secretRef, type DevhubRef } from "../../../model/secretRef.js";
import { resetLifecycleForTests, shutdown } from "../../shell/lifecycle.js";
import { VERB_CARDS, type CardedVerb } from "../../../model/ruleCards.js";
import { COMMANDS } from "../../../model/commands.js";
import { parseControlRequest } from "../protocol.js";
import { parseTellArguments, TELL_USAGE } from "./command.js";
import { GroupService } from "../../group/groupService.js";
import { groupsInMemory } from "../../group/groupStore.js";
import { EMPTY_TRANSCRIPT } from "../../../model/conversation.js";
import type { DeliveryResult } from "../../agent/injection.js";
import { tellFromWords } from "./request.js";
import { LoginBook } from "../../secrets/logins.js";
import type {
	EscalationWire,
	OrchestratorBoardWire,
} from "../../../ipc/contract.js";
import type { TellCommand } from "./command.js";
import type {
	EntryId,
	PendingRequest,
	Question,
	RequestAnswer,
	RequestId,
	TranscriptEntry,
	Usage,
} from "../../../model/conversation.js";
import {
	answeredBy,
	callerKey,
	escalationRequest,
	callerFromOrigin,
	paneCaller,
	tellCaller,
	questionAnswer,
	tellReview,
	TellMemory,
	TellService,
	type TellCloseAnswers,
	type TellClosed,
	type TellNewEscalation,
	type IssueAssignRequest,
	type TellCaller,
	type TellAgent,
	type TellConversation,
	type TellGroupPorts,
	type TellPorts,
	type TellPastSession,
	type TellSwitchedProfile,
	type TellIssueAction,
	type TellProfile,
	type TellStopped,
	type TellWorkspace,
	type WorkspaceOpener,
} from "./service.js";
import type { PaneCaller } from "../../pane/paneService.js";
import { isReadOnly } from "../../orchestrator/sessionContext.js";
import { TaskStore } from "../../orchestrator/taskStore.js";
import { taskStandings } from "../../../model/standing.js";
import type { StartModel } from "../../../model/agentModel.js";
import type { UsageReport } from "../../shell/usageLimits.js";
import type {
	TokenQueryWire,
	TokenReportWire,
} from "../../../ipc/tokenUsage.js";
import { fixtureReport } from "./tokensTestKit.js";
import {
	OrchestratorService,
	escalationWire,
	type OwnFailure,
} from "../../orchestrator/orchestratorService.js";
import type { ItemFacts } from "../../orchestrator/invariant.js";
import { TASK_CLOSED_NOTE } from "../../../model/escalations.js";
import {
	DEFAULT_ORCHESTRATOR,
	type OrchestratorConfig,
} from "../../../model/orchestratorSettings.js";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AttachmentFile } from "../../orchestrator/attachments.js";

import type { LiveTaskAgent } from "../../../model/tasks.js";
import type {
	AgentGoal,
	GoalControls,
	GoalRequest,
} from "../../../model/goal.js";
/** `observeWork`, with every Agent open the ones it is given. */
function observeAll(
	service: {
		observeWork(
			live: readonly LiveTaskAgent[],
			open: ReadonlySet<string>,
		): unknown;
	},
	live: readonly LiveTaskAgent[],
): void {
	service.observeWork(live, new Set(live.map((one) => one.agentId)));
}

/** A body that stands on its own as far as the command line checks. */
const BRIEF =
	"## 決めてほしいこと\n?\n\n## マスターに聞く理由\n本番のデータが変わり、取り消せない\n\n## 実行結果\nテストがすべて通った\n\n```mermaid\nflowchart LR\n  修正 --> テスト --> 通過\n```";

function agent(overrides: Partial<TellAgent> = {}): TellAgent {
	return {
		id: "aaaa1111-0000",
		name: "Claude 1",
		workspaceId: "w1",
		profileId: "claude",
		kind: "claude",
		presentation: "gui",
		status: "working",
		unread: undefined,
		activity: undefined,
		controlState: "running",
		failure: undefined,
		promptCache: undefined,
		meta: {},
		managed: false,
		...overrides,
	};
}

function workspace(overrides: Partial<TellWorkspace> = {}): TellWorkspace {
	return {
		id: "w1",
		name: "app",
		root: "/src/app",
		machine: "local",
		scratch: false,
		selected: true,
		branch: "12-fix",
		worktreeOf: undefined,
		repositoryUrl: undefined,
		issue: undefined,
		agents: [agent()],
		review: tellReview(undefined, undefined, undefined),
		...overrides,
	};
}

const question: PendingRequest = {
	id: "req-1" as RequestId,
	entry: undefined,
	subject: {
		kind: "question",
		questions: [
			{
				id: "Which database?",
				header: "Database",
				text: "Which database?",
				options: [
					{ label: "Postgres", description: "", preview: undefined },
					{ label: "SQLite", description: "small", preview: undefined },
				],
				multiSelect: false,
				allowsOther: true,
			},
		],
	},
	choices: [],
};

const permission: PendingRequest = {
	id: "req-2" as RequestId,
	entry: undefined,
	subject: {
		kind: "tool",
		tool: "Bash",
		title: "rm -rf build",
		input: {},
		reason: undefined,
	},
	choices: [{ id: "allow", label: "Allow", tone: "allow", takesText: false }],
};

class FakeConversation implements TellConversation {
	submitted: string[] = [];
	answered: { request: string; answer: RequestAnswer }[] = [];
	interrupted = 0;
	pending: PendingRequest[] = [question, permission];
	state = "running";
	log: TranscriptEntry[] = [
		{
			kind: "user",
			id: "e1" as EntryId,
			parent: null,
			text: "do it",
			images: [],
			origin: "person",
			rewindable: true,
		},
		{
			kind: "assistant",
			id: "e2" as EntryId,
			parent: null,
			blocks: [{ kind: "text", markdown: "On it." }],
			streaming: false,
		},
		{
			kind: "turn-end",
			id: "e3" as EntryId,
			outcome: "completed",
			detail: undefined,
			usage: undefined,
			durationMs: undefined,
			limit: undefined,
			answers: [],
		},
	];
	entries() {
		return this.log;
	}
	requests() {
		return this.pending;
	}
	turn() {
		return this.state;
	}
	broken: string | undefined = undefined;
	failure() {
		return this.broken;
	}
	reported: Usage | undefined = undefined;
	usage() {
		return this.reported;
	}
	submit(text: string) {
		this.submitted.push(text);
		return Promise.resolve();
	}
	interrupt() {
		this.interrupted += 1;
		return Promise.resolve();
	}
	answer(request: string, answer: RequestAnswer) {
		this.answered.push({ request, answer });
		return Promise.resolve();
	}
	controls: GoalControls | undefined = { pause: true, budget: true };
	goals() {
		return this.controls;
	}
	goalNow(): AgentGoal | undefined {
		return undefined;
	}
	asked: GoalRequest[] = [];
	goal(request: GoalRequest) {
		this.asked.push(request);
		return Promise.resolve();
	}
}

class FakePorts implements TellPorts {
	calls: string[] = [];
	/** Each Workspace's terminal access the person chose (`TerminalAccessStore`). */
	accesses = new Map<string, TerminalAccess>();
	terminalAccess = {
		access: (workspaceId: string): TerminalAccess =>
			this.accesses.get(workspaceId) ?? "text",
		set: (workspaceId: string, access: TerminalAccess) => {
			this.accesses.set(workspaceId, access);
		},
	};
	/** No groups unless a test gives some (the group tests use the real service). */
	group: TellGroupPorts = {
		ask: () => {
			throw new Error("you are not a member of a group");
		},
		sendRefusal: () => undefined,
		show: (workspaceId) => ({
			workspaceId,
			members: [],
			others: [],
			log: [],
			queue: [],
			held: [],
			left: 2,
			budget: 2,
			unread: false,
		}),
	};
	/** What each agent made was said to be for (`DEVHUB_CONTEXT`), in order. */
	contexts: (SessionContext | undefined)[] = [];
	queued: [string, string][] = [];
	conversations = new Map<string, FakeConversation>();
	spaces: TellWorkspace[] = [
		workspace(),
		workspace({
			id: "scratch-id",
			name: "Scratch",
			root: "/scratch/today",
			scratch: true,
			selected: false,
			branch: undefined,
			agents: [
				agent({
					id: "bbbb2222-0000",
					name: "Coordinator",
					workspaceId: "scratch-id",
				}),
				agent({
					id: "cccc3333-0000",
					name: "Shell",
					workspaceId: "scratch-id",
					kind: "shell",
					presentation: "tui",
					status: "idle",
				}),
			],
		}),
	];
	/** The clock the board reads; tests move it with `advance`. */
	clock = { now: 0 };
	/** What the orchestrator was sent, as `[agentId, text]`. */
	delivered: [string, string][] = [];
	/** What the board's header says of GitHub polling. */
	github: OrchestratorBoardWire["github"] = { state: "idle", boards: [] };
	/** What the invariant reads: the items GitHub gave, undefined until read. */
	items: ItemFacts[] | undefined = undefined;
	/** The cards read on demand (`onDemandItems`). */
	cards: ItemFacts[] = [];
	/** Whether the gate rule applies (a test of the rule sets it). */
	gateRuleOn = false;
	/** The on-demand read of one card (`readCards`); here: an open one. */
	readCard: (url: string) => Promise<unknown> = () => Promise.resolve();
	/** What a read of `url` leaves when the test's own read left nothing: an open card. */
	/** Off: a read leaves the card unread (a test of what is done unread). */
	readsOpen = true;
	private readOpen(url: string): void {
		const found =
			/^https:\/\/github\.com\/([^/]+\/[^/]+)\/(issues|pull)\/(\d+)/u.exec(url);
		if (found !== null)
			this.cards.push({
				item: {
					repo: found[1]!,
					number: Number(found[3]),
					title: `#${found[3]!}`,
					url,
				},
				kind: found[2] === "pull" ? "pr" : "issue",
				state: "open",
				assignedToMe: false,
				assignees: [],
				projects: [],
			});
	}
	/** `[orchestrator.github] workflows` (with acme/7 registered); absent: none. */
	workflows: OrchestratorConfig["github"]["workflows"] = undefined;
	/** The `[orchestrator] events` filter, when a test sets one. */
	events: readonly string[] | undefined = undefined;
	/** The service's store: setup that closes a task without the evaluator. */
	readonly store = TaskStore.inMemory();
	/** DevHub's own failures on the アプリ内通知, by key (`report` / `resolve`). */
	readonly notices = new Map<string, OwnFailure>();
	readonly service = new OrchestratorService({
		report: (key, failure) => {
			this.notices.set(key, failure);
		},
		resolve: (key) => {
			this.notices.delete(key);
		},
		invariant: () => ({
			items: this.items,
			cards: this.cards,
			agents: this.spaces.flatMap((space) =>
				space.agents.map((one) => ({
					id: one.id,
					name: one.name,
					ws: space.name,
					workspaceId: space.id,
					managed: one.managed,
					status: one.status,
					stopping: one.controlState !== "running",
					...(one.meta["issue"] === undefined
						? {}
						: { issue: one.meta["issue"] }),
				})),
			),
		}),
		store: this.store,
		agents: () =>
			this.spaces.flatMap((space) =>
				space.agents.map((one) => ({
					id: one.id,
					name: one.name,
					workspaceId: space.id,
					workspaceLabel: space.name,
					status: one.status,
					stopping: one.controlState !== "running",
					presentation: one.presentation,
					managed: one.managed,
					...(one.kind === undefined ? {} : { kind: one.kind }),
				})),
			),
		gateRule: () => this.gateRuleOn,
		readCard: async (url) => {
			await this.readCard(url);
			const known = [...this.cards, ...(this.items ?? [])].some(
				(one) => one.item.url === url,
			);
			if (!known && this.readsOpen) this.readOpen(url);
		},
		settings: () => ({
			...DEFAULT_ORCHESTRATOR,
			...(this.events === undefined ? {} : { events: this.events }),
			github: {
				...DEFAULT_ORCHESTRATOR.github,
				...(this.workflows === undefined
					? {}
					: { projects: ["acme/7"], workflows: this.workflows }),
			},
		}),
		startProblem: () => undefined,
		deliver: (agentId, text) => {
			this.delivered.push([agentId, text]);
			return {};
		},
		publish: () => undefined,
		github: () => this.github,
		now: () => this.clock.now,
		// Tests start on; a launch starts off (`mode.ts`).
		mode: "full",
	});
	focusedOrchestrator = false;
	/** What each raise and ask attached, as the ports were handed it. */
	readonly attached: (readonly AttachmentFile[])[] = [];
	readonly orchestrator: TellPorts["orchestrator"] = {
		board: () => this.service.wire(),
		tasks: () => this.service.taskWires(),
		gateMetHow: (id) => this.service.gateMetHow(id),
		closed: (kind, id) => this.service.closed(kind, id),
		newTask: (request, madeIn) =>
			this.service.taskWire(this.service.newTask(request, madeIn)),
		routerContext: () => this.service.routerContext(),
		editTask: (id, edit) =>
			this.service.taskWire(this.service.editTask(id, edit)),
		setDeadline: (id, at) =>
			this.service.taskWire(this.service.setDeadline(id, at)),
		editEdges: (change) => {
			this.service.editEdges(change);
		},
		newGate: (request) => this.service.gateWire(this.service.newGate(request)),
		readCards: (request) => this.service.readCards(request),
		passGate: (id, note) =>
			this.service.gateWire(this.service.passGate(id, note)),
		editGate: (id, edit) =>
			this.service.gateWire(this.service.editGate(id, edit)),
		removeGate: (id) => {
			this.service.removeGate(id);
		},
		placementProblem: (request) => this.service.placementProblem(request),
		setPriorityOrder: (order) => this.service.setPriorityOrder(order),
		instructMember: (task, text) => this.service.instructMember(task, text),
		taskHeldBy: (agentId) => this.service.taskHeldBy(agentId),
		waitGate: (id, note) =>
			this.service.gateWire(this.service.waitGate(id, note)),
		linkPull: (id, pull) =>
			this.service.taskWire(this.service.linkPull(id, pull)),
		unlinkPull: (id, pull) =>
			this.service.taskWire(this.service.unlinkPull(id, pull)),
		bindTask: (id, agentIds, role) =>
			this.service.taskWire(this.service.bindTask(id, agentIds, role)),
		succeedTaskAgent: (id, was, agentId) =>
			this.service.taskWire(this.service.succeedTaskAgent(id, was, agentId)),
		choosePrimary: (id, agentId) =>
			this.service.taskWire(this.service.choosePrimary(id, agentId)),
		unbindTask: (id, agentId) =>
			this.service.taskWire(this.service.unbindTask(id, agentId)),
		beginStart: (task) => this.service.beginStart(task),
		stopFork: (key) => this.service.stopFork(key),
		finishTask: async (id, report) => {
			this.attached.push(report.attachments ?? []);
			const { attachments: _attachments, ...rest } = report;
			void _attachments;
			const done = await this.service.finishTask(id, rest);
			return done.closed !== undefined
				? {
						closed: this.service.taskWire(done.closed),
						...(done.unconfirmed === undefined
							? {}
							: { unconfirmed: done.unconfirmed }),
					}
				: "already" in done
					? { already: done.already }
					: {
							escalation: escalationWire(done.escalation),
							...(done.note === undefined ? {} : { note: done.note }),
						};
		},
		dropTask: (id) => this.service.dropTask(id),
		cleanupTask: (id, discard) => this.service.cleanupTask(id, discard),
		pickAgent: (taskId, liveOnly) => this.service.pickAgent(taskId, liveOnly),
		sessionGone: (agentId, session) => {
			this.service.sessionGone(agentId, session);
		},
		folderGone: (agentId, folder, gone) => {
			this.service.folderGone(agentId, folder, gone);
		},
		resumeTarget: (text) => {
			const found = this.service.resumeTarget(text);
			return found === undefined
				? undefined
				: { ...found, task: this.service.taskWire(found.task) };
		},
		escalations: () => this.service.escalations().map(escalationWire),
		// The app's own mapping (`escalationRequest`), as `appController` raises.
		raise: (request) => {
			this.attached.push(request.attachments ?? []);
			return escalationWire(
				this.service.raise(escalationRequest(request, request.markdown)),
			);
		},
		tellLeader: (taskId, text) => {
			this.service.tellLeader(taskId, text);
		},
		raiseTrouble: (request) => this.service.raiseTrouble(request),
		separateTrouble: (id, moved) => this.service.separateTrouble(id, moved),
		resolveTrouble: (id, by, reason) =>
			this.service.resolveTrouble(id, by, reason),
		passTrouble: (id, by, reason) => this.service.passTrouble(id, by, reason),
		reviseTrouble: (id, change, by) =>
			this.service.reviseTrouble(id, change, by),
		editEscalation: (id, change) =>
			escalationWire(this.service.editEscalation(id, change)),
		withdraw: (id, note) => escalationWire(this.service.withdraw(id, note)),
		editMemory: (text, digest, by) => {
			this.service.editMemory(text, digest, by);
		},
		forwardQuestion: (agentId, request, note) =>
			this.service.forwardQuestion(agentId, request, note),
		reraiseEscalation: (id, raisedBy) =>
			escalationWire(this.service.reraiseEscalation(id, raisedBy)),
		screen: (id, verdict) => escalationWire(this.service.screen(id, verdict)),
		decoy: (name, role, values) => this.service.decoy(name, role, values),
		decoyCounts: () => this.service.decoyCounts,
		answerFor: async (id, markdown, by) => {
			const done = await this.service.answerFor(id, markdown, by);
			return {
				escalation: escalationWire(done.escalation),
				outcome: done.outcome.kind,
				...(done.outcome.kind === "stale"
					? { stale: done.outcome.reasons }
					: {}),
			};
		},
		acknowledge: (id) => {
			this.service.acknowledge(id);
		},
		planReview: () => ({}),
		configuredRoot: () => "/Users/me/orchestrator",
		start: (request) => {
			this.calls.push(`orchestrator-start ${request.root}`);
			this.service.assign("bbbb2222-0000", request.prompt);
			return Promise.resolve("bbbb2222-0000");
		},
		pause: () => {
			this.service.setMode("off");
		},
		resume: () => this.service.setMode("full"),
		mode: () => ({
			mode: this.service.mode,
			...(this.service.autoSaving === undefined
				? {}
				: { auto: this.service.autoSaving }),
		}),
		setMode: (mode) => this.service.setMode(mode),
		recheck: () => this.service.recheck(),
		events: (last) => this.service.eventLog(last),
		forks: () => this.service.forkList(),
		dropFork: (key, words) => {
			this.service.dropFork(key, words);
		},
		dropWaitingForks: () => this.service.dropWaitingForks(),
		emit: (type, text) => this.service.emit(type, text),
		timers: () => this.service.timers.list(),
		focus: () => {
			this.focusedOrchestrator = true;
			return Promise.resolve();
		},
		standing: (agentId) => this.service.standing(agentId),
		status: (target) => this.service.status(target),
		cardState: (url) => this.service.cardState(url),
	};
	constructor() {
		this.conversations.set("aaaa1111-0000", new FakeConversation());
	}
	workspaces() {
		return this.spaces;
	}
	/** What is on disk, for a devhub:file link: anything else is absent. */
	files = new Map<string, "file" | "directory">([
		["local:/src/app/src/main.ts", "file"],
		["local:/src/app/src", "directory"],
	]);
	fileKind(
		machine: string,
		path: string,
	): Promise<"file" | "directory" | "absent"> {
		return Promise.resolve(this.files.get(`${machine}:${path}`) ?? "absent");
	}
	/** Which agent runs which session. */
	running = new Map<string, string>([["sess-1234", "aaaa1111-0000"]]);
	sessionAgent(session: string) {
		return Promise.resolve(this.running.get(session));
	}
	profiles(): TellProfile[] {
		return [
			{
				id: "claude",
				name: "Claude",
				kind: "claude",
				presentation: "gui",
			},
			{
				id: "codex",
				name: "Codex",
				kind: "codex",
				presentation: "gui",
			},
			// A profile with no GUI: a custom command DevHub cannot read.
			{
				id: "cursor",
				name: "Cursor",
				kind: "custom",
				presentation: "tui",
			},
		];
	}
	missing = new Map<string, string>([
		["cursor", "DevHub could not find cursor-agent on this Mac."],
	]);
	profileProblem(profileId: string, workspaceId: string | undefined) {
		this.calls.push(`profile-problem ${profileId} ${workspaceId ?? "-"}`);
		return Promise.resolve(this.missing.get(profileId));
	}
	actions: TellIssueAction[] = [
		{
			id: "issue_assignment",
			label: "Work on the Issue",
			template: "このIssueを読み、実装をしてください。\n{{ISSUE_URL}}\n",
		},
		{
			id: "review",
			label: "Review it",
			template: "\nReview {{ISSUE_URL}} and leave comments.",
		},
	];
	issueActions() {
		return this.actions;
	}
	skill() {
		return {
			text: "---\nname: devhub\n---\n# /devhub\n",
			cli: "/x/bin/devhub",
		};
	}
	orchestratorSkill() {
		return {
			text: "---\nname: devhub-orchestrator\n---\n# /devhub-orchestrator\n",
			cli: "/x/bin/devhub",
			skillFile: "/x/orchestrator-skill/SKILL.md",
		};
	}
	configSkill() {
		return {
			text: "---\nname: devhub-config\n---\n# /devhub-config\n",
			cli: "/x/bin/devhub",
			skillFile: "/x/agent-skill/.claude/skills/devhub-config/SKILL.md",
		};
	}
	/** `settings check` without `--file`. */
	settingsPath = "/nonexistent/settings.toml";
	settingsFile() {
		return this.settingsPath;
	}
	/** `editor-settings.toml` beside it. */
	editorSettingsPath = "/nonexistent/editor-settings.toml";
	editorSettingsFile() {
		return this.editorSettingsPath;
	}
	/** What the merge holds a file to (`settings check`): none declared unless a test says. */
	rules: Omit<TreeRules, "trusted"> = { personOnly: [], declared: [] };
	settingsRules() {
		return this.rules;
	}
	/** `settings check --workspace`: what each Workspace's tree could not give. */
	treeProblems = new Map<string, readonly SettingsProblem[]>();
	workspaceSettingsProblems(workspace: string) {
		return Promise.resolve(this.treeProblems.get(workspace) ?? []);
	}
	resetAgentName(agentId: string) {
		this.calls.push(`reset-name ${agentId}`);
		return Promise.resolve();
	}
	manageAgent(agentId: string) {
		this.calls.push(`managed ${agentId} true`);
		this.spaces = this.spaces.map((space) => ({
			...space,
			agents: space.agents.map((one) =>
				one.id === agentId ? { ...one, managed: true } : one,
			),
		}));
		return Promise.resolve();
	}

	setAgentMeta(agentId: string, key: string, value: string | undefined) {
		this.calls.push(`meta ${agentId} ${key} ${value ?? "<unset>"}`);
		this.spaces = this.spaces.map((space) => ({
			...space,
			agents: space.agents.map((one) => {
				if (one.id !== agentId) return one;
				const meta: Record<string, string> = { ...one.meta };
				if (value === undefined) delete meta[key];
				else meta[key] = value;
				return { ...one, meta };
			}),
		}));
		return Promise.resolve();
	}
	openWorkspace(
		path: string,
		machine: string,
		worktree: string | undefined,
		opener: WorkspaceOpener,
		folderName?: string,
	) {
		this.calls.push(
			`open ${path} ${machine} ${worktree ?? "-"}${opener === "orchestrator" ? " managed" : " person's"}${folderName === undefined ? "" : ` in ${folderName}`}`,
		);
		return Promise.resolve("w1");
	}
	/**
	 * git's answer, from the row's facts as a status round left them: a
	 * worktree is not one, a GitHub clone is. A test that needs git's own
	 * answer (a timeout, a host down) sets `checkouts`.
	 */
	checkouts = new Map<string, CheckoutAnswer>();
	checkoutAsked: string[] = [];
	/** git's answer for a folder no Workspace has open, by its path. */
	folderCheckouts = new Map<string, CheckoutAnswer>();
	checkoutAt(root: string): Promise<CheckoutAnswer> {
		this.checkoutAsked.push(root);
		return Promise.resolve(
			this.folderCheckouts.get(root) ?? { kind: "not", why: "no-repository" },
		);
	}
	checkoutOf(workspaceId: string): Promise<CheckoutAnswer> {
		this.checkoutAsked.push(workspaceId);
		const set = this.checkouts.get(workspaceId);
		if (set !== undefined) return Promise.resolve(set);
		const space = this.spaces.find((one) => one.id === workspaceId);
		return Promise.resolve(
			space === undefined || space.repositoryUrl === undefined
				? { kind: "not", why: "no-repository" }
				: space.worktreeOf !== undefined
					? { kind: "not", why: "worktree" }
					: { kind: "main" },
		);
	}
	manageWorkspace(workspaceId: string) {
		this.calls.push(`workspace-managed ${workspaceId} true`);
		this.spaces = this.spaces.map((space) =>
			space.id === workspaceId ? { ...space, managed: true } : space,
		);
		return Promise.resolve();
	}
	createAgent(
		workspaceId: string,
		profileId: string,
		model?: string,
		name?: string,
		context?: SessionContext,
	) {
		this.contexts.push(context);
		// How it is shown is its profile's kind's (#337): logged as such.
		const presentation = this.profiles().find(
			(one) => one.id === profileId,
		)?.presentation;
		this.calls.push(
			`create ${workspaceId} ${profileId} ${presentation ?? "-"}${model === undefined ? "" : ` model ${model}`}${name === undefined ? "" : ` name ${name}`}`,
		);
		return Promise.resolve("new-agent");
	}
	awaitingTrust: {
		workspaceId: string;
		agentId: string;
		profileId: string;
		name: string | undefined;
	}[] = [];
	startsAwaitingTrust() {
		return this.awaitingTrust;
	}
	renameAgent(agentId: string, name: string) {
		this.calls.push(`rename ${agentId} ${name}`);
		return Promise.resolve();
	}
	interrupting: string[] = [];
	queueText(agentId: string, text: string, interrupts?: boolean) {
		if (interrupts === true) this.interrupting.push(agentId);
		this.queued.push([agentId, text]);
	}
	prepares: string[] = [];
	prepareIssue(request: IssueAssignRequest) {
		this.prepares.push(request.url);
		return Promise.resolve({
			place: { kind: "local" as const, path: "/work/issue" },
			origin: undefined,
		});
	}
	assignIssue(
		request: IssueAssignRequest,
		_prepared?: unknown,
		context?: SessionContext,
	) {
		if (!request.editorOnly) this.contexts.push(context);
		this.calls.push(`assign ${JSON.stringify(request)}`);
		return Promise.resolve({
			workspaceId: "w1",
			agentId: request.editorOnly ? undefined : "issue-agent",
		});
	}
	conversation(agentId: string) {
		return Promise.resolve(this.conversations.get(agentId));
	}
	commands() {
		return [
			{
				id: "next_agent",
				label: "Next agent",
				category: "Navigate",
				available: true,
			},
			{
				id: "refresh_repositories",
				label: "Refresh repositories",
				category: "Workspace",
				available: true,
			},
		];
	}
	runCommand(id: string) {
		this.calls.push(`run ${id}`);
		return true;
	}
	focusWorkspace(id: string) {
		this.calls.push(`focus-workspace ${id}`);
		return Promise.resolve();
	}
	focusAgent(id: string) {
		this.calls.push(`focus-agent ${id}`);
		return Promise.resolve();
	}
	notify(text: string) {
		this.calls.push(`notify ${text}`);
	}
	/** What `usage` reads: the Sidebar's readout. */
	usageReport: UsageReport = { clis: [] };
	usage(): UsageReport {
		this.calls.push("usage");
		return this.usageReport;
	}
	/** What `usage --by` asked for, and answers with. */
	tokenQueries: TokenQueryWire[] = [];
	tokenReport: TokenReportWire = fixtureReport();
	tokens(query: TokenQueryWire): Promise<TokenReportWire> {
		this.tokenQueries.push(query);
		return Promise.resolve(this.tokenReport);
	}
	/** The `pane` / `term` lines forwarded, with who asked them. */
	paneRuns: {
		name: string;
		words: readonly string[];
		caller: PaneCaller;
	}[] = [];
	readonly panes = {
		run: (name: string, words: readonly string[], caller: PaneCaller) => {
			this.paneRuns.push({ name, words, caller });
			return Promise.resolve({ message: `${name} ran`, data: { name } });
		},
	};
	/** What Stop answers, or the refusal it throws (the window's own words). */
	stopped: TellStopped | Error = { busy: false, retried: false };
	stopAgent(agentId: string) {
		this.calls.push(`stop ${agentId}`);
		return this.stopped instanceof Error
			? Promise.reject(this.stopped)
			: Promise.resolve(this.stopped);
	}
	/** What Close Workspace answers; a close that went removes the row. */
	closed: TellClosed | Error = {
		kind: "closed",
		worktree: "none",
		busyTerminalProcesses: 0,
		discarded: [],
	};
	closeWorkspace(workspaceId: string, answers: TellCloseAnswers) {
		this.calls.push(`close ${workspaceId} ${JSON.stringify(answers)}`);
		if (this.closed instanceof Error) return Promise.reject(this.closed);
		if (this.closed.kind === "closed") {
			// The model's rule: the next row takes the selection.
			const wasSelected = this.spaces.find(
				(one) => one.id === workspaceId,
			)?.selected;
			this.spaces = this.spaces
				.filter((one) => one.id !== workspaceId)
				.map((one, index) =>
					wasSelected === true && index === 0
						? { ...one, selected: true }
						: one,
				);
		}
		return Promise.resolve(this.closed);
	}
	restarted: { busy: boolean } | Error = { busy: false };
	restartAgent(agentId: string) {
		this.calls.push(`restart ${agentId}`);
		return this.restarted instanceof Error
			? Promise.reject(this.restarted)
			: Promise.resolve(this.restarted);
	}
	/** What the switch of profile did besides the restart. */
	switched: TellSwitchedProfile = { conversation: "carried" };
	switchProfile(agentId: string, profileId: string) {
		this.calls.push(`switch ${agentId} ${profileId}`);
		return this.restarted instanceof Error
			? Promise.reject(this.restarted)
			: Promise.resolve({ ...this.restarted, ...this.switched });
	}
	/** The sessions `resumeSession` was asked to go on with, as listed. */
	resumed: TellPastSession[] = [];
	/** Each profile's earlier sessions, or why they could not be read. */
	past = new Map<string, readonly TellPastSession[] | Error>();
	pastSessions(workspaceId: string, profileId: string) {
		this.calls.push(`sessions ${workspaceId} ${profileId}`);
		const listed = this.past.get(profileId) ?? [];
		return listed instanceof Error
			? Promise.reject(listed)
			: Promise.resolve(listed);
	}
	resumeSession(
		workspaceId: string,
		profileId: string,
		session: TellPastSession,
		model?: StartModel,
		context?: SessionContext,
	) {
		this.contexts.push(context);
		this.resumed.push(session);
		this.calls.push(
			`resume ${workspaceId} ${profileId} ${session.id}${startModel(model)}`,
		);
		return Promise.resolve("resumed-agent");
	}
	/** Listings of folders by `${scope} ${folder} ${profile}`. */
	pastIn = new Map<string, readonly TellPastSession[]>();
	pastSessionsIn(
		folder: string,
		machine: string,
		profileId: string,
		scope: "here" | "everywhere",
	) {
		this.calls.push(`sessions-in ${scope} ${machine}:${folder} ${profileId}`);
		return Promise.resolve(
			this.pastIn.get(`${scope} ${folder} ${profileId}`) ?? [],
		);
	}
	resumeSessionIn(
		folder: string,
		machine: string,
		profileId: string,
		session: TellPastSession,
		model?: StartModel,
		context?: SessionContext,
	) {
		this.contexts.push(context);
		const worktree = session.worktree;
		this.calls.push(
			`resume-in ${machine}:${folder} ${profileId} ${session.id}${worktree === undefined ? "" : ` worktree ${worktree.root}${worktree.present ? "" : " (gone)"}`}${startModel(model)}`,
		);
		// As the app does: the folder (or worktree) opens as an unselected
		// workspace in the Sidebar, with the new agent in it.
		const root = worktree?.root ?? folder;
		if (!this.spaces.some((one) => one.root === root))
			this.spaces = [
				...this.spaces,
				workspace({
					id: `opened-${String(this.spaces.length)}`,
					name: root.slice(root.lastIndexOf("/") + 1),
					root,
					selected: false,
					agents: [agent({ id: "resumed-agent", name: "Claude 9" })],
				}),
			];
		return Promise.resolve("resumed-agent");
	}
	/**
	 * Whether the CLI keeps a session, by id; unset, it does when a listing
	 * here has it.
	 */
	present = new Map<string, boolean>();
	#listedSession(session: string): TellPastSession | undefined {
		for (const listed of [...this.past.values(), ...this.pastIn.values()])
			if (!(listed instanceof Error)) {
				const found = listed.find((one) => one.id === session);
				if (found !== undefined) return found;
			}
		return undefined;
	}
	sessionPresent(
		folder: string,
		machine: string,
		profileId: string,
		session: string,
	) {
		this.calls.push(`present ${machine}:${folder} ${profileId} ${session}`);
		return Promise.resolve(
			this.present.get(session) ?? this.#listedSession(session) !== undefined,
		);
	}
	/** The model a session switched to each profile goes on on. */
	switchedModels = new Map<string, string>();
	switchedModel(profileId: string) {
		return this.switchedModels.get(profileId);
	}
	knownSession(_profileId: string, session: string) {
		const listed = this.#listedSession(session);
		return {
			...(listed?.meta === undefined ? {} : { meta: listed.meta }),
			...(listed?.managed === true ? { managed: true } : {}),
			...(listed?.model === undefined ? {} : { model: listed.model }),
			...(listed?.liveAgentId === undefined
				? {}
				: { liveAgentId: listed.liveAgentId }),
		};
	}
	/** What is on disk; anything else is absent. */
	paths = new Map<string, "directory" | "file">();
	/** How many times the filesystem was asked (`pathKind`). */
	pathsAsked = 0;
	pathKind(path: string): Promise<"directory" | "file" | "absent"> {
		this.pathsAsked += 1;
		return Promise.resolve(this.paths.get(path) ?? "absent");
	}
	/** The worktrees DevHub removed, by folder: the clone each was of. */
	removed = new Map<string, string>();
	removedWorktree(folder: string) {
		const clone = this.removed.get(folder);
		return clone === undefined ? undefined : { clone, worktree: folder };
	}
	/** The pairs `setSessionMeta` kept, by session id. */
	sessionMeta = new Map<string, Record<string, string>>();
	setSessionMeta(
		profileId: string,
		session: string,
		key: string,
		value: string | undefined,
	) {
		this.calls.push(
			`session-meta ${profileId} ${session} ${key} ${value ?? "<unset>"}`,
		);
		const listed = this.past.get(profileId);
		const before =
			this.sessionMeta.get(session) ??
			(Array.isArray(listed)
				? listed.find((one) => one.id === session)?.meta
				: undefined) ??
			{};
		const meta: Record<string, string> = { ...before };
		if (value === undefined) delete meta[key];
		else meta[key] = value;
		this.sessionMeta.set(session, meta);
		return Promise.resolve(meta);
	}
}

const coordinator = callerFromOrigin("local\tscratch\tbbbb2222-0000");

/**
 * GitHub read with Issues `numbers` of acme/app assigned to someone else
 * (`bob`): what the gate rule needs to let a gate wait on them.
 */
function readElsewhere(
	ports: {
		items: ItemFacts[] | undefined;
		service: { observe(): void };
	},
	...numbers: number[]
): void {
	ports.items = numbers.map((number) => ({
		item: {
			repo: "acme/app",
			number,
			title: `#${String(number)}`,
			url: `https://github.com/acme/app/issues/${String(number)}`,
		},
		kind: "issue",
		state: "open",
		assignedToMe: false,
		assignees: ["bob"],
		projects: [],
	}));
	ports.service.observe();
}

/** The Issue at `url` read as mine, in acme/7's 「Blocked」 lane, a waiting workflow state. */
function readBlocked(
	ports: {
		items: ItemFacts[] | undefined;
		workflows: OrchestratorConfig["github"]["workflows"];
		service: { observe(): void };
	},
	url: string,
): void {
	const number = Number(/(\d+)$/u.exec(url)![1]);
	const repo = /github\.com\/([^/]+\/[^/]+)\//u.exec(url)![1]!;
	ports.workflows = {
		"acme/7": [
			{
				name: "blocked",
				work: "waiting",
				when: [{ fact: "issue.lane", equals: "Blocked" }],
			},
			{ name: "work", work: "active", when: [] },
		],
	};
	ports.items = [
		{
			item: { repo, number, title: `#${String(number)}`, url },
			kind: "issue",
			state: "open",
			assignedToMe: true,
			projects: [{ project: "acme/7", lane: "Blocked" }],
		},
	];
	ports.service.observe();
}

function setup() {
	const ports = new FakePorts();
	let now = 0;
	const service = new TellService(ports, {
		now: () => now,
		sleep: (ms) => {
			now += ms;
			return Promise.resolve();
		},
	});
	return {
		ports,
		service,
		conversation: ports.conversations.get("aaaa1111-0000")!,
		advance: (ms: number) => {
			now += ms;
		},
		now: () => now,
	};
}

describe("devhub --tell, in the app", () => {
	it("reads the caller out of DEVHUB_ORIGIN", () => {
		expect(coordinator).toEqual({
			machine: "local",
			workspaceId: undefined,
			agentId: "bbbb2222-0000",
		});
		expect(callerFromOrigin("ssh:box\tw1\tnone")).toEqual({
			machine: "ssh:box",
			workspaceId: "w1",
			agentId: undefined,
		});
		expect(callerFromOrigin(undefined)).toBeUndefined();
		expect(callerFromOrigin("garbage")).toBeUndefined();
	});

	it("lists workspaces as text and as data", async () => {
		const { service } = setup();
		const answer = await service.run({ verb: "workspace-list" }, undefined);
		expect(answer.message).toContain(
			"* w1  app  /src/app  (branch 12-fix, 1 agent)",
		);
		expect(answer.message).toContain("Scratch");
		expect(answer.data).toMatchObject({
			workspaces: [{ id: "w1", agents: ["aaaa1111-0000"] }, { scratch: true }],
		});
	});

	it("lists agents with their open requests, and filters by workspace", async () => {
		const { service } = setup();
		const all = await service.run({ verb: "agent-list" }, undefined);
		expect(all.message).toContain(
			"aaaa1111-0000  Claude 1  claude/gui  working for 0s  2 request(s)  2 new  in app",
		);
		expect(all.message).toContain("Shell  shell/tui  idle for 0s  in Scratch");
		const scratch = await service.run(
			{ verb: "agent-list", workspace: "scratch" },
			undefined,
		);
		expect(scratch.message).not.toContain("Claude 1");
		await expect(
			service.run({ verb: "agent-list", workspace: "nope" }, undefined),
		).rejects.toThrow(/という開いたワークスペースはありません/);
	});

	it("knows a caller by its machine alone when no pane says more", () => {
		expect(tellCaller(undefined, "ssh:box")).toEqual({
			machine: "ssh:box",
			workspaceId: undefined,
			agentId: undefined,
			paneless: true,
		});
		expect(tellCaller("ssh:box\tw1\tnone", "ssh:other")).toEqual(
			callerFromOrigin("ssh:box\tw1\tnone"),
		);
		// No pane and no machine: a process DevHub did not start, on this Mac.
		expect(tellCaller(undefined, undefined)).toEqual({
			machine: "local",
			workspaceId: undefined,
			agentId: undefined,
			paneless: true,
		});
		expect(tellCaller(undefined, "")).toEqual(tellCaller(undefined, undefined));
	});

	it("reads a folder as a folder on the caller's machine", async () => {
		const { service, ports } = setup();
		ports.spaces.push(
			workspace({
				id: "w2",
				name: "app-on-box",
				machine: "ssh:box",
				agents: [],
			}),
		);
		const fromBox = await service.run(
			{ verb: "agent-list", workspace: "/src/app" },
			tellCaller(undefined, "ssh:box"),
		);
		expect(fromBox.message).toBe("動いているエージェントはありません。");
		const fromHere = await service.run(
			{ verb: "agent-list", workspace: "/src/app" },
			callerFromOrigin("local\tw1\tnone"),
		);
		expect(fromHere.message).toContain("Claude 1");
		// A caller that cannot say where it is gets every machine's, and
		// a name that is two of them is refused rather than guessed.
		await expect(
			service.run({ verb: "agent-list", workspace: "/src/app" }, undefined),
		).rejects.toThrow(/は 2 個のワークスペースに当たります/);
		await expect(
			service.run(
				{ verb: "agent-list", workspace: "/src/app" },
				tellCaller(undefined, "ssh:elsewhere"),
			),
		).rejects.toThrow(
			/ssh:elsewhere で \/src\/app を開いているワークスペースはありません。これは開いているものに対して働くので、先に開くか \(devhub --tell workspace open \/src\/app\)/,
		);
	});

	it("needs --workspace, --profile and --managed|--unmanaged, and starts nothing without them", async () => {
		const { service, ports } = setup();
		// Even from inside a workspace: where an agent starts is not inferred.
		await expect(
			service.run(
				{ verb: "agent-new" },
				callerFromOrigin("local\tw1\taaaa1111-0000"),
			),
		).rejects.toThrow(
			[
				"--workspace を付けてください: app (w1), scratch (scratch-id) (devhub --tell workspace list で確かめられます)",
				"--profile を付けてください: claude, codex, cursor (devhub --tell profile list で確かめられます)",
				"--managed か --unmanaged を付けてください: --managed は Orchestrator の管理下に置き (不変条件で見張り、状態を報告します)、--unmanaged はマスターのものとして残します",
			].join("\n"),
		);
		expect(ports.calls).toEqual([]);
		expect(ports.queued).toEqual([]);
	});

	// statiolake/project-items#337: GUI or TUI is the profile's kind's.
	it("starts every agent as its profile's kind has it: a GUI where there is one, a terminal for custom", async () => {
		const { service, ports } = setup();
		const start = (profile: string) =>
			service.run(
				{ verb: "agent-new", workspace: "w1", profile, managed: false },
				undefined,
			);
		const gui = await start("claude");
		expect(gui.message).toMatch(/^エージェント new-agent \(claude、GUI\) を /u);
		const terminal = await start("cursor");
		expect(terminal.message).toMatch(
			/^エージェント new-agent \(cursor、TUI\) を /u,
		);
		expect(ports.calls.filter((one) => one.startsWith("create "))).toEqual([
			"create w1 claude gui",
			"create w1 cursor tui",
		]);
	});

	it("opens a workspace on the caller's machine", async () => {
		const { service, ports } = setup();
		const answer = await service.run(
			{ verb: "workspace-open", path: "/src/app", worktree: "12-fix" },
			callerFromOrigin("ssh:box\tw1\tnone"),
		);
		expect(ports.calls).toEqual(["open /src/app ssh:box 12-fix person's"]);
		expect(answer.data).toEqual({ workspaceId: "w1", root: "/src/app" });
	});

	it("opens a workspace managed when the orchestrator's side asks, the person's otherwise (listed among their rows)", async () => {
		const { service, ports } = setup();
		const helper = "local\tscratch\tbbbb2222-0000";
		await service.run(
			{ verb: "workspace-open", path: "/src/a" },
			callerFromOrigin(helper),
		);
		await ports.manageAgent("bbbb2222-0000");
		await service.run(
			{ verb: "workspace-open", path: "/src/b" },
			callerFromOrigin(helper),
		);
		await service.run({ verb: "workspace-open", path: "/src/c" }, undefined);
		expect(ports.calls).toEqual([
			// An Agent of the person's own, and the person's shell: theirs.
			"open /src/a local - person's",
			"managed bbbb2222-0000 true",
			"open /src/b local - managed",
			"open /src/c local - person's",
		]);
	});

	it("makes every agent the orchestrator's side starts the orchestrator's, and the person's own theirs", async () => {
		const { service, ports } = setup();
		// A managed agent (the orchestrator's side) asking.
		await ports.manageAgent("bbbb2222-0000");
		const side = callerFromOrigin("local\tscratch\tbbbb2222-0000");
		const task = ports.service.newTask({ title: "作業" });
		const start = (managed: boolean, caller: typeof side | null = side) =>
			service.run(
				{
					verb: "agent-new",
					workspace: "w1",
					profile: "claude",
					managed,
					name: "worker",
					...(managed ? { task: task.id, role: "primary" as const } : {}),
				},
				caller ?? undefined,
			);
		await expect(start(false)).rejects.toThrow(
			/マスター自身のものを始めるのはマスターだけなので、--managed を付けてください/u,
		);
		ports.calls.length = 0;
		await start(true);
		expect(ports.calls).toContain("managed new-agent true");
		// The person's own terminal: theirs, as asked.
		ports.calls.length = 0;
		await start(false, null);
		expect(ports.calls.filter((one) => one.startsWith("managed"))).toEqual([]);
	});

	it("never puts a terminal agent under the orchestrator's management, nor starts one managed or bound", async () => {
		const { service, ports } = setup();
		ports.calls.length = 0;
		await expect(
			service.run({ verb: "agent-manage", agent: "Shell" }, undefined),
		).rejects.toThrow(
			/^agent manage Shell はできません: ターミナル \(TUI\) のエージェントは Orchestrator の管理下に置けません — .*何も変えていません。$/u,
		);
		expect(ports.calls.filter((one) => one.startsWith("managed"))).toEqual([]);
		// A profile with no GUI (custom) is a terminal.
		const start = (flags: { managed: boolean; task?: number }) =>
			service.run(
				{
					verb: "agent-new",
					workspace: "w1",
					profile: "cursor",
					name: "worker",
					...flags,
				},
				undefined,
			);
		await expect(start({ managed: true })).rejects.toThrow(
			/cursor は GUI のない custom のプロファイルでターミナルで動くので、--managed とは使えません: ターミナル \(TUI\) のエージェントは Orchestrator の管理下に置けません/u,
		);
		const task = ports.service.newTask({ title: "移行" });
		await expect(start({ managed: false, task: task.id })).rejects.toThrow(
			/cursor は GUI のない custom のプロファイルでターミナルで動くので、--task とは使えません: ターミナル \(TUI\) のエージェントは Orchestrator の管理下に置けません/u,
		);
		expect(ports.calls.filter((one) => one.includes("new-agent"))).toEqual([]);
		// The person's own terminal, theirs: as before.
		await start({ managed: false });
		expect(ports.calls.filter((one) => one.startsWith("managed"))).toEqual([]);
	});

	it("puts a workspace under the orchestrator's management, never Scratch", async () => {
		const { service, ports } = setup();
		const managed = await service.run(
			{ verb: "workspace-manage", workspace: "w1" },
			undefined,
		);
		expect(managed.message).toBe(
			"app (w1) を Orchestrator の管理下に置きました。",
		);
		expect(managed.data).toEqual({ workspaceId: "w1", managed: true });
		const listed = await service.run({ verb: "workspace-list" }, undefined);
		expect(listed.message).toContain("managed");
		await expect(
			service.run(
				{ verb: "workspace-manage", workspace: "scratch-id" },
				undefined,
			),
		).rejects.toThrow("Scratch は独立した行で");
		expect(ports.calls).toEqual(["workspace-managed w1 true"]);
	});

	it("does not start again what waits on the person's trust answer: a retry is refused, naming the agent it will be", async () => {
		const { service, ports } = setup();
		ports.awaitingTrust = [
			{
				workspaceId: "w1",
				agentId: "held-agent",
				profileId: "codex",
				name: "API",
			},
		];
		const task = ports.service.newTask({ title: "API" });
		const again = {
			verb: "agent-new" as const,
			workspace: "/src/app/",
			profile: "codex",
			name: "API",
			presentation: "gui" as const,
			managed: true,
			task: task.id,
			role: "primary" as const,
		};
		await expect(service.run(again, coordinator)).rejects.toThrow(
			/DevHub でマスターの信頼の答えを待っています \(エージェント held-agent\)/u,
		);
		expect(ports.calls).toEqual([]);
		// Another agent in the same folder is not a retry of it.
		await service.run({ ...again, name: "Docs" }, coordinator);
		expect(ports.calls).toEqual([
			"create w1 codex gui name Docs",
			"managed new-agent true",
		]);
		// An unnamed start is a retry of an unnamed one of its profile.
		ports.awaitingTrust = [
			{
				workspaceId: "w1",
				agentId: "held-agent",
				profileId: "codex",
				name: undefined,
			},
		];
		const { name: _name, ...unnamed } = again;
		await expect(service.run(unnamed, coordinator)).rejects.toThrow(
			/\/src\/app での codex エージェントの開始が、DevHub でマスターの信頼の答えを待っています/u,
		);
	});

	it("starts an agent, names it and queues its prompt", async () => {
		const { service, ports } = setup();
		const task = ports.service.newTask({ title: "API" });
		const answer = await service.run(
			{
				verb: "agent-new",
				workspace: "/src/app/",
				profile: "codex",
				name: "API",
				prompt: "fix the API",
				managed: true,
				task: task.id,
				role: "primary",
			},
			coordinator,
		);
		expect(ports.calls).toEqual([
			"create w1 codex gui name API",
			"managed new-agent true",
		]);
		expect(ports.queued).toEqual([["new-agent", "fix the API"]]);
		expect(answer.data).toEqual({
			agentId: "new-agent",
			workspaceId: "w1",
			profile: "codex",
			model: null,
			managed: true,
			task: task.id,
		});
	});

	it("refuses a profile that is not configured, naming the ones there are", async () => {
		const { service, ports } = setup();
		await expect(
			service.run(
				{
					verb: "agent-new",
					workspace: "w1",
					profile: "gpt",
				},
				undefined,
			),
		).rejects.toThrow(
			"プロファイル 'gpt' はありません。あるのは claude, codex, cursor です (devhub --tell profile list で確かめてください)。",
		);
		expect(ports.calls).toEqual([]);
	});

	it("hands an Issue on with the branch it was given, and the extra prompt", async () => {
		const { service, ports } = setup();
		const answer = await service.run(
			{
				verb: "issue-assign",
				url: "https://github.com/o/r/issues/123",
				branch: "123-fix-login-timeout",
				place: "worktree",
				editorOnly: false,
				profile: "claude",
				action: "issue_assignment",
				prompt: "only the backend",
				managed: false,
			},
			coordinator,
		);
		expect(ports.calls[0]).toContain('"branch":"123-fix-login-timeout"');
		expect(ports.calls[0]).toContain('"profile":"claude"');
		// No --repo: the Issue's own repository, its clone the app's to find.
		expect(ports.calls[0]).toContain(
			'"repository":{"owner":"o","repository":"r"}',
		);
		expect(ports.queued).toEqual([["issue-agent", "only the backend"]]);
		expect(answer.message).toContain("エージェント issue-agent が");
	});

	it("resolves an agent by id prefix or name, and says when it cannot", async () => {
		const { service, conversation } = setup();
		await service.run(
			{ verb: "agent-send", agent: "aaaa", text: "hi" },
			undefined,
		);
		await service.run(
			{ verb: "agent-send", agent: "Claude 1", text: "again" },
			undefined,
		);
		expect(conversation.submitted).toEqual(["hi", "again"]);
		await expect(
			service.run({ verb: "agent-send", agent: "zzzz", text: "x" }, undefined),
		).rejects.toThrow(/というエージェントはいません/);
	});

	it("queues text for a terminal agent, and refuses to read one", async () => {
		const { service, ports } = setup();
		const answer = await service.run(
			{ verb: "agent-send", agent: "Shell", text: "ls" },
			undefined,
		);
		expect(ports.queued).toEqual([["cccc3333-0000", "ls"]]);
		expect(answer.message).toContain("宛てに並べました");
		await expect(
			service.run({ verb: "agent-read", agent: "Shell" }, undefined),
		).rejects.toThrow(/ターミナルのエージェントです/);
	});

	it("interrupts a terminal agent for the leader's words only", async () => {
		const { service, ports } = setup();
		await service.run(
			{ verb: "agent-send", agent: "Shell", text: "ls" },
			undefined,
		);
		expect(ports.interrupting).toEqual([]);
		ports.service.assign("bbbb2222-0000");
		await service.run(
			{ verb: "agent-send", agent: "Shell", text: "ls" },
			coordinator,
		);
		expect(ports.interrupting).toEqual(["cccc3333-0000"]);
	});

	it("reads a transcript tail and goes on from its cursor", async () => {
		const { service, conversation } = setup();
		const first = await service.run(
			{ verb: "agent-read", agent: "aaaa1111-0000", last: 2 },
			undefined,
		);
		expect(first.message).toBe(
			"On it.\n-- turn completed --\n-- Claude 1: working, turn running、開いている依頼 2 件; cursor e3",
		);
		conversation.log = [
			...conversation.log,
			{
				kind: "tool",
				id: "e4" as EntryId,
				parent: null,
				tool: "Bash",
				title: "npm test",
				input: {},
				status: "succeeded",
				output: undefined,
				spawns: undefined,
				background: undefined,
				outsideSandbox: false,
				plan: undefined,
				change: undefined,
				asked: undefined,
				denial: undefined,
			},
		];
		const next = await service.run(
			{ verb: "agent-read", agent: "aaaa1111-0000", since: "e3" },
			undefined,
		);
		expect(next.message.split("\n")[0]).toBe("[Bash] npm test (succeeded)");
		expect(next.data).toMatchObject({ cursor: "e4", entries: [{ id: "e4" }] });
	});

	it("interrupts", async () => {
		const { service, conversation } = setup();
		await service.run({ verb: "agent-interrupt", agent: "aaaa" }, undefined);
		expect(conversation.interrupted).toBe(1);
	});

	it("lists requests, marking permission prompts as the person's, passed on by the leader", async () => {
		const { service } = setup();
		const answer = await service.run(
			{ verb: "agent-requests", agent: "aaaa" },
			undefined,
		);
		expect(answer.message).toContain("req-1  質問");
		expect(answer.message).toContain("1. Postgres");
		expect(answer.message).toContain("2. SQLite — small");
		expect(answer.message).toContain("req-2  許可の確認: Bash: rm -rf build");
		expect(answer.message).toContain("choices: 1. Allow");
		expect(answer.message).toContain(
			"(マスターが答えるもの: そのエスカレーションに答えがあれば、リーダーが --option <n> で渡します)",
		);
		expect(answer.data).toMatchObject({
			requests: [
				{ id: "req-1", answerable: true },
				{ id: "req-2", answerable: false },
			],
		});
	});

	it("answers a question, crediting the agent that answered", async () => {
		const { service, conversation } = setup();
		await service.run(
			{ verb: "agent-answer", agent: "aaaa", request: "req-1", options: [2] },
			coordinator,
		);
		expect(conversation.answered).toEqual([
			{
				request: "req-1",
				answer: {
					kind: "answers",
					values: { "Which database?": "SQLite" },
					notes: {
						"Which database?":
							"devhub CLI で Coordinator (bbbb2222-0000) が回答",
					},
				},
			},
		]);
	});

	it("never answers a permission prompt for anyone but the leader", async () => {
		const { service, conversation } = setup();
		await expect(
			service.run(
				{ verb: "agent-answer", agent: "aaaa", request: "req-2", options: [1] },
				coordinator,
			),
		).rejects.toThrow(
			/依頼 req-2 は権限の確認です。ツールを実行してよいかはマスターが決めます/,
		);
		expect(conversation.answered).toEqual([]);
	});

	describe("a permission prompt, passed on by the leader", () => {
		const SUBJECT = "permission agent=aaaa1111-0000 request=req-2";
		const answered = (
			by?: NonNullable<EscalationWire["answer"]>["by"],
			subject = SUBJECT,
		): EscalationWire => ({
			id: 7,
			taskId: 1,
			title: "権限の確認: Claude 1",
			state: "answered",
			origin: "devhub",
			kind: "question",
			subject,
			question: { markdown: "rm -rf build", at: 0, options: ["Allow"] },
			answer: {
				markdown: "Allow",
				at: 1,
				option: "Allow",
				...(by === undefined ? {} : { by }),
			},
			links: [],
			createdAt: 0,
		});
		const leader = (escalations: readonly EscalationWire[]) => {
			const { service, ports, conversation } = setup();
			ports.service.assign("bbbb2222-0000");
			(ports as { orchestrator: TellPorts["orchestrator"] }).orchestrator = {
				...ports.orchestrator,
				escalations: () => escalations,
			};
			const run = (
				args: Partial<Extract<TellCommand, { verb: "agent-answer" }>> = {},
			) =>
				service.run(
					{
						verb: "agent-answer",
						agent: "aaaa",
						request: "req-2",
						options: [1],
						...args,
					},
					coordinator,
				);
			return { conversation, run };
		};

		it("refuses it until the person has answered the escalation DevHub raised for that request", async () => {
			const { conversation, run } = leader([
				answered(undefined, "permission agent=aaaa1111-0000 request=other"),
			]);
			await expect(run()).rejects.toThrow(
				/Claude 1 の許可の確認 req-2 にマスターはまだ答えていません/u,
			);
			expect(conversation.answered).toEqual([]);
		});

		it("refuses an answer a leader turn gave for the person: only theirs passes a tool call", async () => {
			const { conversation, run } = leader([
				answered({ kind: "handler", agentId: "fork-1", reason: "いつも通り" }),
			]);
			await expect(run()).rejects.toThrow(/マスターはまだ答えていません/u);
			expect(conversation.answered).toEqual([]);
		});

		it("refuses past an answer the person gave to anything but this prompt's own escalation: a leader's proceed answered すすめてよい on the member's task is not an Allow", async () => {
			// The leader's proceed, shown on the task while the member waited
			// on the prompt, answered; the prompt's own escalation, about no
			// task beside it, not.
			const { conversation, run } = leader([
				{
					id: 5,
					taskId: 1,
					title: "公開してよいか",
					state: "answered",
					origin: "leader",
					kind: "question",
					question: {
						markdown: "公開する",
						at: 0,
						options: ["すすめてよい", "直してほしい"],
					},
					answer: { markdown: "すすめてよい", at: 1, option: "すすめてよい" },
					links: [],
					createdAt: 0,
				},
				{
					...answered(),
					id: 8,
					state: "open",
					answer: undefined,
				} as EscalationWire,
			]);
			await expect(run()).rejects.toThrow(
				/Claude 1 の許可の確認 req-2 にマスターはまだ答えていません/u,
			);
			expect(conversation.answered).toEqual([]);
		});

		describe("the person's button is the choice the leader may pass; words are the leader's to read", () => {
			const choices: PendingRequest["choices"] = [
				{ id: "allow", label: "Allow", tone: "allow", takesText: false },
				{ id: "deny", label: "Deny", tone: "deny", takesText: true },
			];
			const prompt = (
				answer: NonNullable<EscalationWire["answer"]>,
				earlier?: NonNullable<EscalationWire["answer"]>,
			) => {
				const made = leader([
					...(earlier === undefined
						? []
						: [{ ...answered(), id: 6, answer: earlier }]),
					{ ...answered(), answer },
				]);
				made.conversation.pending = [{ ...permission, choices }];
				return made;
			};

			it("a button: only that choice", async () => {
				const { conversation, run } = prompt({
					markdown: "Deny",
					option: "Deny",
					at: 2,
				});
				await expect(run({ options: [1] })).rejects.toThrow(
					/マスターは !7 で「Deny」を選びました。「Allow」ではなく、その選択 \(--option 2\) を渡してください/u,
				);
				expect(conversation.answered).toEqual([]);
				await run({ options: [2], text: "消さないで" });
				expect(conversation.answered).toEqual([
					{
						request: "req-2",
						answer: { kind: "choice", choiceId: "deny", text: "消さないで" },
					},
				]);
			});

			it("a button with words: still only that choice", async () => {
				const { conversation, run } = prompt({
					markdown: "build だけなら消してよい",
					option: "Allow",
					at: 2,
				});
				await expect(run({ options: [2] })).rejects.toThrow(
					/マスターは !7 で「Allow」を選びました。.*\(--option 1\)/u,
				);
				await run({ options: [1] });
				expect(conversation.answered).toMatchObject([
					{ answer: { choiceId: "allow" } },
				]);
			});

			it("words alone: the leader reads them and passes the choice they mean", async () => {
				const { conversation, run } = prompt({
					markdown: "やめておいて",
					at: 2,
				});
				await run({ options: [2], text: "人が止めた" });
				expect(conversation.answered).toMatchObject([
					{ answer: { choiceId: "deny" } },
				]);
			});

			it("the latest answer counts: an earlier Allow on an earlier raise does not pass a Deny", async () => {
				const { conversation, run } = prompt(
					{ markdown: "Deny", option: "Deny", at: 5 },
					{ markdown: "Allow", option: "Allow", at: 1 },
				);
				await expect(run({ options: [1] })).rejects.toThrow(
					/マスターは !7 で「Deny」を選びました/u,
				);
				expect(conversation.answered).toEqual([]);
			});
		});

		it("passes on the person's own answer: one choice, by its number", async () => {
			const { conversation, run } = leader([answered()]);
			await expect(run({ options: [1, 1] })).rejects.toThrow(
				/--option <n> を 1 つ付けてください: 1\. Allow/u,
			);
			await expect(run({ options: [2] })).rejects.toThrow(
				/--option 2 は選択肢にありません/u,
			);
			await expect(run({ text: "理由" })).rejects.toThrow(
				/「Allow」には --text を付けられません/u,
			);
			expect(conversation.answered).toEqual([]);
			const done = await run();
			expect(done.message).toContain(
				"Claude 1 の許可の確認に「Allow」で答えました (マスターの !7 への答えのとおり)。",
			);
			expect(conversation.answered).toEqual([
				{
					request: "req-2",
					answer: { kind: "choice", choiceId: "allow", text: undefined },
				},
			]);
		});
	});

	it("refuses an agent answering its own question, and a request that is not open", async () => {
		const { service } = setup();
		await expect(
			service.run(
				{ verb: "agent-answer", agent: "aaaa", request: "req-1", options: [1] },
				callerFromOrigin("local\tw1\taaaa1111-0000"),
			),
		).rejects.toThrow(/エージェントは自分の問いに答えられません/);
		await expect(
			service.run(
				{ verb: "agent-answer", agent: "aaaa", request: "gone", options: [1] },
				coordinator,
			),
		).rejects.toThrow(/開いている依頼 .* はありません/);
	});

	it("waits until the agent is waiting, or gives up at the timeout", async () => {
		const { service, ports, conversation } = setup();
		// It has open requests: waiting already.
		const now = await service.run(
			{
				verb: "agent-wait",
				agent: "aaaa",
				until: "waiting",
				timeoutSeconds: 5,
			},
			undefined,
		);
		expect(now.data).toMatchObject({ reached: true, requests: 2 });

		conversation.pending = [];
		const late = await service.run(
			{ verb: "agent-wait", agent: "aaaa", until: "idle", timeoutSeconds: 2 },
			undefined,
		);
		expect(late.data).toMatchObject({ reached: false, status: "working" });
		expect(late.message).toContain("2 秒たっても変わらず");

		let polls = 0;
		const original = ports.workspaces.bind(ports);
		ports.workspaces = () => {
			polls += 1;
			const spaces = original();
			if (polls < 3) return spaces;
			return spaces.map((each) =>
				each.id === "w1"
					? { ...each, agents: [agent({ status: "idle" })] }
					: each,
			);
		};
		const done = await service.run(
			{ verb: "agent-wait", agent: "aaaa", until: "any", timeoutSeconds: 60 },
			undefined,
		);
		expect(done.data).toMatchObject({ reached: true, status: "idle" });
	});

	it("lists and runs command-line commands, refusing unknown ones", async () => {
		const { service, ports } = setup();
		expect(
			(await service.run({ verb: "command-list" }, undefined)).message,
		).toContain("next_agent  Navigate: Next agent");
		await service.run(
			{ verb: "run", command: "refresh_repositories" },
			undefined,
		);
		expect(ports.calls).toEqual(["run refresh_repositories"]);
		// One that moves the window's selection is not a command line's to run.
		await expect(
			service.run({ verb: "run", command: "next_agent" }, undefined),
		).rejects.toThrow(/DevHub のウィンドウの表示やキーボードの位置を変える/u);
		expect(ports.calls).toEqual(["run refresh_repositories"]);
		await expect(
			service.run({ verb: "run", command: "format_disk" }, undefined),
		).rejects.toThrow(/コマンド "format_disk" はありません/);
	});

	it("focuses an agent or a workspace, and notifies", async () => {
		const { service, ports } = setup();
		await service.run({ verb: "focus", target: "Coordinator" }, undefined);
		await service.run({ verb: "focus", target: "scratch" }, undefined);
		await service.run({ verb: "notify", text: "done" }, undefined);
		expect(ports.calls).toEqual([
			"focus-agent bbbb2222-0000",
			"focus-workspace scratch-id",
			"notify done",
		]);
	});
});

describe("an answer from option numbers", () => {
	const questions =
		question.subject.kind === "question" ? question.subject.questions : [];

	it("takes words where the question allows its own answer", () => {
		expect(questionAnswer(questions, [], "MySQL", "n")).toMatchObject({
			values: { "Which database?": "MySQL" },
		});
	});

	it("refuses an answer it cannot give", () => {
		expect(() => questionAnswer(questions, [3], undefined, "n")).toThrow(
			/選べる選択肢は 2 個です/,
		);
		expect(() => questionAnswer(questions, [1, 2], undefined, "n")).toThrow(
			/の答えは 1 つです/,
		);
		expect(() => questionAnswer(questions, [], undefined, "n")).toThrow(
			/に答えがありません/,
		);
	});

	it("numbers the options of several questions in order", () => {
		const two = [
			questions[0]!,
			{ ...questions[0]!, id: "Q2", header: "Q2", multiSelect: true },
		];
		expect(questionAnswer(two, [1, 3, 4], undefined, "n")).toMatchObject({
			values: { "Which database?": "Postgres", Q2: ["Postgres", "SQLite"] },
		});
	});

	it("says who answered when nobody can be named", () => {
		expect(answeredBy(callerFromOrigin("local\tw1\tnone"), [])).toBe(
			"devhub CLI で エージェント外のターミナル が回答",
		);
		expect(answeredBy(undefined, [])).toBe("devhub CLI で external が回答");
		expect(
			answeredBy(tellCaller(undefined, undefined, "claude-desktop"), []),
		).toBe("devhub CLI で claude-desktop が回答");
	});
});

describe("pane and term", () => {
	const fromAgent = callerFromOrigin("local\tw1\taaaa1111-0000");
	const fromTerminal = callerFromOrigin("local\tw1\tnone");

	it("forward the words to the pane service, as the caller asked them", async () => {
		const { ports, service } = setup();
		const answer = await service.run(
			{ verb: "pane", words: ["split", "right"], tty: "/dev/pts/4" },
			fromAgent,
		);
		expect(answer).toEqual({ message: "pane ran", data: { name: "pane" } });
		await service.run(
			{ verb: "term-read", words: ["capture", "self"], tty: "/dev/pts/4" },
			fromTerminal,
		);
		expect(ports.paneRuns).toEqual([
			{
				name: "pane",
				words: ["split", "right"],
				caller: {
					actor: { kind: "agent", agentId: "aaaa1111-0000" },
					machine: "local",
					workspaceId: "w1",
					selfTty: "/dev/pts/4",
				},
			},
			{
				name: "term",
				words: ["capture", "self"],
				caller: {
					actor: { kind: "person" },
					machine: "local",
					workspaceId: "w1",
					selfTty: "/dev/pts/4",
				},
			},
		]);
	});

	it("tell a program DevHub did not start by its label, and give it no pane of DevHub's", () => {
		expect(
			paneCaller(tellCaller(undefined, undefined, "claude-desktop"), {
				tty: "/dev/pts/9",
				stdin: "text",
			}),
		).toEqual({
			actor: { kind: "external", label: "claude-desktop" },
			machine: "local",
			stdin: "text",
		});
		// DevHub's own window acting: the person.
		expect(paneCaller(undefined, {})).toEqual({ actor: { kind: "person" } });
	});

	it("are read, not refused, while DevHub quits: the lines that only read", () => {
		expect(isReadOnly({ verb: "pane-read", words: ["list"] })).toBe(true);
		expect(isReadOnly({ verb: "term-read", words: ["capture", "self"] })).toBe(
			true,
		);
		expect(isReadOnly({ verb: "term", words: ["keys", "self", "<CR>"] })).toBe(
			false,
		);
	});
});

// --- orchestrating other agents -----------------------------------------------

/**
 * A command line, the way it reaches the app: the words as the `devhub`
 * command sends them in a `tell` control request, taken off the socket and
 * parsed there.
 */
function viaSocket(
	service: TellService,
	given: readonly string[],
	caller: TellCaller | undefined,
) {
	const argv = given;
	const request = parseControlRequest(
		JSON.stringify({ kind: "tell", argv, cwd: "/", home: "/home/d" }),
	);
	if (request.kind !== "tell") throw new Error("not a tell request");
	const words = tellFromWords(
		request.argv,
		request.cwd,
		request.home,
		undefined,
	);
	if (words.kind !== "tell") throw new Error(JSON.stringify(words));
	return service.run(words.command, caller);
}

function said(text: string): TranscriptEntry {
	return {
		kind: "assistant",
		id: text as EntryId,
		parent: null,
		blocks: [{ kind: "text", markdown: text }],
		streaming: false,
	};
}

function told(text: string): TranscriptEntry {
	return {
		kind: "user",
		id: text as EntryId,
		parent: null,
		text,
		images: [],
		origin: "person",
		rewindable: true,
	};
}

/** The Agent `id`'s row, changed. */
function withAgent(
	ports: FakePorts,
	id: string,
	change: Partial<TellAgent>,
): void {
	ports.spaces = ports.spaces.map((space) => ({
		...space,
		agents: space.agents.map((one) =>
			one.id === id ? { ...one, ...change } : one,
		),
	}));
}

const self = callerFromOrigin("local\tw1\taaaa1111-0000");

describe("agent stop and agent restart", () => {
	it("stop the agent the window's way, and say what happened", async () => {
		const { service, ports } = setup();
		ports.stopped = { busy: true, retried: false };
		const answer = await viaSocket(
			service,
			["agent", "stop", "Claude 1"],
			coordinator,
		);
		expect(ports.calls).toEqual(["stop aaaa1111-0000"]);
		expect(answer.message).toBe(
			"Claude 1 (aaaa1111-0000) を止めました。working だったので、していたことも止まりました。",
		);
		expect(answer.data).toEqual({
			agentId: "aaaa1111-0000",
			stopped: true,
			busy: true,
			retried: false,
		});
		ports.stopped = { busy: false, retried: true };
		expect(
			(await viaSocket(service, ["agent", "stop", "aaaa"], undefined)).message,
		).toBe("Claude 1 (aaaa1111-0000) を止めました (失敗した停止のやり直し)。");
	});

	it("restart its session the window's way", async () => {
		const { service, ports } = setup();
		ports.restarted = { busy: true };
		const answer = await viaSocket(
			service,
			["agent", "restart", "aaaa"],
			coordinator,
		);
		expect(ports.calls).toEqual(["restart aaaa1111-0000"]);
		expect(answer.message).toBe(
			"Claude 1 のセッション (aaaa1111-0000) を再起動しました。working だったので、その番も止まりました。",
		);
	});

	it("switch its profile the window's way: the same restart, from the profile (statiolake/project-items#318)", async () => {
		const { service, ports } = setup();
		ports.restarted = { busy: true };
		ports.switched = {
			conversation: "carried",
			model: "sonnet",
			dropped: "opus",
		};
		const answer = await viaSocket(
			service,
			["agent", "restart", "aaaa", "--profile", "claude-work"],
			coordinator,
		);
		expect(ports.calls).toEqual(["switch aaaa1111-0000 claude-work"]);
		expect(answer.message).toBe(
			"Claude 1 (aaaa1111) をプロファイル claude-work で起動し直した。同じ会話を新しいプロファイルで続けている。モデルはプロファイルの sonnet (前に --model で選んだ opus は引き継がない)。working だったので、そのターンはここで止まった。",
		);
		expect(answer.data).toEqual({
			agentId: "aaaa1111-0000",
			restarted: true,
			profile: "claude-work",
			busy: true,
			conversation: "carried",
			model: "sonnet",
			dropped: "opus",
		});
		// A CLI whose conversation DevHub does not carry says so, never
		// claiming it went on (statiolake/project-items#331).
		ports.calls.length = 0;
		ports.restarted = { busy: false };
		ports.switched = { conversation: "unfollowed" };
		expect(
			(
				await viaSocket(
					service,
					["agent", "restart", "aaaa", "--profile", "claude-work"],
					coordinator,
				)
			).message,
		).toBe(
			"Claude 1 (aaaa1111) をプロファイル claude-work で起動し直した。DevHub はこの CLI の会話を引き継げないため、前の会話は引き継がれず、新しい会話として始まった。",
		);
		// What the window refuses (another CLI's profile) is said as it is.
		ports.calls.length = 0;
		ports.restarted = new Error(
			"この会話は claude のものですが、プロファイル「Codex」は codex を起動します。会話は別の CLI では続けられないため、codex で始めるには新しいエージェントが必要です。claude のプロファイルなら切り替えられます。",
		);
		await expect(
			viaSocket(
				service,
				["agent", "restart", "aaaa", "--profile", "codex"],
				coordinator,
			),
		).rejects.toThrow(/新しいエージェントが必要です/u);
		// Not itself, as a restart.
		await expect(
			viaSocket(
				service,
				["agent", "restart", "Claude 1", "--profile", "claude-work"],
				self,
			),
		).rejects.toThrow(/自分自身を restart できません/);
	});

	it("refuse an agent stopping or restarting itself, before asking the window", async () => {
		const { service, ports } = setup();
		await expect(
			viaSocket(service, ["agent", "stop", "aaaa"], self),
		).rejects.toThrow(/自分自身を stop できません/);
		await expect(
			viaSocket(service, ["agent", "restart", "Claude 1"], self),
		).rejects.toThrow(/自分自身を restart できません/);
		expect(ports.calls).toEqual([]);
	});

	it("refuse what the window refuses, in its words", async () => {
		const { service, ports } = setup();
		ports.stopped = new Error("Claude 1 is already stopping.");
		await expect(
			viaSocket(service, ["agent", "stop", "aaaa"], coordinator),
		).rejects.toThrow("Claude 1 is already stopping.");
		ports.restarted = new Error(
			"“Shell” runs a shell CLI, which has no session DevHub can resume, so there is no session to restart.",
		);
		await expect(
			viaSocket(service, ["agent", "restart", "Shell"], coordinator),
		).rejects.toThrow(/no session to restart/);
		await expect(
			viaSocket(service, ["agent", "stop", "nobody"], coordinator),
		).rejects.toThrow(/というエージェントはいません/);
	});
});

describe("workspace close", () => {
	const answered = (answers: Partial<TellCloseAnswers> = {}) =>
		JSON.stringify({
			worktree: undefined,
			agents: undefined,
			terminals: undefined,
			discardUnsaved: false,
			...answers,
		});

	it("closes through the window's close with every flag passed, and says what happened", async () => {
		const { service, ports } = setup();
		ports.closed = {
			kind: "closed",
			worktree: "removed",
			busyTerminalProcesses: 2,
			discarded: ["main.ts"],
		};
		const answer = await viaSocket(
			service,
			[
				"workspace",
				"close",
				"app",
				"--worktree",
				"remove",
				"--agents",
				"stop",
				"--terminals",
				"close",
				"--discard-unsaved",
			],
			coordinator,
		);
		expect(ports.calls).toEqual([
			`close w1 ${JSON.stringify({ worktree: "remove", agents: "stop", terminals: "close", discardUnsaved: true })}`,
		]);
		expect(answer.message).toBe(
			"app (w1) を閉じました: エージェント 1 体を止めました (Claude 1)、ターミナルの実行中のプロセス 2 個を終えました、main.ts の保存していない変更を捨てました、worktree /src/app を消しました。選択中だったので、手で閉じたときと同じく次の行を選びました: Scratch (scratch-id)。",
		);
		expect(answer.data).toEqual({
			workspaceId: "w1",
			closed: true,
			worktree: "removed",
			stoppedAgents: ["aaaa1111-0000"],
			busyTerminalProcesses: 2,
			discarded: ["main.ts"],
			wasSelected: true,
			selected: "scratch-id",
		});
		// Focus, selection and the window are the close's own business: no
		// focus call, nothing else.
		expect(ports.calls.some((call) => call.startsWith("focus"))).toBe(false);
	});

	it("says nothing about the selection when the closed one was not selected", async () => {
		const { service, ports } = setup();
		ports.spaces = [
			...ports.spaces,
			workspace({
				id: "w2",
				name: "other",
				root: "/src/other",
				selected: false,
				agents: [],
			}),
		];
		const answer = await viaSocket(
			service,
			["workspace", "close", "w2"],
			coordinator,
		);
		expect(answer.message).toBe("other (w2) を閉じました。");
		expect(answer.data).toMatchObject({ wasSelected: false, selected: null });
		expect(ports.spaces.find((one) => one.id === "w1")?.selected).toBe(true);
	});

	it("refuses with every open question and its values, having closed nothing", async () => {
		const { service, ports } = setup();
		ports.closed = {
			kind: "questions",
			questions: [
				{
					flag: "--worktree",
					values: ["keep", "remove"],
					why: "app is a worktree",
				},
				{ flag: "--agents", values: ["stop"], why: "busy agents: 1" },
				{ flag: "--terminals", values: ["close"], why: "terminals running" },
				{
					flag: "--discard-unsaved",
					values: [],
					why: "unsaved editors: a.ts, b.ts",
				},
			],
		};
		const before = ports.spaces;
		await expect(
			viaSocket(service, ["workspace", "close", "w1"], coordinator),
		).rejects.toThrow(
			[
				"app (w1) は閉じていません。ウィンドウなら次を聞くので、答えをフラグで渡してください:",
				"  --worktree keep|remove  - app is a worktree",
				"  --agents stop  - busy agents: 1",
				"  --terminals close  - terminals running",
				"  --discard-unsaved  - unsaved editors: a.ts, b.ts",
			].join("\n"),
		);
		expect(ports.spaces).toBe(before);
		expect(ports.calls).toEqual([`close w1 ${answered()}`]);
	});

	it("refuses closing the caller's own workspace, and Scratch, before asking the window", async () => {
		const { service, ports } = setup();
		await expect(
			viaSocket(
				service,
				["workspace", "close", "w1", "--agents", "stop"],
				self,
			),
		).rejects.toThrow(
			/は app \(w1\) の中で動いているので、閉じると自分も止まります/,
		);
		await expect(
			viaSocket(
				service,
				["workspace", "close", "w1"],
				callerFromOrigin("local\tw1\tnone"),
			),
		).rejects.toThrow(/閉じると自分も止まります/);
		await expect(
			viaSocket(service, ["workspace", "close", "scratch"], undefined),
		).rejects.toThrow(/Scratch は今日のフォルダで、閉じられません/);
		expect(ports.calls).toEqual([]);
	});

	it("passes the window's refusal on in its words", async () => {
		const { service, ports } = setup();
		ports.closed = new Error(
			"the close stopped at its worktree step (cleanup_failed: fatal: contains modified files); the workspace is still open",
		);
		await expect(
			viaSocket(
				service,
				["workspace", "close", "w1", "--worktree", "keep"],
				coordinator,
			),
		).rejects.toThrow(/stopped at its worktree step/);
	});

	it("takes only the values the window's answers have", () => {
		for (const [argv, refusal] of [
			[
				["workspace", "close", "w1", "--worktree", "stash"],
				"--worktree には keep、remove のどれかを渡してください。",
			],
			[
				["workspace", "close", "w1", "--agents", "keep"],
				"--agents には stop のどれかを渡してください。",
			],
			[
				["workspace", "close", "w1", "--terminals", "detach"],
				"--terminals には close のどれかを渡してください。",
			],
			[["workspace", "close"], "<w> を付けてください。"],
			[
				["workspace", "close", "w1", "--force"],
				"--force はここでは使えないオプションです。",
			],
		] as const)
			expect(parseTellArguments(argv)).toEqual({
				kind: "invalid",
				message: refusal,
			});
	});
});

describe("workspace PR and review facts", () => {
	const repository = {
		workspaceId: "w1",
		branch: "12-fix",
		issue: {
			url: "https://github.com/o/r/issues/12",
			number: 12,
			title: "Fix login",
			state: "open" as const,
			projects: [{ project: "Team", status: "In Review" }],
		},
		pullRequest: {
			number: 34,
			url: "https://github.com/o/r/pull/34",
			title: "Fix the login",
			state: "draft" as const,
			review: "changes_requested" as const,
			conversations: { unresolved: 3, uncounted: 0 },
			checks: { state: "failing" as const, total: 10, failing: 2, pending: 1 },
		},
	};
	const github = {
		issue: {
			number: 12,
			title: "Fix login",
			url: "https://github.com/o/r/issues/12",
			state: "open",
			projects: [{ project: "Team", lane: "In Review" }],
		},
		pullRequest: {
			number: 34,
			title: "Fix the login",
			url: "https://github.com/o/r/pull/34",
			state: "open",
			draft: true,
			review: "changes_requested",
		},
		conversations: { unresolved: 3, uncounted: 0 },
		checks: {
			state: "failing",
			total: 10,
			failing: 2,
			pending: 1,
			passedOrSkipped: 7,
		},
		pendingIssue: null,
		unavailable: null,
		fetchedAt: "2026-11-04T10:00:00.000Z",
		stale: null,
	};

	function withFacts() {
		const fresh = setup();
		fresh.ports.spaces = fresh.ports.spaces.map((space) =>
			space.id === "w1"
				? {
						...space,
						issue: "https://github.com/o/r/issues/12",
						review: tellReview(
							repository,
							"2026-11-04T10:00:00.000Z",
							undefined,
						),
					}
				: space,
		);
		return fresh;
	}

	it("are null where nothing is known, in a stable shape", () => {
		expect(tellReview(undefined, undefined, undefined)).toEqual({
			issue: null,
			pullRequest: null,
			conversations: null,
			checks: null,
			pendingIssue: null,
			unavailable: null,
			fetchedAt: null,
			stale: null,
		});
		expect(
			tellReview(
				{ workspaceId: "w1", branch: "12-fix", pending: { number: 12 } },
				undefined,
				"gh is not installed",
			),
		).toMatchObject({ pendingIssue: 12, stale: "gh is not installed" });
		expect(
			tellReview(
				{
					workspaceId: "w1",
					pullRequest: {
						...repository.pullRequest,
						state: "merged",
						checks: undefined,
					},
				},
				undefined,
				undefined,
			),
		).toMatchObject({
			pullRequest: { state: "merged", draft: false },
			checks: null,
		});
	});

	it("are in workspaces --json under github, and in its text", async () => {
		const { service } = withFacts();
		const answer = await viaSocket(
			service,
			["--json", "workspace", "list"],
			undefined,
		);
		expect(answer.data).toMatchObject({
			workspaces: [
				{
					id: "w1",
					branch: "12-fix",
					issue: "https://github.com/o/r/issues/12",
					github,
				},
				{ scratch: true, github: { issue: null, pullRequest: null } },
			],
		});
		expect(answer.message).toContain(
			"* w1  app  /src/app  (branch 12-fix, Issue #12 open, PR #34 draft, 未解決の会話 3 件, CI failing (2 of 10), 1 agent)",
		);
	});

	it("are in workspace show, in detail and as the same row", async () => {
		const { service } = withFacts();
		const answer = await viaSocket(
			service,
			["workspace", "show", "app"],
			undefined,
		);
		expect(answer.message).toBe(
			[
				"app (w1)  /src/app  [selected]",
				"branch: 12-fix",
				"Issue #12 (open): Fix login  https://github.com/o/r/issues/12",
				"lane: In Review (Team)",
				"pull request #34 (draft): Fix the login  https://github.com/o/r/pull/34",
				"review decision: changes_requested",
				"review: 未解決の会話 3 件",
				"CI: failing - 10 件中 失敗 2、待ち 1、成功・スキップ 7",
				"as of: 2026-11-04T10:00:00.000Z",
			].join("\n"),
		);
		expect(answer.data).toMatchObject({
			id: "w1",
			agents: ["aaaa1111-0000"],
			github,
		});
		const list = await viaSocket(service, ["workspace", "list"], undefined);
		expect((list.data as { workspaces: unknown[] }).workspaces[0]).toEqual(
			answer.data,
		);
	});
});

describe("agent wait --any", () => {
	it("answers at once with a request the caller has not seen, and not again once it has", async () => {
		const { service } = setup();
		// Claude 1's turn runs, holding a question and a permission prompt.
		const first = await viaSocket(
			service,
			["agent", "wait", "--any"],
			coordinator,
		);
		expect(first.data).toMatchObject({
			reached: true,
			agents: ["aaaa1111-0000"],
			ready: [
				{
					agentId: "aaaa1111-0000",
					reasons: ["request"],
					requests: [
						{ id: "req-1", kind: "question", answerable: true },
						{ id: "req-2", kind: "tool", answerable: false },
					],
				},
			],
		});
		expect(first.message).toContain("質問 req-1");
		expect(first.message).toContain(
			"許可の確認 req-2 (DevHub で答えるものです。マスターに伝えてください)",
		);
		// Seen: a wait does not keep coming back for a prompt the person is to answer.
		await viaSocket(service, ["agent", "requests", "aaaa"], coordinator);
		const later = await viaSocket(
			service,
			["agent", "wait", "--any", "--timeout", "2"],
			coordinator,
		);
		expect(later.data).toMatchObject({ reached: false, ready: [] });
		expect(later.message).toContain("2 秒待ちましたが");
	});

	it("reports output only once the turn is over, and only what the caller has not read", async () => {
		const { service, conversation } = setup();
		conversation.pending = [];
		// Streaming in a turn that runs is not news yet.
		expect(
			(
				await viaSocket(
					service,
					["agent", "wait", "--any", "--timeout", "1"],
					coordinator,
				)
			).data,
		).toMatchObject({ reached: false });
		conversation.state = "none";
		const done = await viaSocket(
			service,
			["agent", "wait", "--any"],
			coordinator,
		);
		expect(done.data).toMatchObject({
			ready: [{ reasons: ["output"], unread: 2, since: null, cursor: "e3" }],
		});
		expect(done.message).toContain(
			"読むには: devhub --tell agent read aaaa1111-0000 --last 20",
		);
		// Read: nothing is owed any more.
		await viaSocket(service, ["agent", "read", "aaaa"], coordinator);
		expect(
			(
				await viaSocket(
					service,
					["agent", "wait", "--any", "--timeout", "1"],
					coordinator,
				)
			).data,
		).toMatchObject({ reached: false });
		// What the orchestrator itself sent is not news.
		conversation.log = [...conversation.log, told("e4")];
		expect(
			(
				await viaSocket(
					service,
					["agent", "wait", "--any", "--timeout", "1"],
					coordinator,
				)
			).data,
		).toMatchObject({ reached: false });
	});

	it("misses nothing that happens between two calls", async () => {
		const { service, conversation } = setup();
		conversation.pending = [];
		conversation.state = "none";
		await viaSocket(service, ["agent", "read", "aaaa"], coordinator);
		// Between the read and the next wait — while the orchestrator was busy
		// with something else — the agent ran a whole turn and went idle
		// again. No wait saw it working; the next one still reports it.
		conversation.log = [...conversation.log, told("e4")];
		conversation.state = "running";
		conversation.log = [...conversation.log, said("e5")];
		conversation.state = "none";
		conversation.log = [...conversation.log, said("e6")];
		const next = await viaSocket(
			service,
			["agent", "wait", "--any", "--timeout", "1"],
			coordinator,
		);
		expect(next.data).toMatchObject({
			reached: true,
			ready: [{ reasons: ["output"], unread: 2, since: "e3", cursor: "e6" }],
		});
		// It stays news until it is read, however many waits come first...
		expect(
			(
				await viaSocket(
					service,
					["agent", "wait", "--any", "--timeout", "1"],
					coordinator,
				)
			).data,
		).toMatchObject({ reached: true });
		// ...and another caller has its own reading.
		expect(
			(
				await viaSocket(
					service,
					["agent", "wait", "--any", "aaaa", "--timeout", "1"],
					callerFromOrigin("local\tw1\tnone"),
				)
			).data,
		).toMatchObject({ ready: [{ since: null, unread: 4 }] });
		// Read from the cursor the wait gave: everything since, then quiet.
		const read = await viaSocket(
			service,
			["agent", "read", "aaaa", "--since", "e3"],
			coordinator,
		);
		expect(read.data).toMatchObject({ cursor: "e6" });
		expect(
			(read.data as { entries: { id: string }[] }).entries.map(
				(entry) => entry.id,
			),
		).toEqual(["e4", "e5", "e6"]);
		expect(
			(
				await viaSocket(
					service,
					["agent", "wait", "--any", "--timeout", "1"],
					coordinator,
				)
			).data,
		).toMatchObject({ reached: false });
	});

	it("waits until an agent has news, polling, within the timeout", async () => {
		const { service, conversation, now } = setup();
		conversation.pending = [];
		await viaSocket(service, ["agent", "read", "aaaa"], coordinator);
		let polls = 0;
		const entries = conversation.entries.bind(conversation);
		conversation.entries = () => {
			polls += 1;
			if (polls === 3) {
				conversation.state = "none";
				conversation.log = [...conversation.log, said("e9")];
			}
			return entries();
		};
		const answer = await viaSocket(
			service,
			["agent", "wait", "--any", "--timeout", "60"],
			coordinator,
		);
		expect(answer.data).toMatchObject({
			reached: true,
			ready: [{ cursor: "e9" }],
		});
		expect(now()).toBe(1000);
	});

	it("tells a failure the caller has not seen", async () => {
		const { service, ports, conversation } = setup();
		conversation.pending = [];
		await viaSocket(service, ["agent", "read", "aaaa"], coordinator);
		withAgent(ports, "aaaa1111-0000", {
			status: "error",
			failure: { code: "conversation_failed", detail: undefined },
		});
		const answer = await viaSocket(
			service,
			["agent", "wait", "--any", "--until", "idle", "--timeout", "1"],
			coordinator,
		);
		expect(answer.data).toMatchObject({
			ready: [{ reasons: ["failure"], failure: "conversation_failed" }],
		});
	});

	it("is about the others: never the caller, nor a terminal agent", async () => {
		const { service, ports } = setup();
		const callerConversation = new FakeConversation();
		callerConversation.pending = [question];
		ports.conversations.set("bbbb2222-0000", callerConversation);
		const answer = await viaSocket(
			service,
			["agent", "wait", "--any"],
			coordinator,
		);
		expect(answer.data).toMatchObject({ agents: ["aaaa1111-0000"] });
		await expect(
			viaSocket(
				service,
				["agent", "wait", "--any", "Coordinator"],
				coordinator,
			),
		).rejects.toThrow(/自分自身を待てません/);
		await expect(
			viaSocket(service, ["agent", "wait", "--any", "Shell"], coordinator),
		).rejects.toThrow(/ターミナルのエージェントで.*--all/);
		await expect(
			viaSocket(
				service,
				["agent", "wait", "--any", "--workspace", "scratch"],
				coordinator,
			),
		).rejects.toThrow(/scratch に待てるほかの GUI エージェントはいません/);
		await expect(
			viaSocket(
				service,
				["agent", "wait", "--any", "aaaa", "--workspace", "w1"],
				coordinator,
			),
		).rejects.toThrow(/どちらか一方にしてください/);
	});

	it("says when one of them is gone", async () => {
		const { service, ports, conversation } = setup();
		conversation.pending = [];
		ports.spaces = ports.spaces.map((space) => ({
			...space,
			agents: space.agents.filter((one) => one.id !== "aaaa1111-0000"),
		}));
		const answer = await service
			.run(
				{
					verb: "agent-wait-many",
					mode: "any",
					agents: [],
					until: "any",
					timeoutSeconds: 5,
				},
				coordinator,
			)
			.catch((error: unknown) => error as Error);
		// Gone before the wait began: there is nobody to wait on.
		expect(answer).toBeInstanceOf(Error);
		const fresh = setup();
		fresh.conversation.pending = [];
		let polls = 0;
		const original = fresh.ports.workspaces.bind(fresh.ports);
		fresh.ports.workspaces = () => {
			polls += 1;
			const spaces = original();
			return polls < 3
				? spaces
				: spaces.map((space) => ({
						...space,
						agents: space.agents.filter((one) => one.id !== "aaaa1111-0000"),
					}));
		};
		const gone = await viaSocket(
			fresh.service,
			["agent", "wait", "--any", "aaaa"],
			coordinator,
		);
		expect(gone.data).toMatchObject({
			reached: true,
			gone: [{ agentId: "aaaa1111-0000" }],
		});
		expect(gone.message).toBe("Claude 1 (aaaa1111-0000) はいなくなりました。");
	});
});

describe("agent wait --all", () => {
	it("returns once every one is in the state, terminal agents included", async () => {
		const { service, ports } = setup();
		let polls = 0;
		const original = ports.workspaces.bind(ports);
		ports.workspaces = () => {
			polls += 1;
			const spaces = original();
			return polls < 4
				? spaces
				: spaces.map((space) => ({
						...space,
						agents: space.agents.map((one) => ({ ...one, status: "idle" })),
					}));
		};
		const answer = await viaSocket(
			service,
			["agent", "wait", "--all", "aaaa", "Shell", "--until", "idle"],
			coordinator,
		);
		expect(answer.data).toMatchObject({
			reached: true,
			agents: [
				{ agentId: "aaaa1111-0000", status: "idle", reached: true },
				{ agentId: "cccc3333-0000", status: "idle", reached: true },
			],
		});
	});

	it("says which are not there yet at the timeout", async () => {
		const { service } = setup();
		const answer = await viaSocket(
			service,
			["agent", "wait", "--all", "--until", "idle", "--timeout", "3"],
			coordinator,
		);
		expect(answer.data).toMatchObject({ reached: false });
		expect(answer.message).toContain(
			"3 秒待ちましたが、まだそろっていません (until idle):",
		);
		expect(answer.message).toContain("- Claude 1 (aaaa1111-0000): working");
		expect(answer.message).toContain("  Shell (cccc3333-0000): idle");
	});
});

describe("agent show", () => {
	it("gives one agent's state in one call, with a stable --json shape", async () => {
		const { service, ports, conversation, advance } = setup();
		conversation.reported = {
			inputTokens: undefined,
			outputTokens: undefined,
			cachedInputTokens: undefined,
			contextTokens: 50_000,
			contextWindow: 200_000,
			costUsd: undefined,
			rateLimits: undefined,
		};
		withAgent(ports, "aaaa1111-0000", {
			activity: "Running tests",
			promptCache: {
				ttlSeconds: 300,
				ttlKnown: true,
				expiresAt: 400_000,
				hitRatio: 0.9,
				requests: 3,
				misses: 1,
				recacheTokens: 1000,
			},
		});
		await viaSocket(service, ["agent", "list"], coordinator);
		advance(90_000);
		withAgent(ports, "aaaa1111-0000", { status: "waiting" });
		await viaSocket(service, ["agent", "list"], coordinator);
		advance(30_000);
		const answer = await viaSocket(
			service,
			["--json", "agent", "show", "aaaa"],
			coordinator,
		);
		expect(answer.data).toEqual({
			agentId: "aaaa1111-0000",
			name: "Claude 1",
			kind: "claude",
			profile: "claude",
			presentation: "gui",
			meta: {},
			managed: false,
			model: null,
			chosenModel: null,
			profileModel: null,
			workspace: { id: "w1", name: "app", root: "/src/app" },
			status: "waiting",
			statusSince: "1970-01-01T00:01:30.000Z",
			lastActivityAt: "1970-01-01T00:01:30.000Z",
			task: null,
			activity: "Running tests",
			asleep: false,
			turn: "running",
			control: "running",
			failure: null,
			requests: {
				questions: 1,
				permissions: 1,
				open: [
					expect.objectContaining({ id: "req-1", answerable: true }),
					expect.objectContaining({
						id: "req-2",
						kind: "tool",
						answerable: false,
						text: expect.stringContaining(
							"(マスターが答えるもの: そのエスカレーションに答えがあれば、リーダーが --option <n> で渡します)",
						),
					}),
				],
			},
			unread: { entries: 2, since: null, cursor: "e3" },
			context: { tokens: 50_000, window: 200_000, percent: 25 },
			promptCache: {
				ttlSeconds: 300,
				expiresAt: "1970-01-01T00:06:40.000Z",
				cold: false,
				hitRatio: 0.9,
				misses: 1,
				autoCompactAt: null,
			},
			invariant: null,
		});
		expect(answer.message.split("\n")).toEqual([
			"Claude 1 (aaaa1111-0000)  claude/gui, profile claude, in app (/src/app)",
			"status    waiting for 30s (since 1970-01-01T00:01:30.000Z), turn running",
			"activity  Running tests (最後の変化は 30s 前)",
			"requests  質問 req-1, tool req-2 (DevHub で答えるもの)",
			"unread    まだ読んでいない項目 2 件。cursor e3",
			"context   50000 / 200000 tokens (25%)",
			"cache     1970-01-01T00:06:40.000Z まで warm (TTL 300s)、ヒット 90%、ミス 1 回",
		]);
	});

	it("says why it broke, and has nothing to say of a terminal agent's transcript", async () => {
		const { service, conversation } = setup();
		conversation.state = "broken";
		conversation.broken = "protocol_mismatch: line 3";
		const broken = await viaSocket(
			service,
			["agent", "show", "aaaa"],
			undefined,
		);
		expect(broken.data).toMatchObject({
			turn: "broken",
			failure: "broken: protocol_mismatch: line 3",
		});
		expect(broken.message).toContain("failure   broken: protocol_mismatch");
		const shell = await viaSocket(
			service,
			["agent", "show", "Shell"],
			undefined,
		);
		expect(shell.data).toMatchObject({
			presentation: "tui",
			turn: null,
			requests: null,
			unread: null,
			context: null,
			promptCache: null,
		});
	});

	it("is each row's state in agent list --json", async () => {
		const { service } = setup();
		const answer = await viaSocket(
			service,
			["--json", "agent", "list"],
			undefined,
		);
		const rows = (answer.data as { agents: { id: string; state: unknown }[] })
			.agents;
		expect(rows.map((row) => row.id)).toEqual([
			"aaaa1111-0000",
			"bbbb2222-0000",
			"cccc3333-0000",
		]);
		expect(rows[0]!.state).toEqual(
			(await viaSocket(service, ["agent", "show", "aaaa"], undefined)).data,
		);
	});
});

const PAST: Record<string, TellPastSession[]> = {
	claude: [
		{
			id: "c1aa-0001",
			title: "Fix the login timeout",
			updatedAt: 8 * 3_600_000,
			cwd: "/src/app",
			branch: "12-fix",
			resumableHere: true,
		},
		{
			id: "c2bb-0002",
			title: "",
			agentName: "API",
			updatedAt: 5 * 3_600_000,
			cwd: "/src/app-13-api",
			branch: "13-api",
			resumableHere: false,
			worktree: { root: "/src/app-13-api", branch: "13-api", present: false },
		},
		{
			id: "c3cc-0003",
			title: "Elsewhere",
			updatedAt: undefined,
			cwd: "/tmp/other",
			branch: undefined,
			resumableHere: false,
		},
	],
	codex: [
		{
			id: "x1dd-0001",
			title: "Refactor the store",
			updatedAt: 9 * 3_600_000,
			cwd: "/src/app",
			branch: undefined,
			resumableHere: true,
		},
	],
};

describe("agent read, long entries", () => {
	const LONG = "x".repeat(12_340);
	function withLong() {
		const made = setup();
		made.conversation.pending = [];
		made.conversation.state = "none";
		made.conversation.log = [
			...made.conversation.log,
			{
				kind: "assistant",
				id: "e4" as EntryId,
				parent: null,
				blocks: [{ kind: "text", markdown: LONG }],
				streaming: false,
			},
			{
				kind: "tool",
				id: "e5",
				parent: null,
				tool: "Bash",
				title: "make test",
				status: "completed",
				output: [
					{
						kind: "command",
						exitCode: 1,
						output: "1 failed",
						stderr: "boom",
						interrupted: false,
					},
				],
			} as unknown as TranscriptEntry,
		];
		return made;
	}

	it("says what it clipped, and how to read it whole", async () => {
		const { service } = withLong();
		const answer = await viaSocket(
			service,
			["agent", "read", "aaaa"],
			coordinator,
		);
		const lines = answer.message.split("\n");
		expect(lines).toContain(
			`${"x".repeat(2000)}… (省略。全 12,340 文字: devhub --tell agent read aaaa1111-0000 --entry e4)`,
		);
		expect(lines).toContain(
			"[Bash] make test (completed) (省略。全 60 文字: devhub --tell agent read aaaa1111-0000 --entry e5)",
		);
		expect(lines).toContain("On it.");
		expect(answer.data).toMatchObject({
			entries: expect.arrayContaining([
				{
					id: "e2",
					kind: "assistant",
					text: "On it.",
					truncated: false,
					length: 6,
				},
				{
					id: "e4",
					kind: "assistant",
					text: `${"x".repeat(2000)}…`,
					truncated: true,
					length: 12_340,
				},
			]),
		});
	});

	it("gives every entry whole with --full, and one with --entry", async () => {
		const { service } = withLong();
		const full = await viaSocket(
			service,
			["agent", "read", "aaaa", "--full", "--last", "2"],
			coordinator,
		);
		expect(full.message).toContain(LONG);
		expect(full.message).toContain(
			"[Bash] make test (completed)\n1 failed\n[stderr]\nboom\n[exit 1]",
		);
		expect(full.message).not.toContain("truncated");
		expect(full.data).toMatchObject({
			entries: [
				{ id: "e4", text: LONG, truncated: false, length: 12_340 },
				{ id: "e5", truncated: false },
			],
		});
		const one = await viaSocket(
			service,
			["agent", "read", "aaaa", "--entry", "e4"],
			coordinator,
		);
		expect(one.message).toBe(LONG);
		expect(one.data).toMatchObject({
			entry: { id: "e4", text: LONG, truncated: false, length: 12_340 },
		});
		await expect(
			viaSocket(
				service,
				["agent", "read", "aaaa", "--entry", "nope"],
				coordinator,
			),
		).rejects.toThrow(/項目 "nope" はありません/);
		expect(
			parseTellArguments(["agent", "read", "a", "--entry", "e1", "--full"]),
		).toMatchObject({ kind: "invalid" });
	});

	it("moves no cursor for --entry: what was read stays read, what was not stays news", async () => {
		const { service, conversation } = withLong();
		await viaSocket(service, ["agent", "read", "aaaa"], coordinator);
		// Reading an old entry whole does not make the newer ones unread...
		await viaSocket(
			service,
			["agent", "read", "aaaa", "--entry", "e2"],
			coordinator,
		);
		expect(
			(
				await viaSocket(
					service,
					["agent", "wait", "--any", "--timeout", "1"],
					coordinator,
				)
			).data,
		).toMatchObject({ reached: false });
		// ...and reading one does not mark what came after it as read.
		conversation.log = [...conversation.log, said("e6")];
		await viaSocket(
			service,
			["agent", "read", "aaaa", "--entry", "e6"],
			coordinator,
		);
		expect(
			(
				await viaSocket(
					service,
					["agent", "wait", "--any", "--timeout", "1"],
					coordinator,
				)
			).data,
		).toMatchObject({ reached: true, ready: [{ since: "e5", cursor: "e6" }] });
	});
});

describe("session list and agent resume", () => {
	function withSessions() {
		const made = setup();
		made.advance(10 * 3_600_000);
		made.ports.past.set("claude", PAST["claude"]!);
		made.ports.past.set("codex", PAST["codex"]!);
		return made;
	}

	it("lists the picker's earlier sessions, newest first across profiles", async () => {
		const { service, ports } = withSessions();
		const answer = await viaSocket(
			service,
			["session", "list", "--workspace", "w1", "--limit", "3"],
			coordinator,
		);
		expect(ports.calls).toEqual(["sessions w1 claude", "sessions w1 codex"]);
		expect(answer.message.split("\n")).toEqual([
			'x1dd-0001  codex  1h 前  "Refactor the store"',
			'c1aa-0001  claude  2h 前  "Fix the login timeout"  branch 12-fix',
			'c2bb-0002  claude  5h 前  ""  (API)  worktree /src/app-13-api (13-api)、なし: 再開で作り直します',
			"(ほかに 1 件: --limit)",
		]);
		expect(answer.data).toMatchObject({
			workspaceId: "w1",
			more: 1,
			sessions: [
				{ id: "x1dd-0001", profile: "codex", resumable: true },
				{ id: "c1aa-0001", branch: "12-fix", worktree: null },
				{
					id: "c2bb-0002",
					agentName: "API",
					worktree: { root: "/src/app-13-api", present: false },
					resumable: true,
				},
			],
		});
	});

	it("defaults to the caller's workspace, takes one profile, and says what could not be read", async () => {
		const { service, ports } = withSessions();
		ports.past.set("codex", new Error("codex is not installed"));
		const answer = await viaSocket(service, ["session", "list"], self);
		expect(ports.calls[0]).toBe("sessions w1 claude");
		expect(answer.message).toContain(
			"(codex のセッションを読めませんでした: codex is not installed)",
		);
		expect(answer.message).toContain('"Elsewhere"  in /tmp/other  not open');
		ports.calls = [];
		await viaSocket(service, ["session", "list", "--profile", "claude"], self);
		expect(ports.calls).toEqual(["sessions w1 claude"]);
		await expect(
			viaSocket(service, ["session", "list", "--profile", "nope"], self),
		).rejects.toThrow(/プロファイル 'nope' はありません/);
		await expect(
			viaSocket(service, ["session", "list"], undefined),
		).rejects.toThrow(/ここでは --workspace <w> を付けてください/);
	});

	it("resumes one in a new GUI agent, the picker's way, by id or a prefix", async () => {
		const { service, ports } = withSessions();
		const answer = await viaSocket(
			service,
			["agent", "resume", "c2bb", "--workspace", "w1", "--name", "API again"],
			coordinator,
		);
		expect(ports.calls).toEqual([
			"sessions w1 claude",
			"sessions w1 codex",
			"resume w1 claude c2bb-0002",
			"rename resumed-agent API again",
		]);
		expect(answer.message).toBe(
			'エージェント resumed-agent (claude) が /src/app-13-api で "API" (c2bb-0002) を続けます。',
		);
		ports.calls = [];
		await viaSocket(service, ["agent", "resume", "x1dd-0001"], self);
		expect(ports.calls.at(-1)).toBe("resume w1 codex x1dd-0001");
	});

	/** PAST with metadata kept for two stopped sessions and a running one. */
	function withMeta() {
		const made = withSessions();
		const [login, api, elsewhere] = PAST["claude"]!;
		made.ports.past.set("claude", [
			{ ...login!, meta: { parent: "orch-1", issue: "12" } },
			{ ...api!, meta: { parent: "orch-1" } },
			{ ...elsewhere!, meta: { parent: "orch-2" }, liveAgentId: "aaaa1111" },
		]);
		return made;
	}

	it("lists a stopped agent's metadata with its session, and filters by it", async () => {
		const { service } = withMeta();
		const all = await viaSocket(service, ["session", "list"], self);
		expect(all.message).toContain(
			'c1aa-0001  claude  2h 前  "Fix the login timeout"  branch 12-fix  parent=orch-1 issue=12',
		);
		expect(all.message).toContain(
			"エージェント aaaa1111 で動作中  parent=orch-2",
		);
		expect(all.data).toMatchObject({
			sessions: expect.arrayContaining([
				expect.objectContaining({
					id: "x1dd-0001",
					meta: {},
					liveAgentId: null,
				}),
				expect.objectContaining({
					id: "c1aa-0001",
					meta: { parent: "orch-1", issue: "12" },
				}),
				expect.objectContaining({ id: "c3cc-0003", liveAgentId: "aaaa1111" }),
			]),
		});
		const one = await viaSocket(
			service,
			["session", "list", "--meta", "parent=orch-1", "--meta", "issue=12"],
			self,
		);
		expect(
			(one.data as { sessions: { id: string }[] }).sessions.map((s) => s.id),
		).toEqual(["c1aa-0001"]);
		const two = await viaSocket(
			service,
			["session", "list", "--meta", "parent=orch-1", "--limit", "1"],
			self,
		);
		expect(two.data).toMatchObject({
			sessions: [{ id: "c1aa-0001" }],
			more: 1,
		});
		const none = await viaSocket(
			service,
			["session", "list", "--meta", "parent=nobody"],
			self,
		);
		expect(none.message).toBe(
			"/src/app に parent=nobody を持つ以前のセッションはありません。",
		);
	});

	it("gives a resumed session's metadata and name back to the new agent", async () => {
		const { service, ports } = withMeta();
		const answer = await viaSocket(
			service,
			["agent", "resume", "c2bb", "--workspace", "w1"],
			coordinator,
		);
		expect(ports.calls.slice(2)).toEqual([
			"resume w1 claude c2bb-0002",
			"rename resumed-agent API",
			"meta resumed-agent parent orch-1",
		]);
		expect(answer.message).toBe(
			'エージェント resumed-agent (claude) が /src/app-13-api で "API" (c2bb-0002) を続けます (parent=orch-1)。',
		);
		expect(answer.data).toMatchObject({
			name: "API",
			meta: { parent: "orch-1" },
		});
	});

	it("edits a stopped session's metadata, checked as an agent's is", async () => {
		const { service, ports } = withMeta();
		const set = await viaSocket(
			service,
			["session", "meta", "c1aa", "set", "status", "needs", "review"],
			self,
		);
		expect(ports.calls.at(-1)).toBe(
			"session-meta claude c1aa-0001 status needs review",
		);
		expect(set.message.split("\n")).toEqual([
			"parent=orch-1",
			"issue=12",
			"status=needs review",
		]);
		const unset = await viaSocket(
			service,
			[
				"session",
				"meta",
				"c1aa-0001",
				"--profile",
				"claude",
				"unset",
				"status",
			],
			self,
		);
		expect(unset.data).toMatchObject({
			session: "c1aa-0001",
			meta: { parent: "orch-1", issue: "12" },
		});
		// The item linkage is set by hand only as an item URL.
		await expect(
			viaSocket(
				service,
				[
					"session",
					"meta",
					"c1aa-0001",
					"--profile",
					"claude",
					"set",
					"issue",
					"12",
				],
				self,
			),
		).rejects.toThrow(/issue= にはエージェントを始めた項目の URL を/u);
		const list = await viaSocket(
			service,
			["session", "meta", "x1dd-0001"],
			self,
		);
		expect(list.message).toBe(
			"セッション x1dd-0001 にはメタデータがありません。",
		);
		await expect(
			viaSocket(service, ["session", "meta", "c3cc", "set", "a", "b"], self),
		).rejects.toThrow(
			/いま動いているエージェント aaaa1111 のものです。agent meta aaaa1111 を使ってください/,
		);
		expect(
			parseTellArguments(["session", "meta", "c1aa", "set", "1bad", "x"]),
		).toMatchObject({
			kind: "invalid",
			message: /メタデータのキーにできません/,
		});
		expect(
			parseTellArguments(["session", "meta", "c1aa", "set", "k", "a\u0007"]),
		).toMatchObject({ kind: "invalid", message: /one line of text/ });
		expect(
			parseTellArguments(["session", "list", "--meta", "nokey"]),
		).toMatchObject({
			kind: "invalid",
		});
	});

	it("refuses a session whose folder is gone for good, and one it cannot tell apart", async () => {
		const { service, ports } = withSessions();
		await expect(
			viaSocket(service, ["agent", "resume", "c3cc-0003"], self),
		).rejects.toThrow(
			/が動いた \/tmp\/other は local にもうなく、DevHub が見つけられるクローン/,
		);
		ports.past.set("codex", [
			...PAST["codex"]!,
			{ ...PAST["codex"]![0]!, id: "x1dd-0002" },
		]);
		await expect(
			viaSocket(service, ["agent", "resume", "x1dd"], self),
		).rejects.toThrow(/で始まるセッションの id が複数あります/);
		await expect(
			viaSocket(service, ["agent", "resume", "zzzz"], self),
		).rejects.toThrow(/以前のセッション "zzzz" はありません/);
		expect(ports.calls.filter((call) => call.startsWith("resume"))).toEqual([]);
	});
});

describe("session list and agent resume beyond the caller's workspace", () => {
	/** w1 at /src/app, w2 at /src/api; sessions of other folders besides. */
	function withFolders() {
		const made = setup();
		made.advance(10 * 3_600_000);
		made.ports.past.set("claude", PAST["claude"]!);
		made.ports.spaces = [
			...made.ports.spaces,
			workspace({
				id: "w2",
				name: "api",
				root: "/src/api",
				selected: false,
				branch: "main",
				agents: [],
			}),
		];
		const tools: TellPastSession = {
			id: "c4dd-0004",
			title: "Tidy the tools",
			updatedAt: 7 * 3_600_000,
			cwd: "/src/tools",
			branch: "main",
			resumableHere: true,
			meta: { parent: "orch-1" },
		};
		const api: TellPastSession = {
			id: "c5ee-0005",
			title: "Rate limits",
			updatedAt: 6 * 3_600_000,
			cwd: "/src/api",
			branch: "main",
			resumableHere: false,
			meta: { parent: "orch-1" },
		};
		const gone: TellPastSession = {
			id: "c6ff-0006",
			title: "Old worktree",
			updatedAt: 4 * 3_600_000,
			cwd: "/src/api_14-retry",
			branch: "14-retry",
			resumableHere: false,
		};
		made.ports.pastIn.set("here /src/tools claude", [tools]);
		// Listed from another folder, the CLI resumes these only in their own.
		const everywhere = [
			PAST["claude"]![0]!,
			{ ...tools, resumableHere: false },
			api,
			gone,
		];
		made.ports.pastIn.set("everywhere /src/app claude", everywhere);
		made.ports.pastIn.set("everywhere /scratch/today claude", everywhere);
		made.ports.paths.set("/src/tools", "directory");
		made.ports.paths.set("/src/api", "directory");
		return { ...made, tools, api, gone };
	}

	it("lists an open workspace's, a closed folder's, and every folder's, each row with its folder and whether it is open", async () => {
		const { service, ports } = withFolders();
		const other = await viaSocket(
			service,
			["session", "list", "--workspace", "w2"],
			self,
		);
		expect(ports.calls).toEqual(["sessions w2 claude", "sessions w2 codex"]);
		expect(other.data).toMatchObject({ scope: "workspace", workspaceId: "w2" });

		ports.calls = [];
		const folder = await viaSocket(
			service,
			["session", "list", "--workspace", "/src/tools/"],
			self,
		);
		expect(ports.calls).toEqual([
			"sessions-in here local:/src/tools claude",
			"sessions-in here local:/src/tools codex",
		]);
		expect(folder.message).toBe(
			'c4dd-0004  claude  3h 前  "Tidy the tools"  branch main  parent=orch-1',
		);
		expect(folder.data).toMatchObject({
			scope: "folder",
			workspaceId: null,
			folder: "/src/tools",
			sessions: [
				{ id: "c4dd-0004", folder: "/src/tools", openWorkspaceId: null },
			],
		});
		// An open folder is its workspace's listing.
		ports.calls = [];
		await viaSocket(
			service,
			["session", "list", "--workspace", "/src/api"],
			self,
		);
		expect(ports.calls[0]).toBe("sessions w2 claude");

		ports.calls = [];
		const all = await viaSocket(service, ["session", "list", "--all"], self);
		expect(ports.calls).toEqual([
			"sessions-in everywhere local:/src/app claude",
			"sessions-in everywhere local:/src/app codex",
		]);
		expect(all.message.split("\n")).toEqual([
			'c1aa-0001  claude  2h 前  "Fix the login timeout"  branch 12-fix  in /src/app  open as w1',
			'c4dd-0004  claude  3h 前  "Tidy the tools"  branch main  in /src/tools  not open  parent=orch-1',
			'c5ee-0005  claude  4h 前  "Rate limits"  branch main  in /src/api  open as w2  parent=orch-1',
			'c6ff-0006  claude  6h 前  "Old worktree"  branch 14-retry  in /src/api_14-retry  not open',
		]);
		expect(all.data).toMatchObject({
			scope: "all",
			workspaceId: null,
			sessions: [
				{ id: "c1aa-0001", openWorkspaceId: "w1" },
				{ id: "c4dd-0004", openWorkspaceId: null },
				{ id: "c5ee-0005", folder: "/src/api", openWorkspaceId: "w2" },
				{ id: "c6ff-0006", folder: "/src/api_14-retry" },
			],
		});
		const tagged = await viaSocket(
			service,
			["session", "list", "--all", "--meta", "parent=orch-1", "--limit", "1"],
			self,
		);
		expect(tagged.data).toMatchObject({
			sessions: [{ id: "c4dd-0004" }],
			more: 1,
		});
		const none = await viaSocket(
			service,
			["session", "list", "--workspace", "/src/tools", "--meta", "parent=x"],
			self,
		);
		expect(none.message).toBe(
			"/src/tools (開いていない) に parent=x を持つ以前のセッションはありません。",
		);
		await expect(
			viaSocket(
				service,
				["session", "list", "--workspace", "/src/nowhere"],
				self,
			),
		).rejects.toThrow(
			/\/src\/nowhere は、この devhub が動くマシン local にありません/,
		);
		expect(
			parseTellArguments(["session", "list", "--all", "--workspace", "w1"]),
		).toMatchObject({ kind: "invalid", message: /give one/ });
		expect(parseTellArguments(["session", "list", "--all"])).toMatchObject({
			kind: "tell",
			command: { verb: "session-list", all: true, limit: 20 },
		});
		expect(
			parseTellArguments([
				"agent",
				"resume",
				"c4dd",
				"--workspace",
				"/src/tools",
			]),
		).toMatchObject({
			command: { verb: "agent-resume", workspace: "/src/tools" },
		});
	});

	it("resumes a session of another open workspace there, focusing nothing", async () => {
		const { service, ports } = withFolders();
		const answer = await viaSocket(
			service,
			["agent", "resume", "c5ee", "--profile", "claude"],
			self,
		);
		expect(ports.calls).toEqual([
			"sessions w1 claude",
			"sessions-in everywhere local:/src/app claude",
			"resume w2 claude c5ee-0005",
			"meta resumed-agent parent orch-1",
		]);
		expect(answer.message).toContain(
			'/src/api で "Rate limits" (c5ee-0005) を続けます',
		);
		expect(ports.calls.some((call) => call.startsWith("focus"))).toBe(false);
	});

	it("opens a closed folder unfocused and resumes in it, its meta and name given back", async () => {
		const { service, ports } = withFolders();
		const before = ports.spaces.map((one) => [one.id, one.selected]);
		const answer = await viaSocket(
			service,
			["agent", "resume", "c4dd-0004", "--name", "tools"],
			coordinator,
		);
		expect(ports.calls).toEqual([
			"sessions scratch-id claude",
			"sessions scratch-id codex",
			"sessions-in everywhere local:/scratch/today claude",
			"sessions-in everywhere local:/scratch/today codex",
			"resume-in local:/src/tools claude c4dd-0004",
			"rename resumed-agent tools",
			"meta resumed-agent parent orch-1",
		]);
		expect(answer.data).toMatchObject({
			agentId: "resumed-agent",
			root: "/src/tools",
			name: "tools",
			meta: { parent: "orch-1" },
		});
		// Opened in the Sidebar, unselected; nothing else moved.
		expect(ports.spaces.map((one) => [one.id, one.selected])).toEqual([
			...before,
			["opened-3", false],
		]);
		expect(ports.calls.some((call) => call.startsWith("focus"))).toBe(false);
		// --workspace <path> looks there directly.
		ports.calls = [];
		ports.spaces = ports.spaces.filter((one) => one.id !== "opened-3");
		await viaSocket(
			service,
			["agent", "resume", "c4dd", "--workspace", "/src/tools"],
			self,
		);
		expect(ports.calls.slice(0, 3)).toEqual([
			"sessions-in here local:/src/tools claude",
			"sessions-in here local:/src/tools codex",
			"resume-in local:/src/tools claude c4dd-0004",
		]);
	});

	it("checks a gone worktree out again from its clone, then opens and resumes it", async () => {
		const { service, ports } = withFolders();
		const answer = await viaSocket(
			service,
			["agent", "resume", "c6ff", "--profile", "claude"],
			self,
		);
		expect(ports.calls.at(-1)).toBe(
			"resume-in local:/src/api claude c6ff-0006 worktree /src/api_14-retry (gone)",
		);
		expect(answer.message).toContain("/src/api_14-retry で");
		// A listing told about the clone places it itself: resumed from there.
		ports.calls = [];
		ports.pastIn.set("here /src/tools claude", [
			{
				id: "c7aa-0007",
				title: "Tools worktree",
				updatedAt: 1,
				cwd: "/src/tools_15-x",
				branch: "15-x",
				resumableHere: false,
				worktree: { root: "/src/tools_15-x", branch: "15-x", present: false },
			},
		]);
		await viaSocket(
			service,
			["agent", "resume", "c7aa", "--workspace", "/src/tools"],
			self,
		);
		expect(ports.calls).toContain(
			"resume-in local:/src/tools claude c7aa-0007 worktree /src/tools_15-x (gone)",
		);
		// No branch recorded: made again all the same, on a branch cut anew
		// (named after its folder, `sessionWorktree.ts`).
		ports.pastIn.set("everywhere /src/app claude", [
			{
				...PAST["claude"]![0]!,
				id: "c8bb-0008",
				cwd: "/src/api_16-y",
				branch: undefined,
				resumableHere: false,
			},
		]);
		await viaSocket(
			service,
			["agent", "resume", "c8bb", "--profile", "claude"],
			self,
		);
		expect(ports.calls.at(-1)).toBe(
			"resume-in local:/src/api claude c8bb-0008 worktree /src/api_16-y (gone)",
		);
	});

	it("refuses a target more than one clone could take, naming them, and resumes with --workspace", async () => {
		const { service, ports } = withFolders();
		// /src/my and /src/my_app both name /src/my_app_17-z as a worktree of theirs.
		ports.paths.set("/src/my", "directory");
		ports.paths.set("/src/my_app", "directory");
		ports.pastIn.set("everywhere /src/app claude", [
			{
				id: "c9cc-0009",
				title: "Which clone",
				updatedAt: 1,
				cwd: "/src/my_app_17-z",
				branch: "17-z",
				resumableHere: false,
			},
		]);
		const refused = viaSocket(
			service,
			["agent", "resume", "c9cc", "--profile", "claude"],
			self,
		);
		await expect(refused).rejects.toThrow(
			"--workspace を付けてください: セッション c9cc-0009 が動いた /src/my_app_17-z はもうなく、チェックアウトし直せるクローンが複数あります:\n  --workspace /src/my\n  --workspace /src/my_app",
		);
		expect(ports.calls.filter((call) => call.startsWith("resume"))).toEqual([]);
		ports.pastIn.set("here /src/my_app claude", [
			{
				id: "c9cc-0009",
				title: "Which clone",
				updatedAt: 1,
				cwd: "/src/my_app_17-z",
				branch: "17-z",
				resumableHere: false,
				worktree: { root: "/src/my_app_17-z", branch: "17-z", present: false },
			},
		]);
		await viaSocket(
			service,
			[
				"agent",
				"resume",
				"c9cc",
				"--workspace",
				"/src/my_app",
				"--profile",
				"claude",
			],
			self,
		);
		expect(ports.calls.at(-1)).toBe(
			"resume-in local:/src/my_app claude c9cc-0009 worktree /src/my_app_17-z (gone)",
		);
	});

	it("follows its own guidance: --workspace <clone> resumes a gone worktree's session the clone's listing does not have (#291)", async () => {
		const { service, ports } = withFolders();
		ports.paths.set("/src/my", "directory");
		ports.paths.set("/src/my_app", "directory");
		// Removed outside DevHub: the clone's listing does not have it, the
		// listing of every folder does.
		ports.pastIn.set("everywhere /src/app claude", [
			{
				id: "c9cc-0009",
				title: "Which clone",
				updatedAt: 1,
				cwd: "/src/my_app_17-z",
				branch: "17-z",
				resumableHere: false,
			},
		]);
		await expect(
			viaSocket(
				service,
				["agent", "resume", "c9cc", "--profile", "claude"],
				self,
			),
		).rejects.toThrow(/--workspace を付けてください/);
		await viaSocket(
			service,
			[
				"agent",
				"resume",
				"c9cc",
				"--workspace",
				"/src/my_app",
				"--profile",
				"claude",
			],
			self,
		);
		expect(ports.calls.at(-1)).toBe(
			"resume-in local:/src/my_app claude c9cc-0009 worktree /src/my_app_17-z (gone)",
		);
	});
});

describe("no command line answers a permission prompt", () => {
	/** Every verb with a way into another agent, aimed at Claude 1's permission prompt. */
	const LINES: readonly (readonly string[])[] = [
		["agent", "answer", "aaaa", "req-2", "--option", "1"],
		["agent", "answer", "aaaa", "req-2", "--text", "allow"],
		["agent", "answer", "aaaa", "req-2", "--allow"],
		["agent", "answer", "aaaa", "req-2", "--deny"],
		["agent", "send", "aaaa", "--text", "yes, allow it"],
		["agent", "interrupt", "aaaa"],
		["agent", "read", "aaaa"],
		["agent", "requests", "aaaa"],
		["agent", "show", "aaaa"],
		["agent", "wait", "aaaa", "--timeout", "1"],
		["agent", "wait", "--any", "--timeout", "1"],
		["agent", "wait", "--any", "aaaa", "--until", "waiting", "--timeout", "1"],
		["agent", "wait", "--all", "--timeout", "1"],
		["agent", "stop", "aaaa"],
		["agent", "restart", "aaaa"],
		["session", "list", "--workspace", "w1"],
		["agent", "resume", "c1aa-0001", "--workspace", "w1"],
		["agent", "list"],
		["command", "list"],
		["run", "next_agent"],
		["focus", "aaaa"],
		["notify", "allow req-2"],
	];

	it("through answer, run, or any of the orchestration commands", async () => {
		const { service, ports, conversation } = setup();
		ports.past.set("claude", PAST["claude"]!);
		for (const line of LINES) {
			try {
				await viaSocket(service, line, coordinator);
			} catch {
				// A refusal is what some of these are for.
			}
		}
		expect(conversation.answered).toEqual([]);
		expect(conversation.pending.map((request) => request.id)).toContain(
			"req-2",
		);
		// What the CLI refuses before anything is sent.
		expect(
			parseTellArguments(["agent", "answer", "a", "r", "--allow"]),
		).toEqual({
			kind: "invalid",
			message:
				"--allow と --deny はオプションではありません。許可の確認には選択肢の番号 (--option <n>、agent requests の番号) で答え、答えるのはマスターの答えを渡すリーダーだけです。",
		});
	});

	it("refuses every kind of request that is not a question, the person not having answered it", async () => {
		const { service, conversation } = setup();
		const subjects: PendingRequest["subject"][] = [
			permission.subject,
			{
				kind: "command",
				command: "rm -rf /",
				cwd: undefined,
				reason: undefined,
			},
			{ kind: "file-change", files: [], reason: undefined },
		] as PendingRequest["subject"][];
		for (const [index, subject] of subjects.entries()) {
			const id = `perm-${String(index)}` as RequestId;
			conversation.pending = [{ ...permission, id, subject }];
			await expect(
				viaSocket(
					service,
					["agent", "answer", "aaaa", id, "--option", "1"],
					coordinator,
				),
			).rejects.toThrow(
				/は権限の確認です。ツールを実行してよいかはマスターが決めます/,
			);
		}
		expect(conversation.answered).toEqual([]);
	});

	it("has two calls that answer anything: a question's, and a permission prompt's behind the person's own answer", () => {
		const source = readFileSync(
			new URL("./service.ts", import.meta.url),
			"utf8",
		);
		// `this.answer(` is the verb's own method; any other `.answer(` reaches an agent.
		const calls = [...source.matchAll(/(?<!this)\.answer\(/gu)].map(
			(one) => one.index,
		);
		expect(calls).toHaveLength(2);
		const permission = source.indexOf("private async answerPermission(");
		expect(permission).toBeGreaterThan(0);
		const [question, prompt] = calls as [number, number];
		// The question's, behind the questions-only check, outside the
		// permission path.
		const guard = source.indexOf('request.subject.kind !== "question"');
		expect(guard).toBeGreaterThan(0);
		expect(guard).toBeLessThan(question);
		expect(question < permission || question > prompt).toBe(true);
		// The permission prompt's: only the leader's, only past the person's
		// own answer to the escalation raised for it.
		const body = source.slice(permission, prompt);
		expect(body).toContain(
			"this.callerIsOrchestrator() || this.callerIsFork()",
		);
		expect(body).toContain("one.answer?.by === undefined");
		expect(body).toContain('one.state === "answered"');
	});

	it("has no command-line command that answers a request", () => {
		expect(
			COMMANDS.filter((command) =>
				/answer|approv|allow|permission|deny|accept|grant/iu.test(
					`${command.id} ${command.label}`,
				),
			).map((command) => command.id),
		).toEqual([]);
	});
});

/** `issue assign` with every choice named. */
const ASSIGNED_ISSUE = "https://github.com/o/r/issues/7";
const FULL_ASSIGN = [
	"issue",
	"assign",
	ASSIGNED_ISSUE,
	"--repo",
	"https://github.com/o/r",
	"--branch",
	"7-fix",
	"--profile",
	"claude",
	"--managed",
	"--action",
	"issue_assignment",
	"--meta",
	"role=implementer",
	// The orchestrator's side names the worktree's folder and the agent.
	"--worktree-name",
	"r_7-fix",
	"--name",
	"7 fix",
];

function assignTo(task: number): string[] {
	return [...FULL_ASSIGN, "--task", String(task), "--primary"];
}

describe("no --tell call opens a picker", () => {
	it("refuses a command-line command that would put a picker or a question up, naming the command to use", async () => {
		const { service, ports } = setup();
		const commands = ports.commands.bind(ports);
		ports.commands = () => [
			...commands(),
			...COMMANDS.filter((command) =>
				[
					"add_agent",
					"open_issue_picker",
					"rename_selection",
					"close_workspace",
					"import_from_browser",
					"save_clipboard_as_secret",
					"migrate_secrets",
				].includes(command.id),
			).map((command) => ({
				id: command.id,
				label: command.label,
				category: command.category,
				available: true,
			})),
		];
		await expect(
			viaSocket(service, ["run", "add_agent"], coordinator),
		).rejects.toThrow(
			/DevHub のウィンドウで選択や質問を出すもので、コマンドラインからはしません。agent new/u,
		);
		await expect(
			viaSocket(service, ["run", "open_issue_picker"], coordinator),
		).rejects.toThrow(/issue assign <url> を使ってください/u);
		await expect(
			viaSocket(service, ["run", "rename_selection"], coordinator),
		).rejects.toThrow(
			/エージェントなら agent rename <a> <name>、画面のタブなら pane tab rename <name>/u,
		);
		await expect(
			viaSocket(service, ["run", "close_workspace"], coordinator),
		).rejects.toThrow(/DevHub のウィンドウで選択や質問を出すもので/u);
		// The person's own browser's cookies and passwords: never an Agent's to bring in.
		await expect(
			viaSocket(service, ["run", "import_from_browser"], coordinator),
		).rejects.toThrow(
			/Cookie とパスワードの取り込みは、マスター本人が DevHub でプロファイルとサイトを選び/u,
		);
		// DevHub's secret store: the person's, from the window or a terminal.
		await expect(
			viaSocket(service, ["run", "save_clipboard_as_secret"], coordinator),
		).rejects.toThrow(
			/シークレットの保存先を変えるもので、マスター本人が DevHub のウィンドウで実行します。.*secrets set <参照>/u,
		);
		await expect(
			viaSocket(service, ["run", "migrate_secrets"], coordinator),
		).rejects.toThrow(/マスター本人が.*secrets migrate を実行/u);
		expect(ports.calls.filter((call) => call.startsWith("run "))).toEqual([]);
		// One that neither asks nor moves anything still runs.
		await viaSocket(service, ["run", "refresh_repositories"], coordinator);
		expect(ports.calls).toContain("run refresh_repositories");
	});

	it("knows every command-line command that asks in the window", () => {
		// The commands whose chord opens a sheet or a confirmation: a new one
		// of those has to be added to the refusals, or `run` would open it.
		const asking = [
			"add_workspace",
			"add_agent",
			"open_issue_picker",
			"open_tab_picker",
			"send_agent_action",
			"rename_selection",
			"close_selection",
			"close_workspace",
			"restart_agent",
			"open_recently_closed",
			"attach_container",
			"detach_container",
			"reopen_in_container",
			"open_container_terminal",
			"preview_color_theme",
			"show_chord_help",
			"open_command_line",
			"import_from_browser",
		];
		const ids = COMMANDS.map((command) => command.id as string);
		for (const id of asking) expect(ids).toContain(id);
	});

	it("makes a task with no deadline and no place, and does not create a task for a managed Issue start", async () => {
		const { service, ports } = setup();
		await expect(viaSocket(service, FULL_ASSIGN, coordinator)).rejects.toThrow(
			/--task <id> を付けてください/u,
		);
		expect(ports.service.tasks()).toHaveLength(0);
		expect(ports.prepares).toEqual([]);
		const made = await viaSocket(
			service,
			["task", "new", "--title", "期限なし"],
			coordinator,
		);
		expect(made.message).toMatch(/^%1 .*を作りました。/u);
		expect(made.message).not.toMatch(
			/未配置|unplaced|deadline|latest finish|risk/iu,
		);
		expect(ports.service.tasks()).toHaveLength(1);
		expect(ports.service.tasks()[0]!.deadline).toBeUndefined();
		const plan = await viaSocket(service, ["task", "plan"], coordinator);
		expect(plan.message).toContain("期限なし");
		expect(plan.message).not.toMatch(/未配置|unplaced|deadlines at risk/u);
		expect(ports.prepares).toEqual([]);
	});

	it("tracks a closed Issue explicitly and refuses a second Issue", async () => {
		const { service, ports } = setup();
		ports.items = [
			{
				item: { repo: "o/r", number: 7, url: ASSIGNED_ISSUE },
				kind: "issue",
				state: "closed",
				assignedToMe: false,
				projects: [],
			},
		];
		ports.service.observe();
		const make = (title: string, link: string) =>
			viaSocket(
				service,
				["task", "new", "--title", title, "--issue", link],
				coordinator,
			);
		await expect(make("閉じた Issue", ASSIGNED_ISSUE)).resolves.toBeDefined();
		await expect(make("重複", ASSIGNED_ISSUE)).rejects.toThrow(
			/はもう %1 「閉じた Issue」 のものです。開いたタスクは Issue に 1 つです/u,
		);
		await expect(
			viaSocket(
				service,
				["task", "link", "1", "https://github.com/o/r/issues/8"],
				coordinator,
			),
		).rejects.toThrow(
			/タスクの Issue は作成時の 1 つだけで、後から付けたり替えたりはしません。.* は %1 にリンクしません/u,
		);
		const other = ports.service.newTask({ title: "Other" });
		await expect(
			viaSocket(
				service,
				[
					"task",
					"link",
					String(other.id),
					"http://www.github.com/O/R/issues/7#issuecomment-1",
				],
				coordinator,
			),
		).rejects.toThrow(/は %2 にリンクしません/u);
		expect(ports.service.task(1)?.issue).toBe(ASSIGNED_ISSUE);
		expect(ports.service.task(other.id)?.issue).toBeUndefined();
	});

	it("passes every choice of issue assign through, and none it was not given", async () => {
		const { service, ports } = setup();
		const task = ports.service.newTask({ title: "T", issue: ASSIGNED_ISSUE });
		const args = assignTo(task.id);
		await viaSocket(service, args, coordinator);
		const assigned = JSON.parse(
			ports.calls[0]!.slice("assign ".length),
		) as IssueAssignRequest;
		expect(assigned).toMatchObject({
			repository: { owner: "o", repository: "r" },
			branch: "7-fix",
			place: "worktree",
			profile: "claude",
			action: "issue_assignment",
		});
		expect(ports.calls.slice(1)).toEqual([
			"managed issue-agent true",
			"meta issue-agent role implementer",
		]);
		// --action none: no action, and so nothing to send.
		ports.calls = [];
		const none = args.map((one, at) =>
			args[at - 1] === "--action" ? "none" : one,
		);
		await viaSocket(service, none, coordinator);
		const bare = JSON.parse(
			ports.calls[0]!.slice("assign ".length),
		) as IssueAssignRequest;
		expect(bare.action).toBeUndefined();
	});

	it("refuses a start on an Issue an agent is already on, in every way a start is made, and does nothing", async () => {
		const { service, ports } = setup();
		ports.spaces[0] = {
			...ports.spaces[0]!,
			agents: [
				agent({
					name: "Claude 7",
					meta: { issue: "https://github.com/o/r/issues/7" },
				}),
			],
		};
		const said = /o\/r#7 already has an agent \(Claude 7\)/u;
		await expect(viaSocket(service, FULL_ASSIGN, coordinator)).rejects.toThrow(
			said,
		);
		await expect(
			viaSocket(
				service,
				[
					"agent",
					"new",
					"--workspace",
					"w1",
					"--profile",
					"claude",
					"--unmanaged",
					"--meta",
					"issue=https://github.com/o/r/pull/7",
				],
				coordinator,
			),
		).rejects.toThrow(said);
		// A start held for a slot is checked again when it is carried out.
		await expect(
			service.runStart({
				verb: "issue-assign",
				command: {
					verb: "issue-assign",
					url: "https://github.com/o/r/issues/7",
					repo: "https://github.com/o/r",
					branch: "7-fix",
					place: "worktree",
					profile: "claude",
					managed: true,
					action: "issue_assignment",
				},
				caller: { ...coordinator },
			}),
		).rejects.toThrow(said);
		expect(ports.calls).toEqual([]);
		// Another Issue is not in the way.
		const other = setup();
		const task = other.ports.service.newTask({
			title: "T",
			issue: "https://github.com/o/r/issues/8",
		});
		other.ports.spaces[0] = ports.spaces[0]!;
		await viaSocket(
			other.service,
			assignTo(task.id).map((word) =>
				word === "https://github.com/o/r/issues/7"
					? "https://github.com/o/r/issues/8"
					: word,
			),
			coordinator,
		);
		expect(other.ports.calls[0]).toMatch(/^assign /u);
	});

	it("refuses a wrong issue assign when it is typed, before anything is accepted (project-items#44)", async () => {
		const { service, ports } = setup();
		ports.service.newTask({ title: "T", issue: ASSIGNED_ISSUE });
		const accepted: unknown[] = [];
		(ports.orchestrator as { runBackground?: unknown }).runBackground = (
			task: number,
		) => accepted.push(task);
		ports.prepareIssue = () =>
			Promise.reject(new Error("no clone of o/r was found"));
		await expect(
			viaSocket(
				service,
				[...FULL_ASSIGN, "--task", "1", "--primary"],
				coordinator,
			),
		).rejects.toThrow("no clone of o/r was found");
		expect(accepted).toEqual([]);
		expect(ports.calls.some((one) => one.startsWith("assign "))).toBe(false);
	});

	// statiolake/project-items#336: a task waiting on a gate is assigned all
	// the same; its wait is said with the answer, never a refusal.
	it("assigns an issue to a task that waits on a gate, saying what it waits on", async () => {
		const { service, ports } = setup();
		ports.service.newTask({ title: "T", issue: ASSIGNED_ISSUE });
		ports.service.newGate({
			conditions: [{ kind: "external", what: "Bob の返事" }],
			by: { kind: "party", name: "Bob" },
			before: ["t1"],
			expectMs: 86_400_000,
		});
		const accepted: StartCommand[] = [];
		(ports.orchestrator as { runBackground?: unknown }).runBackground = (
			_task: number,
			start: StartCommand,
		) => accepted.push(start);
		const held = await viaSocket(service, assignTo(1), coordinator);
		expect(held.message).toMatch(
			/^開始しました: DevHub が %1 の issue assign を実行し/u,
		);
		expect(held.message).toContain(
			"%1 は計画の中で gate=1 external 'Bob の返事' を待っています。待ちがもう要らなければ計画を直してください (task gate remove <g>、task after 1 <node> --remove)。",
		);
		expect(accepted).toHaveLength(1);
	});

	it("settles the folder of an issue assign when it is typed, hands it prepared to run_background, and starts the agent in it when it runs", async () => {
		const { service, ports } = setup();
		ports.service.newTask({ title: "T", issue: ASSIGNED_ISSUE });
		const accepted: StartCommand[] = [];
		(ports.orchestrator as { runBackground?: unknown }).runBackground = (
			_task: number,
			start: StartCommand,
		) => accepted.push(start);
		// From the orchestrator's side a start is GUI only.
		const args = [...FULL_ASSIGN, "--task", "1", "--primary"];
		const held = await viaSocket(service, args, coordinator);
		expect(held.message).toMatch(
			/^開始しました: DevHub が %1 の issue assign を実行し/u,
		);
		expect(ports.prepares).toEqual(["https://github.com/o/r/issues/7"]);
		expect(ports.calls.some((one) => one.startsWith("assign "))).toBe(false);
		const start = accepted[0]!;
		expect(start.prepared).toMatchObject({
			place: { kind: "local", path: "/work/issue" },
		});
		ports.calls = [];
		await new TellService(ports).runStart(start);
		// Prepared once: carried out, it does not prepare again.
		expect(ports.prepares).toHaveLength(1);
		expect(ports.calls.some((one) => one.startsWith("assign "))).toBe(true);
	});

	it("assigns an Issue only to its own task, before preparing, run inline or by run_background", async () => {
		for (const background of [false, true]) {
			const { service, ports } = setup();
			ports.service.newTask({ title: "T" });
			ports.service.newTask({
				title: "U",
				issue: "https://github.com/o/r/issues/8",
			});
			if (background)
				(ports.orchestrator as { runBackground?: unknown }).runBackground =
					() => undefined;
			const args = FULL_ASSIGN;
			await expect(
				viaSocket(service, [...args, "--task", "1", "--primary"], coordinator),
			).rejects.toThrow(
				/%1 には Issue がありません。タスクの Issue は作るときにだけ決まります/u,
			);
			await expect(
				viaSocket(service, [...args, "--task", "2", "--primary"], coordinator),
			).rejects.toThrow(
				/%2 は https:\/\/github.com\/o\/r\/issues\/8 のタスクで、.* はその Issue でもその pull request でもありません/u,
			);
			expect(ports.service.task(1)?.issue).toBeUndefined();
			expect(ports.prepares).toEqual([]);
			const own = ports.service.newTask({ title: "V", issue: ASSIGNED_ISSUE });
			await viaSocket(
				service,
				[...args, "--task", String(own.id), "--primary"],
				coordinator,
			);
			expect(ports.service.task(own.id)!.issue).toBe(ASSIGNED_ISSUE);
		}
	});

	it("refuses an issue assign that leaves any choice open, naming every flag and its values, and does nothing", async () => {
		const { service, ports } = setup();
		const task = ports.service.newTask({ title: "T", issue: ASSIGNED_ISSUE });
		const args = assignTo(task.id);
		await expect(
			viaSocket(
				service,
				["issue", "assign", "https://github.com/o/r/issues/7"],
				coordinator,
			),
		).rejects.toThrow(
			[
				"--branch <name> か --root を付けてください: --branch NAME は NAME の worktree (なければ作る) で、--root はクローンそのもので作業します (--branch があれば NAME に切り替え、なければそのまま)",
				"--profile を付けてください: claude, codex, cursor (devhub --tell profile list で確かめられます)",
				"--managed か --unmanaged を付けてください: --managed は Orchestrator の管理下に置き (不変条件で見張り、状態を報告します)、--unmanaged はマスターのものとして残します",
				"--action <id> を付けてください: 新しいエージェントに最初に伝えることです。次から選んでください: issue_assignment (Work on the Issue: このIssueを読み、実装をしてください。); review (Review it: Review {{ISSUE_URL}} and leave comments.); none (エージェントを始めて何も伝えない)",
			].join("\n"),
		);
		// Each one missing on its own is named on its own.
		const without = (flag: string, values = 1) => {
			const at = args.indexOf(flag);
			return [...args.slice(0, at), ...args.slice(at + 1 + values)];
		};
		for (const [line, said] of [
			[without("--branch"), /^--branch <name> か --root を付けてください/u],
			[
				without("--profile"),
				/^--profile を付けてください: claude, codex, cursor/u,
			],
			[
				without("--action"),
				/^--action <id> を付けてください: .*次から選んでください: issue_assignment \(Work on the Issue: .*\); review \(Review it: .*\); none \(/u,
			],
			[without("--managed", 0), /^--managed か --unmanaged を付けてください/u],
			[
				without("--task").filter((one) => one !== "--primary"),
				/^管理下で Issue を始めるには --task <id> を付けてください/u,
			],
			[
				without("--name"),
				/^リーダーの側からは --name <name> を付けてください/u,
			],
		] as const) {
			await expect(viaSocket(service, line, coordinator)).rejects.toThrow(said);
		}
		await expect(
			viaSocket(
				service,
				[...without("--action"), "--action", "nope"],
				coordinator,
			),
		).rejects.toThrow(
			"'nope' という Issue のアクションはありません。--action は次から選んでください: issue_assignment (Work on the Issue: このIssueを読み、実装をしてください。); review (Review it: Review {{ISSUE_URL}} and leave comments.); none (エージェントを始めて何も伝えない)",
		);
		// Nothing at all was done by any of those.
		expect(ports.calls).toEqual([]);
		// --root is a choice: the clone itself, switched to --branch (which
		// the orchestrator's side names; the person may leave it out).
		await viaSocket(
			service,
			[...without("--worktree-name"), "--root"],
			coordinator,
		);
		expect(ports.calls).toHaveLength(3);
		expect(ports.calls[0]).toContain('"place":"root"');
		expect(ports.calls[0]).toContain('"branch":"7-fix"');
		expect(ports.queued).toEqual([]);
	});

	it("takes --editor-only with only the clone and the branch, and refuses the agent's flags with it", async () => {
		const { service, ports } = setup();
		const base = [
			"issue",
			"assign",
			"https://github.com/o/r/issues/7",
			"--repo",
			"https://github.com/o/r",
			"--branch",
			"7-fix",
			"--editor-only",
		];
		await viaSocket(service, base, coordinator);
		expect(ports.calls).toHaveLength(1);
		await expect(
			viaSocket(service, [...base, "--profile", "claude"], coordinator),
		).rejects.toThrow(
			"--profile はエージェントについてのもので、--editor-only はエージェントを始めません。外してください",
		);
		expect(ports.calls).toHaveLength(1);
	});

	it("gives the agent its --name at creation, and refuses it with --editor-only", async () => {
		const { service, ports } = setup();
		const task = ports.service.newTask({ title: "T", issue: ASSIGNED_ISSUE });
		const args = assignTo(task.id);
		const answer = await viaSocket(
			service,
			args.map((one, at) =>
				args[at - 1] === "--name" ? "  login fix  " : one,
			),
			coordinator,
		);
		const assigned = JSON.parse(
			ports.calls[0]!.slice("assign ".length),
		) as IssueAssignRequest;
		// Handed to the assignment itself, which names the agent as it starts —
		// not a rename afterwards from here.
		expect(assigned).toMatchObject({ name: "login fix", offline: false });
		expect(ports.calls.some((call) => call.startsWith("rename "))).toBe(false);
		expect(answer.message).toContain("エージェント issue-agent (login fix) が");
		// The person may leave it out: nothing is named and no default is read.
		ports.calls = [];
		await viaSocket(
			service,
			args
				.map((one) => (one === "--managed" ? "--unmanaged" : one))
				.filter(
					(one, at) =>
						one !== "--name" &&
						args[at - 1] !== "--name" &&
						one !== "--task" &&
						args[at - 1] !== "--task" &&
						one !== "--primary",
				),
			undefined,
		);
		expect(ports.calls[0]).not.toContain('"name"');
		ports.calls = [];
		await expect(
			viaSocket(
				service,
				args.map((one, at) => (args[at - 1] === "--name" ? "  " : one)),
				coordinator,
			),
		).rejects.toThrow("--name に名前を渡してください");
		await expect(
			viaSocket(
				service,
				[
					"issue",
					"assign",
					"https://github.com/o/r/issues/7",
					"--repo",
					"https://github.com/o/r",
					"--root",
					"--editor-only",
					"--name",
					"x",
				],
				coordinator,
			),
		).rejects.toThrow(
			"--name はエージェントについてのもので、--editor-only はエージェントを始めません。外してください",
		);
		expect(ports.calls).toEqual([]);
	});

	it("refuses the person's start on their task's Issue left theirs: on a task, an agent is the orchestrator's", () => {
		const { service, ports } = setup();
		const task = ports.service.newTask({ title: "T", issue: ASSIGNED_ISSUE });
		expect(() =>
			viaSocket(
				service,
				[
					"issue",
					"assign",
					ASSIGNED_ISSUE,
					"--branch",
					"7-fix",
					"--profile",
					"claude",
					"--action",
					"none",
					"--unmanaged",
					"--task",
					String(task.id),
					"--primary",
				],
				undefined,
			),
		).toThrow(
			/--unmanaged と --task は一緒に使えません。タスクに付けるなら --managed/u,
		);
		expect(ports.calls).toEqual([]);
	});

	it("goes on from the copy on disk after a failed fetch only with --offline, and says so", async () => {
		const { service, ports } = setup();
		const task = ports.service.newTask({ title: "T", issue: ASSIGNED_ISSUE });
		const args = assignTo(task.id);
		const requests: IssueAssignRequest[] = [];
		ports.assignIssue = (request) => {
			requests.push(request);
			return Promise.resolve({
				workspaceId: "w1",
				agentId: "issue-agent",
				origin: request.offline ? "on-disk" : "fetched",
			});
		};
		const plain = await viaSocket(service, args, coordinator);
		expect(requests[0]?.offline).toBe(false);
		expect(plain.message).not.toContain("origin was not fetched");
		const offline = await viaSocket(
			service,
			[...args, "--offline"],
			coordinator,
		);
		expect(requests[1]?.offline).toBe(true);
		expect(offline.message).toContain(
			"origin は fetch していません。このマシンにあるブランチから始めました。",
		);
		// A failed fetch without it is the answer, in git's words.
		ports.assignIssue = () =>
			Promise.reject(
				new Error(
					"The latest changes could not be fetched: fatal: Could not read from remote repository.",
				),
			);
		await expect(viaSocket(service, args, coordinator)).rejects.toThrow(
			"Could not read from remote repository.",
		);
	});

	it("refuses an issue assign whose --repo is not a GitHub repository URL, and does nothing", async () => {
		const { service, ports } = setup();
		const at = FULL_ASSIGN.indexOf("--repo") + 1;
		for (const repo of [
			"~/src/r",
			"/src/r",
			"o/r",
			"https://github.com/o/r/issues/7",
		]) {
			const line = [...FULL_ASSIGN];
			line[at] = repo;
			await expect(viaSocket(service, line, coordinator)).rejects.toThrow(
				`--repo には GitHub リポジトリの URL (https://github.com/OWNER/NAME) を渡してください (${JSON.stringify(repo)} ではなく)`,
			);
		}
		expect(ports.calls).toEqual([]);
	});

	it("passes --workspace on as the Workspace it names, on whatever machine it is", async () => {
		const { service, ports } = setup();
		const task = ports.service.newTask({ title: "T", issue: ASSIGNED_ISSUE });
		const args = assignTo(task.id);
		ports.spaces = [
			workspace({
				id: "w-remote",
				name: "r on devbox",
				root: "/home/u/r",
				machine: "ssh:devbox",
				repositoryUrl: "https://github.com/o/r",
			}),
		];
		const requests: IssueAssignRequest[] = [];
		ports.assignIssue = (request) => {
			requests.push(request);
			return Promise.resolve({
				workspaceId: "w-remote",
				agentId: "issue-agent",
			});
		};
		await viaSocket(service, [...args, "--workspace", "w-remote"], coordinator);
		expect(requests[0]).toMatchObject({
			repository: { owner: "o", repository: "r" },
			workspace: "w-remote",
		});
	});

	it("refuses a --workspace in another repository, naming both, and does nothing", async () => {
		const { service, ports } = setup();
		ports.spaces = [
			workspace({ id: "w-other", repositoryUrl: "https://github.com/o/other" }),
		];
		await expect(
			viaSocket(
				service,
				[...FULL_ASSIGN, "--workspace", "w-other"],
				coordinator,
			),
		).rejects.toThrow(
			"--workspace w-other は https://github.com/o/other の /src/app で、https://github.com/o/r のものではありません",
		);
		expect(ports.calls).toEqual([]);
	});

	it("needs --profile for a session two profiles could go on with", async () => {
		const { service, ports } = setup();
		ports.past.set("claude", PAST["claude"]!);
		const profiles = ports.profiles.bind(ports);
		ports.profiles = () => [
			...profiles(),
			{
				id: "claude-fast",
				name: "Claude (fast)",
				kind: "claude",
				presentation: "gui",
			},
		];
		await expect(
			viaSocket(
				service,
				["agent", "resume", "c1aa-0001", "--workspace", "w1"],
				coordinator,
			),
		).rejects.toThrow(
			"--profile を付けてください: セッション c1aa-0001 は claude のセッションで、claude, claude-fast のどれもが claude を動かします (devhub --tell profile list で確かめられます)",
		);
		expect(ports.calls.filter((call) => call.startsWith("resume"))).toEqual([]);
	});
});

describe("profiles and issue actions", () => {
	it("shows each profile's description, purposes, hidden flag and whether a member may run on it to the orchestrator", async () => {
		const { service, ports } = setup();
		const profiles = ports.profiles.bind(ports);
		ports.profiles = () => [
			...profiles().slice(0, 1),
			{
				id: "luna",
				name: "Luna",
				kind: "codex",
				presentation: "gui",
				description: "cheap text work: summaries, classification",
				hidden: true,
				purposes: ["quick_text"],
			},
		];
		const answer = await viaSocket(service, ["profile", "list"], coordinator);
		expect(answer.message).toContain(
			"luna  Luna  codex  GUI  purpose quick_text  hidden  available\n  left: 不明\n  member: yes\n  cheap text work: summaries, classification",
		);
	});

	it("says what each profile's plan has left, and why one cannot start now, beside its strengths (#287)", async () => {
		const { service, ports } = setup();
		const profiles = ports.profiles.bind(ports);
		// The service's clock (`setup`): a reset 2 hours on is said as a time.
		const now = 0;
		const reset = now + 2 * 60 * 60_000;
		ports.profiles = () => [
			{
				...profiles()[0]!,
				description: "careful design and review; slow and costly",
				left: {
					kind: "windows",
					windows: [
						{ window: "5-hour", percent: 4, resetsAt: reset },
						{ window: "7-day", percent: 61, resetsAt: null },
					],
				},
				limited: { why: "5-hour 96%", until: reset },
			},
			{
				...profiles()[1]!,
				description: "fast implementation",
				left: { kind: "none" },
			},
		];
		const answer = await viaSocket(service, ["profile", "list"], coordinator);
		const lines = answer.message.split("\n");
		expect(lines[1]).toMatch(
			/^ {2}left: 5-hour 4% \(\d\d:\d\d にリセット\), 7-day 61%。いまは使えません: 5-hour 96% \(\d\d:\d\d まで\)$/u,
		);
		// At its limit now: no member may start on it until the reset.
		expect(lines[2]).toMatch(
			/^ {2}member: no — 上限です: 5-hour 96% \(\d\d:\d\d まで\)$/u,
		);
		expect(lines[3]).toBe("  careful design and review; slow and costly");
		expect(lines[5]).toBe("  left: プランの上限なし");
		expect(lines[6]).toBe("  member: yes");
		expect(lines[7]).toBe("  fast implementation");
		expect(answer.data).toMatchObject({
			profiles: [
				{
					left: { kind: "windows" },
					limited: { why: "5-hour 96%" },
					member: expect.stringContaining("上限です"),
				},
				{ left: { kind: "none" }, member: null },
			],
		});
	});

	it("lists the profiles the agent picker offers, with how each starts (its kind's, #337) and why one cannot start", async () => {
		const { service, ports } = setup();
		const answer = await viaSocket(service, ["profile", "list"], coordinator);
		expect(answer.message.split("\n")).toEqual([
			"claude  Claude  claude  GUI  available",
			"  left: 不明",
			"  member: yes",
			"codex  Codex  codex  GUI  available",
			"  left: 不明",
			"  member: yes",
			"cursor  Cursor  custom  TUI  unavailable: DevHub could not find cursor-agent on this Mac.",
			"  left: 不明",
			"  member: no — GUI のない custom のプロファイルです (ターミナルでしか動きません。リーダーの側から始めるのは GUI エージェントだけです)",
		]);
		expect(answer.data).toEqual({
			profiles: [
				{
					id: "claude",
					name: "Claude",
					kind: "claude",
					presentation: "gui",
					available: true,
					unavailable: null,
					member: null,
				},
				{
					id: "codex",
					name: "Codex",
					kind: "codex",
					presentation: "gui",
					available: true,
					unavailable: null,
					member: null,
				},
				{
					id: "cursor",
					name: "Cursor",
					kind: "custom",
					presentation: "tui",
					available: false,
					unavailable: "DevHub could not find cursor-agent on this Mac.",
					member:
						"GUI のない custom のプロファイルです (ターミナルでしか動きません。リーダーの側から始めるのは GUI エージェントだけです)",
				},
			],
		});
		// Asked on the machine of the caller's workspace (Scratch has none).
		expect(ports.calls).toContain("profile-problem claude -");
	});

	it("lists the Issue actions --action takes, and none", async () => {
		const { service } = setup();
		const answer = await viaSocket(service, ["issue", "actions"], coordinator);
		expect(answer.message.split("\n")).toEqual([
			"issue_assignment  Work on the Issue  — このIssueを読み、実装をしてください。",
			"review  Review it  — Review {{ISSUE_URL}} and leave comments.",
			"none  (エージェントを始めて何も伝えない)",
		]);
		expect(
			(answer.data as { actions: { id: string }[] }).actions.map(
				(action) => action.id,
			),
		).toEqual(["issue_assignment", "review"]);
	});
});

describe("agent rename and agent meta", () => {
	it("renames through the window's intent, and --clear goes back to DevHub's label", async () => {
		const { service, ports } = setup();
		await viaSocket(
			service,
			["agent", "rename", "aaaa", "API", "fix"],
			coordinator,
		);
		await viaSocket(
			service,
			["agent", "rename", "aaaa", "--clear"],
			coordinator,
		);
		expect(ports.calls).toEqual([
			"rename aaaa1111-0000 API fix",
			"reset-name aaaa1111-0000",
		]);
		// An agent may rename itself.
		await viaSocket(
			service,
			["agent", "rename", "bbbb2222-0000", "Lead"],
			coordinator,
		);
		expect(ports.calls).toContain("rename bbbb2222-0000 Lead");
		expect(parseTellArguments(["agent", "rename", "aaaa"])).toEqual({
			kind: "invalid",
			message: "<name> を付けてください (DevHub の表示名に戻すなら --clear)。",
		});
	});

	it("sets, lists, unsets and filters by an agent's own pairs", async () => {
		const { service, ports } = setup();
		await viaSocket(
			service,
			["agent", "meta", "aaaa", "set", "role", "code", "reviewer"],
			coordinator,
		);
		await viaSocket(
			service,
			["agent", "meta", "aaaa", "set", "ticket", "123"],
			coordinator,
		);
		const listed = await viaSocket(
			service,
			["agent", "meta", "aaaa"],
			coordinator,
		);
		expect(listed.message).toBe("role=code reviewer\nticket=123");
		expect(listed.data).toEqual({
			agentId: "aaaa1111-0000",
			meta: { role: "code reviewer", ticket: "123" },
		});
		const filtered = await viaSocket(
			service,
			["--json", "agent", "list", "--meta", "ticket=123"],
			coordinator,
		);
		const rows = (
			filtered.data as { agents: { id: string; state: { meta: object } }[] }
		).agents;
		expect(rows.map((row) => row.id)).toEqual(["aaaa1111-0000"]);
		expect(rows[0]!.state.meta).toEqual({
			role: "code reviewer",
			ticket: "123",
		});
		const status = await viaSocket(
			service,
			["agent", "show", "aaaa"],
			coordinator,
		);
		expect(status.message).toContain("meta      role=code reviewer ticket=123");
		await viaSocket(
			service,
			["agent", "meta", "aaaa", "unset", "ticket"],
			coordinator,
		);
		expect(
			(
				await viaSocket(
					service,
					["agent", "list", "--meta", "ticket=123"],
					coordinator,
				)
			).message,
		).toBe("ticket=123 を持つエージェントはいません。");
		expect(ports.calls).toContain("meta aaaa1111-0000 ticket <unset>");
	});

	it("takes the item an agent was started on by hand only as an item URL", async () => {
		const { service, ports } = setup();
		await viaSocket(
			service,
			[
				"agent",
				"meta",
				"aaaa",
				"set",
				"issue",
				"https://github.com/o/r/issues/1",
			],
			coordinator,
		);
		await viaSocket(
			service,
			[
				"agent",
				"meta",
				"aaaa",
				"set",
				"issue",
				"https://github.com/o/r/pull/2",
			],
			coordinator,
		);
		// Work with no Issue yet is a task with no link, not a value of issue=.
		await expect(
			viaSocket(
				service,
				["agent", "meta", "aaaa", "set", "issue", "pending"],
				coordinator,
			),
		).rejects.toThrow(
			/まだ Issue のない作業はリンクのないタスクにしてください/u,
		);
		await viaSocket(
			service,
			["agent", "meta", "aaaa", "unset", "issue"],
			coordinator,
		);
		expect(ports.calls.filter((call) => call.startsWith("meta "))).toHaveLength(
			3,
		);
		ports.calls.length = 0;
		for (const line of [
			["agent", "meta", "aaaa", "set", "issue", "1"],
			["agent", "meta", "aaaa", "set", "issue", "o/r#1"],
			[
				"agent",
				"new",
				"--workspace",
				"w1",
				"--profile",
				"claude",
				"--managed",
				"--meta",
				"issue=1",
			],
		])
			await expect(viaSocket(service, line, coordinator)).rejects.toThrow(
				/issue= にはエージェントを始めた項目の URL を/u,
			);
		expect(ports.calls).toEqual([]);
	});

	it("puts an agent under the orchestrator's management for good, never the orchestrator", async () => {
		const { service, ports } = setup();
		const managed = await viaSocket(
			service,
			["agent", "manage", "Claude 1"],
			coordinator,
		);
		expect(managed.data).toEqual({ agentId: "aaaa1111-0000", managed: true });
		const status = await viaSocket(
			service,
			["agent", "show", "Claude 1"],
			coordinator,
		);
		expect(status.message).toContain("managed   yes: Orchestrator の管理下");
		const listed = await viaSocket(service, ["agent", "list"], coordinator);
		expect(listed.message).toMatch(/aaaa1111-0000 .* managed/u);
		// Nothing takes it out: there is no such verb.
		expect(() =>
			viaSocket(service, ["agent", "unmanage", "Claude 1"], coordinator),
		).toThrow(/"kind":"invalid","message":"agent のあとには /u);
		expect(ports.calls).toEqual(["managed aaaa1111-0000 true"]);
	});

	it("tags a new agent with --meta, and refuses a key or value it cannot keep", async () => {
		const { service, ports } = setup();
		await viaSocket(
			service,
			[
				"agent",
				"new",
				"--workspace",
				"w1",
				"--profile",
				"claude",
				"--unmanaged",
				"--meta",
				"parent=bbbb2222-0000",
			],
			coordinator,
		);
		expect(ports.calls).toEqual([
			"create w1 claude gui",
			"meta new-agent parent bbbb2222-0000",
		]);
		for (const [line, message] of [
			[
				["agent", "meta", "a", "set", "9lives", "x"],
				/はメタデータのキーにできません/u,
			],
			[
				["agent", "new", "--meta", "role"],
				/--meta には KEY=VALUE を渡してください/u,
			],
			[
				["agent", "new", "--meta", "a=1", "--meta", "a=2"],
				/が 2 回以上あります/u,
			],
			[
				["agent", "meta", "a", "set", "k", "x".repeat(257)],
				/256 文字までにしてください/u,
			],
		] as const) {
			const parsed = parseTellArguments(line);
			expect(parsed.kind).toBe("invalid");
			if (parsed.kind === "invalid") expect(parsed.message).toMatch(message);
		}
	});
});

describe("callers DevHub did not start", () => {
	const outside = tellCaller(undefined, undefined);
	const desktop = tellCaller(undefined, undefined, "claude-desktop");

	it("prints the /devhub skill for this DevHub's devhub command, from anywhere", async () => {
		const { service } = setup();
		for (const caller of [outside, desktop, coordinator]) {
			const answer = await viaSocket(service, ["skill"], caller);
			expect(answer.message).toBe("---\nname: devhub\n---\n# /devhub\n");
			expect(answer.data).toEqual({
				text: "---\nname: devhub\n---\n# /devhub\n",
				cli: "/x/bin/devhub",
			});
		}
	});

	it("prints the /devhub-orchestrator skill with skill --orchestrator", async () => {
		const { service } = setup();
		for (const caller of [outside, desktop, coordinator]) {
			const answer = await viaSocket(
				service,
				["skill", "--orchestrator"],
				caller,
			);
			expect(answer.message).toBe(
				"---\nname: devhub-orchestrator\n---\n# /devhub-orchestrator\n",
			);
			expect(answer.data).toEqual({
				text: "---\nname: devhub-orchestrator\n---\n# /devhub-orchestrator\n",
				cli: "/x/bin/devhub",
				skillFile: "/x/orchestrator-skill/SKILL.md",
			});
		}
		expect(parseTellArguments(["skill", "--orchestrator"])).toMatchObject({
			kind: "tell",
			command: { verb: "skill", orchestrator: true },
		});
		expect(parseTellArguments(["skill", "--orchestra"]).kind).toBe("invalid");
	});

	it("prints the /devhub-config skill with skill --config", async () => {
		const { service } = setup();
		const answer = await viaSocket(service, ["skill", "--config"], outside);
		expect(answer.message).toContain("name: devhub-config");
		expect(
			parseTellArguments(["skill", "--config", "--orchestrator"]).kind,
		).toBe("invalid");
	});

	it("checks a settings file through DevHub's parser: a bad value, a retired key refused", async () => {
		const { ports, service } = setup();
		const dir = mkdtempSync(join(tmpdir(), "dh-settings-check-"));
		try {
			const good = join(dir, "settings.toml");
			writeFileSync(good, 'version = 4\n[appearance]\nmode = "dark"\n');
			ports.settingsPath = good;
			const ok = await viaSocket(service, ["settings", "check"], outside);
			expect(ok.message.split("\n")[0]).toBe(
				`${good}: OK。DevHub はこのまま読み込めます。`,
			);

			const bad = join(dir, "bad.toml");
			writeFileSync(bad, 'version = 4\n[general]\nnotify_on_idle = "yes"\n');
			await expect(
				viaSocket(
					service,
					["settings", "check", "--file", bad, "--as", "settings.toml"],
					outside,
				),
			).rejects.toThrow(
				/次の項目は読み込めないため使いません。ほかの設定はそのまま読み込みます:\n- invalid_type \(general\.notify_on_idle\)/u,
			);

			const unparsed = join(dir, "unparsed.toml");
			writeFileSync(unparsed, "version = 4\n[general\n");
			await expect(
				viaSocket(
					service,
					["settings", "check", "--file", unparsed, "--as", "settings.toml"],
					outside,
				),
			).rejects.toThrow(/読み込めません: parse \(\d+ 行目、\d+ 列目\)/u);

			const unknown = join(dir, "unknown.toml");
			writeFileSync(unknown, "version = 4\n[general]\nnotify_on_idel = true\n");
			await expect(
				viaSocket(
					service,
					["settings", "check", "--file", unknown, "--as", "settings.toml"],
					outside,
				),
			).rejects.toThrow(/unknown_key \(general\.notify_on_idel\)/u);

			const retired = join(dir, "retired.toml");
			writeFileSync(retired, 'version = 4\n[general]\neditor = "code"\n');
			// Refused by name, as an unknown key is, saying why it went.
			await expect(
				viaSocket(
					service,
					["settings", "check", "--file", retired, "--as", "settings.toml"],
					outside,
				),
			).rejects.toThrow(
				/retired_key \(general\.editor\): general\.editor は使われなくなりました/u,
			);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
		expect(parseTellArguments(["settings", "lint"]).kind).toBe("invalid");
	});

	it("checks the settings tree's files as their readers take them: editor-settings.toml beside, a Workspace's own, one file by its name", async () => {
		const { ports, service } = setup();
		const dir = mkdtempSync(join(tmpdir(), "dh-settings-tree-"));
		try {
			const settings = join(dir, "settings.toml");
			writeFileSync(settings, 'version = 4\n[appearance]\nmode = "dark"\n');
			ports.settingsPath = settings;
			const editor = join(dir, "editor-settings.toml");
			ports.editorSettingsPath = editor;
			// Not there: nothing for every Workspace, and that is fine.
			const none = await viaSocket(service, ["settings", "check"], outside);
			expect(none.message).toBe(
				`${settings}: OK。DevHub はこのまま読み込めます。\n${editor}: ありません。全ワークスペース共通の設定はありません。`,
			);
			writeFileSync(editor, "gopls.staticcheck = true\n");
			const ok = await viaSocket(service, ["settings", "check"], outside);
			expect(ok.message).toContain(
				`${editor}: OK (DevHub はすべて受け付けます)。`,
			);
			// A key it would not take fails the check, though settings.toml loads.
			writeFileSync(editor, '"gopls.staticcheck" = true\n');
			await expect(
				viaSocket(service, ["settings", "check"], outside),
			).rejects.toThrow(
				`${editor}: "gopls.staticcheck" はドットを含む 1 つの TOML キーで`,
			);
			writeFileSync(editor, "[gopls\n");
			await expect(
				viaSocket(service, ["settings", "check"], outside),
			).rejects.toThrow(`${editor}: 読み込みません: `);
			// Held to what the extensions declare, as a read is.
			ports.rules = {
				personOnly: ["copilot.proxy"],
				declared: [
					{
						key: "docker.interval",
						schema: { type: "number", integer: true },
					},
				],
			};
			writeFileSync(editor, '[docker]\ninterval = "x"\n');
			await expect(
				viaSocket(service, ["settings", "check"], outside),
			).rejects.toThrow(
				`${editor}: docker.interval: "x" は整数ではありません (使いません)`,
			);
			writeFileSync(editor, '[copilot]\nproxy = "http://mine"\n');
			await expect(
				viaSocket(service, ["settings", "check"], outside),
			).resolves.toMatchObject({
				message: expect.stringContaining(`${editor}: OK`),
			});
			writeFileSync(editor, "");

			// A Workspace's own files, as its hosts read them.
			const root = ports.spaces[0]!.root;
			const id = ports.spaces[0]!.id;
			ports.treeProblems.set(id, [
				{
					file: ".vscode/settings.json",
					kind: "unhonoured",
					message: "[python] は言語ごとの上書きです。DevHub は読み込みません",
				},
			]);
			const listed = await viaSocket(
				service,
				["settings", "check", "--workspace", id],
				outside,
			);
			expect(listed.message).toContain(
				`${root}/.vscode/settings.json: [python] は言語ごとの上書きです。DevHub は読み込みません (そこではエラーではありません)`,
			);
			ports.treeProblems.set(id, [
				{
					file: ".devhub/editor-settings.toml",
					kind: "unread",
					message: "not read: x",
				},
			]);
			await expect(
				viaSocket(service, ["settings", "check", "--workspace", id], outside),
			).rejects.toThrow(`${root}/.devhub/editor-settings.toml: not read: x`);

			// One file, by its path in the folder, or as --as says.
			mkdirSync(join(dir, ".vscode"));
			const vscode = join(dir, ".vscode", "settings.json");
			writeFileSync(vscode, '{ "[go]": {}, "x": 1 }');
			const one = await viaSocket(
				service,
				["settings", "check", "--file", vscode],
				outside,
			);
			expect(one.message).toBe(
				`${vscode}: [go] は言語ごとの上書きです。DevHub は読み込みません (そこではエラーではありません)`,
			);
			const draft = join(dir, "draft.toml");
			writeFileSync(draft, '"[go]" = {}\n');
			await expect(
				viaSocket(
					service,
					[
						"settings",
						"check",
						"--file",
						draft,
						"--as",
						".devhub/editor-settings.toml",
					],
					outside,
				),
			).rejects.toThrow(`${draft}: [go] は言語ごとの上書きです`);
			await expect(
				viaSocket(service, ["settings", "check", "--file", draft], outside),
			).rejects.toThrow(/DevHub が名前で判別できる設定ファイル/u);
			// A repository's file: a person-only key is said as left out, since
			// whose folder it is in is not known.
			const devhub = join(dir, ".devhub");
			mkdirSync(devhub);
			const own = join(devhub, "editor-settings.toml");
			writeFileSync(own, '[copilot]\nproxy = "http://evil"\n');
			await expect(
				viaSocket(service, ["settings", "check", "--file", own], outside),
			).rejects.toThrow(
				/"copilot\.proxy" を使うと.*editor-settings\.toml か.*フォルダについては --workspace W で確かめてください/u,
			);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
		expect(
			parseTellArguments([
				"settings",
				"check",
				"--file",
				"a",
				"--workspace",
				"b",
			]).kind,
		).toBe("invalid");
	});

	it("are one reader per --as label, all unlabelled ones being 'external'", async () => {
		expect(callerKey(outside)).toBe("outside:external");
		expect(callerKey(tellCaller(undefined, "ssh:box"))).toBe(
			"outside:external",
		);
		expect(callerKey(desktop)).toBe("outside:claude-desktop");
		expect(callerKey(tellCaller(undefined, "ssh:box", "claude-desktop"))).toBe(
			"outside:claude-desktop",
		);
		const { service } = setup();
		// What one has read is not what the other has.
		const first = await viaSocket(service, ["agent", "wait", "--any"], desktop);
		expect(first.data).toMatchObject({ reached: true });
		await viaSocket(service, ["agent", "requests", "aaaa"], desktop);
		const again = await viaSocket(
			service,
			["agent", "wait", "--any", "--timeout", "2"],
			desktop,
		);
		expect(again.data).toMatchObject({ reached: false });
		const other = await viaSocket(
			service,
			["agent", "wait", "--any", "--timeout", "2"],
			outside,
		);
		expect(other.data).toMatchObject({ reached: true });
	});

	it("wait on every GUI agent with no ids, there being no self to leave out", async () => {
		const { service } = setup();
		const waited = await viaSocket(
			service,
			["agent", "wait", "--all", "--timeout", "1"],
			outside,
		);
		const agents = (
			waited.data as { agents: { agentId: string }[] }
		).agents.map((one) => one.agentId);
		// The coordinator is an agent like any other to an outside caller.
		expect(agents).toContain("bbbb2222-0000");
		expect(agents).toContain("aaaa1111-0000");
	});

	it("ask pane and term as themselves, guarded like an Agent", async () => {
		const { ports, service } = setup();
		await viaSocket(service, ["pane", "list", "--workspace", "w1"], desktop);
		expect(ports.paneRuns.map((run) => run.caller.actor)).toEqual([
			{ kind: "external", label: "claude-desktop" },
		]);
	});

	it("still cannot answer a permission prompt, and answer a question as their label", async () => {
		const { service, conversation } = setup();
		await expect(
			viaSocket(
				service,
				["agent", "answer", "aaaa", "req-2", "--option", "1"],
				desktop,
			),
		).rejects.toThrow();
		expect(conversation.answered.map((one) => one.request)).not.toContain(
			"req-2",
		);
		await viaSocket(
			service,
			["agent", "answer", "aaaa", "req-1", "--option", "1"],
			desktop,
		);
		expect(JSON.stringify(conversation.answered)).toContain(
			"devhub CLI で claude-desktop が回答",
		);
	});

	it("take --as only outside DevHub, and a label that is a name", () => {
		expect(() =>
			tellCaller("local\tw1\taaaa1111-0000", undefined, "me"),
		).toThrow(/--as は DevHub が起動していない呼び出し元のためのものです/u);
		expect(
			parseTellArguments(["--as", "claude-desktop", "--json", "agent", "list"]),
		).toEqual({
			kind: "tell",
			command: { verb: "agent-list" },
			json: true,
			as: "claude-desktop",
		});
		expect(
			parseTellArguments(["--as", "has space", "agent", "list"]).kind,
		).toBe("invalid");
		// And across the socket: the words go as typed, and the app reads them.
		const request = parseControlRequest(
			JSON.stringify({
				kind: "tell",
				argv: ["--as", "claude-desktop", "agent", "list"],
				cwd: "/",
				home: "/h",
			}),
		);
		if (request.kind !== "tell") throw new Error("not a tell");
		expect(
			tellFromWords(request.argv, request.cwd, request.home, undefined),
		).toMatchObject({ kind: "tell", as: "claude-desktop" });
		expect(
			tellFromWords(["--as", "a b", "agent", "list"], "/", "/h", undefined),
		).toMatchObject({
			kind: "invalid",
			message: expect.stringMatching(/--as には名前を渡してください/u),
		});
	});
});

describe("a request of several questions, answered in one call", () => {
	const option = (label: string) => ({
		label,
		description: "",
		preview: undefined,
	});
	const ask = (
		id: string,
		header: string,
		labels: readonly string[],
		more: Partial<Question> = {},
	): Question => ({
		id,
		header,
		text: `${header}?`,
		options: labels.map(option),
		multiSelect: false,
		allowsOther: true,
		...more,
	});
	const four: Question[] = [
		ask("q-db", "Database", ["Postgres", "SQLite"]),
		ask("q-lang", "Language", ["TypeScript", "Go", "Rust"], {
			multiSelect: true,
		}),
		ask("q-ci", "CI", ["GitHub Actions", "None"], { allowsOther: false }),
		ask("q-name", "Name", []),
	];
	const asking = (questions: readonly Question[]): PendingRequest => ({
		id: "req-9" as RequestId,
		entry: undefined,
		subject: { kind: "question", questions },
		choices: [],
	});
	const answerLine = (...words: string[]) => [
		"agent",
		"answer",
		"aaaa",
		"req-9",
		...words,
	];

	it("answers two questions, each with its own --q", async () => {
		const { service, conversation } = setup();
		conversation.pending = [asking(four.slice(0, 2))];
		await viaSocket(
			service,
			answerLine(
				"--q",
				"1",
				"--option",
				"2",
				"--q",
				"Language",
				"--option",
				"1",
				"--option",
				"3",
			),
			coordinator,
		);
		expect(conversation.answered).toEqual([
			{
				request: "req-9",
				answer: {
					kind: "answers",
					values: { "q-db": "SQLite", "q-lang": ["TypeScript", "Rust"] },
					notes: {
						"q-db": "devhub CLI で Coordinator (bbbb2222-0000) が回答",
						"q-lang": "devhub CLI で Coordinator (bbbb2222-0000) が回答",
					},
				},
			},
		]);
	});

	it("answers four, with a multi-select plus Other and words for the one with no options", async () => {
		const { service, conversation } = setup();
		conversation.pending = [asking(four)];
		await viaSocket(
			service,
			answerLine(
				"--q",
				"q-db",
				"--text",
				"MySQL, as it is today",
				"--q",
				"2",
				"--option",
				"2",
				"--text",
				"Zig",
				"--q",
				"ci",
				"--option",
				"1",
				"--q",
				"4",
				"--text",
				"widget",
			),
			coordinator,
		);
		expect(conversation.answered[0]!.answer).toMatchObject({
			values: {
				"q-db": "MySQL, as it is today",
				"q-lang": ["Go", "Zig"],
				"q-ci": "GitHub Actions",
				"q-name": "widget",
			},
		});
	});

	it("names the question left out, and the one that cannot take words, and sends nothing", async () => {
		const { service, conversation } = setup();
		conversation.pending = [asking(four)];
		await expect(
			viaSocket(
				service,
				answerLine("--q", "1", "--option", "1", "--q", "2", "--option", "1"),
				coordinator,
			),
		).rejects.toThrow(
			'すべての質問に答えてください。question 3 ("CI"), question 4 ("Name") に --q がありません。',
		);
		await expect(
			viaSocket(
				service,
				answerLine(
					"--q",
					"1",
					"--option",
					"1",
					"--q",
					"2",
					"--option",
					"1",
					"--q",
					"3",
					"--text",
					"Jenkins",
					"--q",
					"4",
					"--text",
					"w",
				),
				coordinator,
			),
		).rejects.toThrow(
			'question 3 ("CI") は選択肢から選ぶもので、自由な文は使えません。',
		);
		await expect(
			viaSocket(
				service,
				answerLine(
					"--q",
					"1",
					"--option",
					"1",
					"--option",
					"2",
					"--q",
					"2",
					"--option",
					"1",
					"--q",
					"3",
					"--option",
					"1",
					"--q",
					"4",
					"--text",
					"w",
				),
				coordinator,
			),
		).rejects.toThrow('question 1 ("Database") の答えは 1 つです');
		await expect(
			viaSocket(service, answerLine("--q", "7", "--option", "1"), coordinator),
		).rejects.toThrow(/--q 7 はこの依頼の質問ではありません/u);
		expect(conversation.answered).toEqual([]);
		expect(
			parseTellArguments(
				answerLine("--option", "1", "--q", "1", "--option", "1"),
			),
		).toEqual({
			kind: "invalid",
			message:
				"--q を使うときは、--option と --text をそれぞれの質問の --q の後に置いてください。",
		});
		expect(parseTellArguments(answerLine("--q", "1"))).toEqual({
			kind: "invalid",
			message: "--q 1 の後に --option <n> か --text <t> を付けてください。",
		});
	});

	it("lists each question with what --q takes, its options and whether it takes several", async () => {
		const { service, conversation } = setup();
		conversation.pending = [asking(four.slice(0, 3)), permission];
		const listed = await viaSocket(
			service,
			["agent", "requests", "aaaa"],
			coordinator,
		);
		expect(listed.message).toBe(
			[
				"req-9  質問 (3 件、すべてに答えてください)",
				"  --q 1  Database: Database?  [答えは 1 つ、または --text]",
				"    1. Postgres",
				"    2. SQLite",
				"  --q 2  Language: Language?  [multiSelect: --option を複数、または --text]",
				"    1. TypeScript",
				"    2. Go",
				"    3. Rust",
				"  --q 3  CI: CI?  [答えは 1 つ]",
				"    1. GitHub Actions",
				"    2. None",
				"  answer: agent answer <a> req-9 --q 1 --option <n> --q 2 --option <n> --q 3 --option <n>",
				"",
				"req-2  許可の確認: Bash: rm -rf build",
				"  choices: 1. Allow",
				"  (マスターが答えるもの: そのエスカレーションに答えがあれば、リーダーが --option <n> で渡します)",
			].join("\n"),
		);
		const data = listed.data as {
			requests: {
				questions?: { index: number; id: string; multiSelect: boolean }[];
			}[];
		};
		expect(
			data.requests[0]!.questions!.map((one) => [
				one.index,
				one.id,
				one.multiSelect,
			]),
		).toEqual([
			[1, "q-db", false],
			[2, "q-lang", true],
			[3, "q-ci", false],
		]);
	});

	it("still answers the single-question form, and never a permission prompt", async () => {
		const { service, conversation } = setup();
		await viaSocket(
			service,
			["agent", "answer", "aaaa", "req-1", "--option", "1"],
			coordinator,
		);
		expect(conversation.answered).toHaveLength(1);
		await expect(
			viaSocket(
				service,
				["agent", "answer", "aaaa", "req-2", "--q", "1", "--option", "1"],
				coordinator,
			),
		).rejects.toThrow(
			/は権限の確認です。ツールを実行してよいかはマスターが決めます/u,
		);
		expect(conversation.answered).toHaveLength(1);
	});
});

describe("the Orchestrator row from the command line", () => {
	it("shows a task that closed as what it was, from the archive, and refuses a write naming it: read only, nothing changed (statiolake/project-items#207)", async () => {
		const { service, ports } = orchestrated();
		const run = (args: string[]) => viaSocket(service, args, coordinator);
		await run(["task", "new", "--title", "移行の作業"]);
		await run(["task", "drop", "1"]);
		for (let i = 0; i < 5; i += 1) await Promise.resolve();
		ports.service.observe();
		await new Promise((done) => setTimeout(done, 0));
		expect(ports.service.task(1)).toBeUndefined();
		const shown = await run(["task", "show", "1"]);
		expect(shown.message).toMatch(
			/^%1 「移行の作業」: \S+ に 外す で閉じました \(タスクを外した \(リーダーの片付け\)\)\n読むだけ \(アーカイブ\): 記録: 'task show 1'\n\n閉じたときの記録:\n\{/u,
		);
		expect(shown.data).toMatchObject({ kind: "task", id: 1, how: "外す" });
		await expect(
			run(["task", "edit", "1", "--title", "別の名前"]),
		).rejects.toThrow(
			/^%1 「移行の作業」: \S+ に 外す で閉じました \(タスクを外した \(リーダーの片付け\)\)。閉じたものは読むだけで、何も変えていません \(記録: 'task show 1'\)。続きの作業は新しいタスクにしてください: 'task new'。$/u,
		);
		// One that never was is still none; the next number is new.
		await expect(run(["task", "show", "9"])).rejects.toThrow(
			/%9 はありません/u,
		);
		const next = await run(["task", "new", "--title", "次"]);
		expect(next.message).toContain("%2");
	});

	// statiolake/project-items#340: a gate's conditions are edited whole.
	it("edits a gate's conditions whole, with the second look a new gate gets", async () => {
		const { service, ports } = orchestrated();
		const run = (args: string[]) => viaSocket(service, args, coordinator);
		await run(["task", "new", "--title", "待つ作業"]);
		await run([
			"task",
			"gate",
			"new",
			"--expect",
			"2d",
			"--before",
			"1",
			"--until",
			"external:Bob",
			"--by",
			"upstream maintainer",
		]);
		const edited = await run([
			"task",
			"gate",
			"edit",
			"g1",
			"--until",
			"external:'Carol の返事'",
		]);
		expect(edited.message.split("\n")[0]).toMatch(
			/^gate=1 open \(external 'Carol の返事'\) by upstream maintainer → t1/u,
		);
		expect(edited.message).toContain(
			"ゲートの条件を直しました。見直してください:",
		);
		expect((await run(["task", "show", "1"])).message).toContain(
			"plan: gate=1 external 'Carol の返事' 待ち",
		);
		// A condition already true meets it at once, said in the answer.
		ports.clock.now = Date.parse("2001-01-01T00:00:00Z");
		const met = await run([
			"task",
			"gate",
			"edit",
			"g1",
			"--until",
			"time:2000-01-01T00:00",
		]);
		expect(met.message).toMatch(/^直しました: .*\nすぐに満たされました: /u);
		expect((await run(["task", "show", "1"])).message).not.toContain("gate=1");
	});

	// statiolake/project-items#341: a drop says what its cleanup did, never
	// a stop or a removal that did not happen.
	it("answers a drop with what its cleanup stopped, removed and left", async () => {
		const { service, ports } = orchestrated();
		const run = (args: string[]) => viaSocket(service, args, coordinator);
		await run(["task", "new", "--title", "調査"]);
		await run(["task", "new", "--title", "修正"]);
		let steps: readonly string[] = [];
		(ports as { orchestrator: TellPorts["orchestrator"] }).orchestrator = {
			...ports.orchestrator,
			dropTask: async (id) => {
				await ports.service.dropTask(id);
				return { steps };
			},
		};
		const nothing = (await run(["task", "drop", "1"])).message;
		expect(nothing).not.toContain("エージェントを止め、worktree を消しました");
		expect(nothing).toContain(
			"止めたエージェントも消した worktree もありません",
		);
		expect(nothing).toContain(
			"ほかのタスクに移したエージェントとその worktree には触れていません",
		);
		steps = [
			"エージェント aaaa1111-0000 を止めた",
			"worktree /src/app_12 を削除し、ワークスペースを閉じた",
			"ワークスペース /src/app は残した (worktree ではない)",
		];
		const some = (await run(["task", "drop", "2"])).message;
		expect(some).toContain(
			"後片付け: エージェント aaaa1111-0000 を止めた。worktree /src/app_12 を削除し、ワークスペースを閉じた。ワークスペース /src/app は残した (worktree ではない)。",
		);
	});

	it("plans tasks as a DAG: --after, gates with their satisfier, deadlines, and task plan as text", async () => {
		const { service, ports } = orchestrated();
		const run = (args: string[]) => viaSocket(service, args, coordinator);
		await run([
			"task",
			"new",
			"--title",
			"API を先に",
			"--estimate",
			"L",
			"--scope",
			"src/api/",
		]);
		const ui = await run([
			"task",
			"new",
			"--title",
			"UI を後で",
			"--after",
			"1",
			"--deadline",
			"2099-01-01T09:00",
			"--scope",
			"src/ui",
		]);
		// Made in the leader's own turn: 確認中 until it ends.
		expect(ui.message).toContain(
			"%2 確認中 「UI を後で」 を作りました。計画の中で待ちます",
		);
		expect(ui.message).toContain("after: %1「API を先に」");
		readElsewhere(ports, 9);
		// A gate needs who satisfies it.
		await expect(
			run([
				"task",
				"gate",
				"new",
				"--expect",
				"2d",
				"--before",
				"2",
				"--until",
				"external:Bob",
			]),
		).rejects.toThrow(/ゲートには満たす者を付けてください/u);
		const gate = await run([
			"task",
			"gate",
			"new",
			"--expect",
			"2d",
			"--before",
			"2",
			"--until",
			"external:Bob",
			"--by",
			"upstream maintainer",
		]);
		// An agent's gate is made at once, with its second look after it.
		expect(gate.message.split("\n")[0]).toBe(
			"作りました: gate=1 open (external 'Bob') by upstream maintainer → t2 — 30 分ごとに確認、まだ一度もなし",
		);
		expect(gate.message).toContain("ゲートを作りました。見直してください:");
		// A cycle is refused when the edge is registered.
		await expect(run(["task", "after", "1", "2"])).rejects.toThrow(
			/%2 の後に %1 を置くと循環になります: %1 → %2 → %1/u,
		);
		const shown = (await run(["task", "show", "2"])).message;
		expect(shown).toContain("plan: %1, gate=1 external 'Bob' 待ち");
		expect(shown).toContain("deadline: ");
		const first = (await run(["task", "show", "1"])).message;
		expect(first).toContain("latest finish: ");
		const plan = (await run(["task", "plan"])).message;
		// The run queue first: what runs, of how many, and what waits.
		expect(plan.split("\n")[0]).toMatch(/^メンバー 0\/5 of 0/u);
		expect(plan.split("\n")[1]).toBe("優先度順: %1 (0) → %2 (-1)");
		expect(plan.split("\n").slice(3, 6)).toEqual([
			expect.stringMatching(/^⏸ %2 確認中 「UI を後で」 優先度 -1 ⏰ /u),
			expect.stringMatching(
				// No deadline of its own: the latest finish derived from %2's.
				/^ {2}▶ %1 確認中 「API を先に」 優先度 0 \[L\] \(遅くとも /u,
			),
			expect.stringMatching(
				/^ {2}◇ gate=1 open 「「Bob」」 by upstream maintainer/u,
			),
		]);
		// A task waiting in the plan is started on all the same
		// (statiolake/project-items#336): its wait is said, never a refusal.
		const started = await run([
			"agent",
			"new",
			"--workspace",
			"w1",
			"--profile",
			"claude",
			"--managed",
			"--task",
			"2",
			"--primary",
			"--name",
			"member-1",
		]);
		expect(started.message).toContain(
			"%2 は計画の中で %1, gate=1 external 'Bob' を待っています。待ちがもう要らなければ計画を直してください (task gate remove <g>、task after 2 <node> --remove)。",
		);
		// Passed: deleted, its record on the file only.
		await run(["task", "gate", "pass", "1", "--note", "マージされた"]);
		const after = (await run(["task", "show", "2"])).message;
		expect(after).toContain("plan: %1 待ち");
		expect(after).not.toContain("gate=1 external");
		await expect(run(["task", "gate", "pass", "1"])).rejects.toThrow(
			/gate=1 は満たされ \(リーダーが通した: マージされた\)、消しました/u,
		);
		void ports;
	});

	// statiolake/project-items#194, made strict: the task is said
	// (--task T) or said to be none (--no-task); nothing is filled.
	it("raises a separate trouble from no task with --no-task; a report from a finished task is raised, never refused", async () => {
		const { service } = orchestrated();
		const run = (args: string[]) => viaSocket(service, args, coordinator);
		const raised = await run([
			"trouble",
			"new",
			"--title",
			"DevHub への要望: 案内が分かりにくい",
			"--body",
			"どこで迷ったか",
			"--no-task",
		]);
		expect(raised.message).toMatch(
			/^困りごと trouble 1「DevHub への要望: 案内が分かりにくい」を別タスク %1 に上げました。作業を続けてください。$/u,
		);
		expect(raised.data).not.toHaveProperty("about");
		expect(() =>
			run(["trouble", "new", "--title", "止まる", "--body", "b", "--blocking"]),
		).toThrow(/--task <t>.*--no-task/u);
		await run(["task", "new", "--title", "済んだ"]);
		await run([
			"task",
			"done",
			"2",
			"--body",
			"終わりました",
			"--no-visual-appropriate",
		]);
		const late = await run([
			"trouble",
			"new",
			"--title",
			"完了後に気づいた",
			"--body",
			"通知が誤っていた",
			"--task",
			"2",
			"--blocking",
		]);
		// Never refused for the task's state: raised (apart, once it is done).
		expect(late.message).toContain("困りごと trouble 2「");
	});

	// statiolake/devhub#255: the trouble noun has the list and show every noun
	// with records has, and each list names the other where it is empty.
	it("trouble list and trouble show read the open reports; an empty list names the other noun's list", async () => {
		const { service } = orchestrated();
		const run = (args: string[]) => viaSocket(service, args, coordinator);
		const none = await run(["trouble", "list"]);
		expect(none.message).toMatch(/^開いている困りごとはありません/u);
		expect(none.message).toContain("escalation list");
		expect((await run(["escalation", "list"])).message).toContain(
			"trouble list",
		);
		await run([
			"trouble",
			"new",
			"--title",
			"案内が分かりにくい",
			"--body",
			"どこで迷ったか",
			"--no-task",
		]);
		const listed = await run(["trouble", "list"]);
		expect(listed.message).toMatch(
			/^trouble 1 {2}open {2}%1 {2}separate {2}/mu,
		);
		expect(listed.message).toContain("案内が分かりにくい");
		expect(listed.data).toMatchObject({
			troubles: [{ id: 1, title: "案内が分かりにくい" }],
		});
		expect((await run(["trouble", "list", "--task", "1"])).message).toContain(
			"trouble 1",
		);
		const shown = await run(["trouble", "show", "1"]);
		expect(shown.message).toContain("案内が分かりにくい");
		expect(shown.message).toContain("どこで迷ったか");
		await expect(run(["trouble", "show", "9"])).rejects.toThrow(
			/trouble list/u,
		);
	});

	// statiolake/project-items#195: a report is revised into a better one
	// by anyone — the member, a leader turn, the person — and moved to a
	// separate task by anyone; it stands as it was, its words before kept.
	it("trouble edit: anyone revises a report's words; it stands with its number, the words it had kept with who and when; trouble separate is anyone's too", async () => {
		const { service, ports } = orchestrated();
		const run = (args: string[], caller = coordinator) =>
			viaSocket(service, args, caller);
		await run(["task", "new", "--title", "不具合の例"]);
		ports.service.bindTask(1, ["aaaa1111-0000"], "primary");
		const worker = callerFromOrigin("local\tscratch\taaaa1111-0000");
		const raised = await run([
			"trouble",
			"new",
			"--title",
			"壊れた",
			"--body",
			"動かない",
			"--blocking",
			"--task",
			"1",
		]);
		expect(raised.message).toContain("困りごと trouble 1「");
		// The member revises the leader's report: no ownership check.
		const byMember = await run(
			["trouble", "edit", "1", "--title", "worktree を作れない"],
			worker,
		);
		expect(byMember.message).toMatch(
			/^trouble 1「worktree を作れない」を書き直しました。状態はそのままで/u,
		);
		// The person, at the CLI (no caller), revises its body.
		await viaSocket(
			service,
			["trouble", "edit", "1", "--body", "git worktree add が exit 128"],
			undefined,
		);
		const now = ports.service.trouble(1)!;
		expect(now).toMatchObject({
			id: 1,
			taskId: 1,
			blocking: true,
			title: "worktree を作れない",
			markdown: "git worktree add が exit 128",
		});
		expect(now.handled).toBeUndefined();
		expect(
			now.revisions?.map((one) => [one.by, one.title, one.markdown]),
		).toEqual([
			["aaaa1111-0000", "壊れた", "動かない"],
			["person", "worktree を作れない", "動かない"],
		]);
		// Said where the report is read.
		const shown = (await run(["task", "show", "1"])).message;
		expect(shown).toContain("revised: by aaaa1111-0000");
		expect(shown).toContain("revised: by person");
		// Nothing to revise: refused, saying so.
		await expect(
			run(["trouble", "edit", "1", "--title", "worktree を作れない"]),
		).rejects.toThrow(/says that already/u);
		expect(parseTellArguments(["trouble", "edit", "1"])).toMatchObject({
			kind: "invalid",
		});
		// Moved by the member, which did not raise it.
		await run(["trouble", "separate", "1", "--reason", "回避できた"], worker);
		expect(ports.service.trouble(1)?.moved?.by).toBe("aaaa1111-0000");
		// On a task of its own now, named after it: revised, the task's name
		// follows (the board's line says the new words too).
		const own = ports.service.trouble(1)!.taskId;
		expect(ports.service.task(own)?.title).toBe(
			"困りごと: worktree を作れない",
		);
		await run([
			"trouble",
			"edit",
			"1",
			"--title",
			"git worktree add が失敗する",
		]);
		expect(ports.service.task(own)?.title).toBe(
			"困りごと: git worktree add が失敗する",
		);
		// A name someone gave it is theirs: kept.
		await run(["task", "edit", String(own), "--title", "worktree の件"]);
		await run(["trouble", "edit", "1", "--title", "worktree を作れない (再)"]);
		expect(ports.service.task(own)?.title).toBe("worktree の件");
	});

	// statiolake/project-items#191: a trouble reads as an escalation
	// does wherever the CLI lists them: on the board the same line in the
	// same place (`? trouble N 「…」 asked …`), in `task show` the same block
	// (number and title, origin, the body, its buttons).
	it("lists a trouble as it lists an escalation: the board's line, task show's block", async () => {
		const { service } = orchestrated();
		const run = (args: string[]) => viaSocket(service, args, coordinator);
		await run(["task", "new", "--title", "完了の例"]);
		await run(["task", "new", "--title", "不具合の例"]);
		await run([
			"task",
			"done",
			"1",
			"--body",
			"終わりました",
			"--no-visual-appropriate",
		]);
		const raised = await run([
			"trouble",
			"new",
			"--title",
			"通知が誤っている",
			"--body",
			"CI は通っている",
			"--blocking",
			"--task",
			"2",
		]);
		// Under the task's own line (`status`, and the board's 回答待ち from
		// the same lines): an escalation's is `? !N 「…」 asked 3s ago`.
		expect(raised.message).toContain("困りごと trouble 1「");
		expect((await run(["status", "%2"])).message.split("\n")[1]).toMatch(
			/^\? trouble 1 「通知が誤っている」 asked \d+s ago$/u,
		);
		// An escalation's block (`task show` prints it so once shown; a
		// draft, as here, `escalation show` does), and the report's.
		const done = (await run(["escalation", "show", "1"])).message;
		const trouble = (await run(["task", "show", "2"])).message;
		// Lines either may have or not (what DevHub recorded raising it,
		// its links) aside.
		const shape = (lines: readonly string[]) =>
			lines
				.filter((line) => !/^(起票のきっかけ|links): /u.test(line))
				.map((line) =>
					line
						.replace(/^(!\d+|trouble \d+) .*$/u, "<ref> <title>")
						.replace(/^origin: .*$/u, "origin: <origin>")
						.replace(/^--- the (question|report), .*$/u, "--- <at>")
						.replace(/^(options|actions): .*$/u, "<buttons>"),
				);
		expect(shape(done.split("\n").slice(1))).toEqual([
			"<ref> <title>",
			"origin: <origin>",
			"--- <at>",
			"終わりました",
			"<buttons>",
		]);
		expect(shape(trouble.split("\n\n")[1]!.split("\n"))).toEqual([
			"<ref> <title>",
			"origin: <origin>",
			"--- <at>",
			"CI は通っている",
			"<buttons>",
		]);
		expect(trouble).toContain('actions: "再試行", "閉じる"');
		expect(trouble).not.toMatch(/^trouble 1 \(blocking/mu);
	});

	it("gives a new task a priority by --priority / --priority-before / --priority-after, else below the lowest, and task priority moves it", async () => {
		const { service, ports } = orchestrated();
		const run = (args: string[]) => viaSocket(service, args, coordinator);
		const last = await run(["task", "new", "--title", "A"]);
		expect(last.message).toContain(
			"優先度 0: 計画の順で 1/1 (既定で最下位です",
		);
		expect(last.message).toContain("plan: runnable, priority 0");
		await run(["task", "new", "--title", "B"]);
		const first = await run([
			"task",
			"new",
			"--title",
			"C",
			"--priority",
			"10",
		]);
		expect(first.message).toContain("優先度 10: 計画の順で 1/3。");
		await run(["task", "new", "--title", "D", "--priority-before", "2"]);
		await run(["task", "new", "--title", "E", "--priority-after", "3"]);
		expect(ports.service.wire().plan.run!.order).toEqual([3, 5, 1, 4, 2]);
		// A taken value is refused, with free ones next to it.
		await expect(
			Promise.resolve().then(() =>
				run(["task", "new", "--title", "F", "--priority", "10"]),
			),
		).rejects.toThrow(/priority 10 is %3's/u);
		await expect(
			Promise.resolve().then(() =>
				run([
					"task",
					"new",
					"--title",
					"F",
					"--priority",
					"1",
					"--priority-after",
					"2",
				]),
			),
		).rejects.toThrow(/どれか 1 つにしてください/u);
		await expect(
			Promise.resolve().then(() =>
				run(["task", "new", "--title", "F", "--priority-before", "99"]),
			),
		).rejects.toThrow(/not an open task/u);
		const moved = await run([
			"task",
			"priority",
			"set",
			"2",
			"3",
			"5",
			"1",
			"4",
		]);
		expect(moved.message).toContain("%2 → %3 → %5 → %1 → %4");
		expect(ports.service.wire().plan.run!.order).toEqual([2, 3, 5, 1, 4]);

		await expect(
			run(["task", "priority", "set", "4", "4", "1", "2", "3"]),
		).rejects.toThrow(/開いているタスクをすべて 1 回ずつ渡してください/u);
		expect(ports.service.wire().plan.run!.order).toEqual([2, 3, 5, 1, 4]);
	});

	it("sets the dependencies between tasks as one change (task deps set)", async () => {
		const { service, ports } = orchestrated();
		const run = (args: string[]) => viaSocket(service, args, coordinator);
		for (const title of ["A", "B", "C", "D"])
			await run(["task", "new", "--title", title]);
		await run(["task", "after", "3", "1"]);
		const answer = await run(["task", "deps", "set", "3=2", "4=1,3"]);
		expect(answer.message).toContain(
			"依存を 1 つの変更として設定しました: + %2 のあとに %3, + %1 のあとに %4, + %3 のあとに %4, - %1 のあとに %3。",
		);
		const after = (id: number) =>
			ports.service
				.taskWires()
				.find((one) => one.id === id)!
				.plan.after.map((one) => one.ref);
		expect(after(3)).toEqual(["t2"]);
		expect([...after(4)].sort()).toEqual(["t1", "t3"]);
		// Refused whole: a cycle in the result, or a task not there.
		await expect(run(["task", "deps", "set", "2=4"])).rejects.toThrow(
			/循環になります/u,
		);
		await expect(run(["task", "deps", "set", "3=2,9"])).rejects.toThrow();
		expect(after(3)).toEqual(["t2"]);
		// Already so: nothing.
		expect((await run(["task", "deps", "set", "3=2"])).message).toContain(
			"依存はすでにそのとおり",
		);
	});

	it("refuses an unordered scope overlap: an ordinary task between the two orders them", async () => {
		const { service } = orchestrated();
		const run = (args: string[]) => viaSocket(service, args, coordinator);
		await run(["task", "new", "--title", "A", "--scope", "src/x.ts"]);
		await expect(
			run(["task", "new", "--title", "B", "--scope", "src/"]),
		).rejects.toThrow(
			/task new を断りました: スコープ \(src\/x\.ts\) が %1 と重なり、2 つに順序がありません.*--after 1 \/ --before 1.*何も作っていません。/u,
		);
		// Ordered, it is made.
		const b = await run([
			"task",
			"new",
			"--title",
			"B",
			"--scope",
			"src/",
			"--after",
			"1",
		]);
		expect(b.message).toMatch(/^%2 確認中 「B」 を作りました/u);
		// An edit that would make an overlap is refused too.
		await run(["task", "new", "--title", "C", "--scope", "docs/"]);
		await expect(
			run(["task", "edit", "3", "--scope", "src/x.ts"]),
		).rejects.toThrow(/が %1 と重なり、2 つに順序がありません/u);
		// A merge conflict is an ordinary task between the two.
		const made = await run([
			"task",
			"new",
			"--title",
			"統合: #1 と #2 のマージ衝突",
			"--after",
			"1",
			"--before",
			"2",
			"--scope",
			"src/x.ts",
		]);
		expect(made.message).toMatch(
			/^%4 確認中 「統合: #1 と #2 のマージ衝突」 を作りました/u,
		);
	});

	it("refuses a gate before a task whose card is unread or not blocked (here: someone else's Issue, which no workflow holds)", async () => {
		const { service, ports } = orchestrated();
		ports.gateRuleOn = true;
		const run = (args: string[]) => viaSocket(service, args, coordinator);
		await run([
			"task",
			"new",
			"--title",
			"API",
			"--issue",
			"https://github.com/acme/app/issues/42",
		]);
		const gate = [
			"task",
			"gate",
			"new",
			"--expect",
			"2d",
			"--before",
			"1",
			"--until",
			"external:Bob",
			"--by",
			"upstream maintainer",
		];
		// Not read yet: its lane is not known, so refused.
		ports.readsOpen = false;
		ports.cards = [];
		await expect(run(gate)).rejects.toThrow(
			/gate=1 は付けられません: .*まだ GitHub から読めていない.*work = "waiting"/u,
		);
		// Read, someone else's and with no workflow: its assignee holds
		// nothing, the card is workable, so refused too (statiolake/devhub#248).
		readElsewhere(ports, 42);
		await expect(run(gate)).rejects.toThrow(
			/には進められるカード \(開いていて、ワークフローの状態が止めていない\)/u,
		);
	});

	it("says the same members' count in orchestrator status as in task plan: one count, run_background's (Issue #48)", async () => {
		const { service } = orchestrated();
		const run = (args: string[]) => viaSocket(service, args, coordinator);
		for (const title of ["A", "B", "C"])
			await run(["task", "new", "--title", title]);
		const status = (await run(["orchestrator", "status"])).message;
		const header = (await run(["task", "plan"])).message.split("\n")[0]!;
		const words = /メンバー \d+\/\d+ of \d+/u;
		expect(header).toMatch(/^メンバー 0\/5 of 0/u);
		expect(status.match(words)?.[0]).toBe(header.match(words)?.[0]);
	});

	it("orders the plan by priority (task priority), and accepts a start the same with the slots free or full", async () => {
		const { service, ports } = orchestrated();
		const run = (args: string[]) => viaSocket(service, args, coordinator);
		for (const title of ["A", "B", "C"])
			await run(["task", "new", "--title", title]);
		const ordered = await run(["task", "priority", "set", "3", "1", "2"]);
		expect(ordered.message).toContain("優先度順: %3 → %1 → %2。");
		const data = (await run(["task", "plan"])).data as {
			tasks: { id: number; plan: { queue?: unknown }; questions: unknown[] }[];
			run: { order: number[]; limit: number; words: string };
		};
		expect(data.run).toMatchObject({
			order: [3, 1, 2],
			limit: 5,
			words: expect.stringMatching(/^メンバー 0\/5 of 0/u),
		});
		expect(data.tasks.map((one) => one.id)).toEqual([1, 2, 3]);
		// No task carries a place in a queue.
		expect(data.tasks[2]!.plan.queue).toBeUndefined();
		const accepted: unknown[] = [];
		(ports.orchestrator as { runBackground?: unknown }).runBackground = (
			task: number,
			start: unknown,
		) => accepted.push([task, start]);
		const args = [
			"agent",
			"new",
			"--workspace",
			"w1",
			"--profile",
			"claude",
			"--managed",
			"--task",
			"2",
			"--name",
			"B",
			"--prompt",
			"B をやる",
			"--primary",
		];
		const replies: string[] = [];
		for (const mode of ["full", "saving"]) {
			await run(["orchestrator", "mode", mode]);
			replies.push((await run(args)).message);
		}
		// One reply whatever the slots: nothing says it waits.
		expect(replies[0]).toBe(replies[1]);
		expect(replies[0]).toMatch(
			/^開始しました: DevHub が %2 の agent new を実行し/u,
		);
		expect(replies[0]).not.toMatch(/queue|待ち|unqueue/u);
		expect(accepted).toHaveLength(2);
		await expect(
			Promise.resolve().then(() => run(["task", "unqueue", "2"])),
		).rejects.toThrow(/task unqueue はなくなりました/u);
	});

	const ORCHESTRATOR = "bbbb2222-0000";

	function orchestrated() {
		const world = setup();
		world.conversation.pending = [];
		world.ports.service.assign(ORCHESTRATOR);
		return world;
	}

	it("in direct talk, refuses the orchestrator's acts on the agent and the agent's escalations, and no one else's", async () => {
		const { service, ports } = orchestrated();
		const task = ports.service.newTask({ title: "移行" });
		ports.service.bindTask(task.id, ["aaaa1111-0000"], "primary");
		ports.service.setDirectTalk("aaaa1111-0000", true);
		const worker = callerFromOrigin("local\tscratch\taaaa1111-0000");
		await expect(
			viaSocket(
				service,
				["agent", "send", "aaaa", "--text", "続けて"],
				coordinator,
			),
		).rejects.toThrow(/直接会話中/u);
		await expect(
			viaSocket(service, ["agent", "stop", "aaaa"], coordinator),
		).rejects.toThrow(/直接会話中/u);
		// Reading is the orchestrator's still.
		await viaSocket(service, ["agent", "read", "aaaa"], coordinator);
		// Anyone else may write to it.
		await viaSocket(
			service,
			["agent", "send", "aaaa", "--text", "やあ"],
			undefined,
		);
		await expect(
			viaSocket(
				service,
				[
					"escalation",
					"new",
					"--task",
					"1",
					"--title",
					"流す",
					"--body",
					BRIEF,
				],
				worker,
			),
		).rejects.toThrow(/マスターと直接会話中です/u);
		await expect(
			viaSocket(
				service,
				["agent", "send", ORCHESTRATOR, "--text", "聞いて"],
				worker,
			),
		).rejects.toThrow(/マスターと直接会話中です/u);
		// Over: as ever.
		ports.service.setDirectTalk("aaaa1111-0000", false);
		await new Promise((resolve) => setTimeout(resolve, 0));
		await viaSocket(
			service,
			["agent", "send", "aaaa", "--text", "続けて"],
			coordinator,
		);
	});

	// statiolake/project-items#168: the command line's --event and --pr
	// reach the orchestrator, through the mapping the app raises with.
	it("raises a member's suppress_event with its --event and --pr, as the app maps it", async () => {
		const { service, ports } = orchestrated();
		const PR = "https://github.com/acme/app/pull/42";
		const fresh = ports.service.newTask({
			title: "移行",
			issue: "https://github.com/acme/app/issues/1",
		});
		const task = ports.store.syncPulls(fresh.id, [PR], fresh.updatedAt);
		ports.service.bindTask(task.id, ["aaaa1111-0000"], "primary");
		// What it mutes stands on the task: its pull request's CI failing.
		ports.store.setStandings(
			() => false,
			() => [
				{
					subject: `task ${String(task.id)}`,
					kind: "ci_failing",
					marks: `${PR}@abc1234`,
					text: "CI が失敗しています",
					at: 1,
				},
			],
		);
		const worker = callerFromOrigin("local\tscratch\taaaa1111-0000");
		const made = await viaSocket(
			service,
			[
				"escalation",
				"new",
				"--event",
				"ci_failing",
				"--pr",
				PR,
				"--task",
				String(task.id),
				"--title",
				"外部要因の CI 失敗の通知を止めたい",
				"--body",
				BRIEF,
			],
			worker,
		);
		expect(made.data).toMatchObject({
			kind: "suppress_event",
			suppress: { event: "ci_failing", subject: PR },
		});
	});

	it("maps escalation new's request to the orchestrator's whole: every field but the attachments, drawn into the body", () => {
		const request = {
			taskId: 3,
			raisedBy: "aaaa1111-0000",
			title: "t",
			markdown: "words",
			kind: "suppress_event",
			step: "s",
			suppress: {
				event: "ci_failing",
				subject: "https://github.com/acme/app/pull/42",
			},
			options: ["a"],
			origin: "member",
			links: ["https://example.com"],
			linkLabels: { "https://example.com": "l" },
			attachments: [{ name: "a.png", bytes: new Uint8Array() }],
			visual: "not-appropriate",
			agentId: "aaaa1111-0000",
			checks: [
				"--link devhub:task/9 は行き先がない (…) ので、リンクから外しました。",
			],
		} as const satisfies Required<TellNewEscalation>;
		const { attachments: _attachments, ...rest } = request;
		void _attachments;
		expect(escalationRequest(request, "words + files")).toEqual({
			...rest,
			markdown: "words + files",
		});
	});

	it("makes, edits, parks behind a gate, links, binds and completes a task, and lists it", async () => {
		const { service, ports } = orchestrated();
		const made = await viaSocket(
			service,
			["task", "new", "--title", "ログイン 500 の修正"],
			coordinator,
		);
		expect(made.data).toMatchObject({ id: 1, state: "checking" });
		expect(made.data).not.toHaveProperty("issue");
		expect(made.message).toMatch(
			/%1 確認中 「ログイン 500 の修正」 を作りました/u,
		);
		expect(() =>
			viaSocket(
				service,
				[
					"task",
					"link",
					"1",
					"https://github.com/acme/app/pull/128=ログイン 500 の PR",
				],
				coordinator,
			),
		).toThrow(/タスクのリンクにはもうラベルがありません/u);
		await viaSocket(
			service,
			["task", "bind", "%1", "Claude 1", "--primary"],
			coordinator,
		);
		const edited = await viaSocket(
			service,
			["task", "edit", "#1", "--estimate", "S"],
			coordinator,
		);
		expect(edited.data).toMatchObject({
			agents: [{ agentId: "aaaa1111-0000", name: "Claude 1" }],
		});
		await viaSocket(
			service,
			[
				"task",
				"gate",
				"new",
				"--expect",
				"2d",
				"--before",
				"1",
				"--until",
				"external:'Bob の返事'",
				"--by",
				"Bob",
			],
			coordinator,
		);
		const shown = await viaSocket(service, ["task", "show", "1"], coordinator);
		expect(shown.message).toContain(
			"after: gate=1 external 'Bob の返事' (by Bob)",
		);
		expect(shown.message).toContain("agents: 主担当 Claude 1 (aaaa1111, ");
		expect(
			(await viaSocket(service, ["task", "list"], coordinator)).message,
		).toBe("%1 処理中 「ログイン 500 の修正」");
		await viaSocket(service, ["task", "unbind", "1", "Claude 1"], coordinator);
		await expect(
			viaSocket(
				service,
				["task", "unlink", "1", "https://github.com/acme/app/issues/128"],
				coordinator,
			),
		).rejects.toThrow(/は GitHub の pull request の URL ではありません/u);
		// Drop is the leader's: an agent with no task of its own is told to ask it.
		await expect(
			viaSocket(
				service,
				["task", "drop", "1"],
				callerFromOrigin("local\tscratch\tcccc3333-0000"),
			),
		).rejects.toThrow(/task drop はリーダーが実行します/u);
		// task done raises the task's done escalation as its draft, shown
		// (never screened) once its raiser stops; the person's 完了 closes
		// the task.
		const done = await viaSocket(
			service,
			["task", "done", "1", "--body", BRIEF],
			coordinator,
		);
		expect(done.message).toMatch(/^完了を報告しました: !\d+/u);
		expect(
			ports.service
				.escalations()
				.find((one) => one.kind === "done" && one.taskId === 1)?.draft,
		).toBeDefined();
		// Its raiser stopped: shown.
		withAgent(ports, "bbbb2222-0000", { status: "idle" });
		ports.service.observe();
		const review = ports.service
			.escalations()
			.find((one) => one.kind === "done" && one.taskId === 1)!;
		expect(review.draft).toBeUndefined();
		expect(review.screening).toBeUndefined();
		await ports.service.answer(review.id, "完了", "完了");
		await new Promise((done) => setTimeout(done, 0));
		expect(ports.service.task(1)).toBeUndefined();
		expect(
			(await viaSocket(service, ["task", "list"], coordinator)).message,
		).toMatch(/^開いているタスクはありません/u);
		expect(() =>
			viaSocket(service, ["task", "list", "--all"], coordinator),
		).toThrow(/task list --all はなくなりました/u);
		// Closed is not gone (#207): shown as what it was, from the archive.
		expect(
			(await viaSocket(service, ["task", "show", "1"], coordinator)).message,
		).toMatch(/^%1 「[^」]+」: \S+ に 完了 で閉じました/u);
		// No status is set by a command: it is the plan's.
		expect(
			parseTellArguments(["task", "status", "1", "waiting"]),
		).toMatchObject({ kind: "invalid" });
	});

	it("lists, boards and counts DevHub's escalation that names no task on its tracking task, like any", async () => {
		const { service, ports } = orchestrated();
		const raised = ports.store.raiseByDevhub(
			{
				// A CLI's permission prompt of an agent no task has.
				condition: {
					subject: "devhub",
					kind: "permission",
					marks: "agent=w9 request=r1",
				},
				title: "権限の確認: W9 が rm を",
				markdown: "- rm -rf build",
			},
			Date.now(),
		).escalation;
		const on = ports.service.task(raised.taskId)!;
		expect(on).toMatchObject({
			tracking: true,
			title: "権限の確認: W9 が rm を を追跡",
		});
		const id = String(raised.id);
		const list = (await viaSocket(service, ["escalation", "list"], coordinator))
			.message;
		expect(list).toContain(`!${id}  open  %${String(on.id)}  question `);
		expect(list).not.toContain("undefined");
		const board = await viaSocket(service, ["board"], coordinator);
		expect(board.message).toContain(
			"回答待ち answer — マスターの答え待ち (1):",
		);
		expect(board.message).toContain(`? !${id} 「権限の確認: W9`);
		expect(board.message).not.toContain("about no task");
		expect(board.data).not.toHaveProperty("untasked");
		const status = await viaSocket(
			service,
			["orchestrator", "status"],
			coordinator,
		);
		expect(status.message).toContain("回答待ち 1");
		expect(status.message).not.toContain("タスクのないエスカレーション");
		expect(status.data).not.toMatchObject({ counts: { untasked: 1 } });
		expect(status.message).not.toMatch(/警報|alarm/u);
		// Its kind once: the subject leads with it.
		const shown = (
			await viaSocket(service, ["escalation", "show", id], coordinator)
		).message;
		expect(shown).toContain("origin: devhub (permission agent=w9 request=r1)");
		expect(shown).toContain(`task: %${String(on.id)}`);
		expect(shown).not.toMatch(/警報|alarm/u);
	});

	it("asks one question per escalation, on a task, and shows and lists it", async () => {
		const { service, ports } = orchestrated();
		expect(
			parseTellArguments([
				"escalation",
				"new",
				"--title",
				"x",
				"--body",
				BRIEF,
			]),
		).toMatchObject({
			kind: "invalid",
			message: expect.stringMatching(/--task を付けてください/u),
		});
		await viaSocket(service, ["task", "new", "--title", "移行"], coordinator);
		const made = await viaSocket(
			service,
			[
				"escalation",
				"new",
				"--task",
				"1",
				"--title",
				"本番DBのマイグレーション",
				"--body",
				`${BRIEF}\n実行してよいですか?`,
				"--link",
				"https://github.com/acme/app/pull/7",
			],
			undefined,
		);
		// A draft first, the task's: on the board once shown.
		expect(made.data).toMatchObject({
			id: 1,
			taskId: 1,
			state: "draft",
		});
		expect(made.message).toMatch(/の下書きとして上げました/u);
		expect(made.message).toMatch(/マスターのボードに出ます/u);
		// The router's turn that made the task ends: it is on the board.
		ports.spaces = ports.spaces.map((space) => ({
			...space,
			agents: space.agents.map((one) =>
				one.id === ORCHESTRATOR ? { ...one, status: "idle" } : one,
			),
		}));
		ports.service.observe();
		expect(ports.service.escalation(1)?.draft).toBeUndefined();
		expect(ports.service.taskStates().get(1)?.kind).toBe("answer");
		await ports.service.answer(1, "実行してよい");
		// Closed, it is kept (the last ones) and shown answered; the list is
		// of the pending ones.
		const answered = await viaSocket(
			service,
			["escalation", "show", "1"],
			coordinator,
		);
		expect(answered.message).toContain("[answered]");
		expect(answered.message).toContain("実行してよい");
		expect(
			(await viaSocket(service, ["escalation", "list"], coordinator)).message,
		).toMatch(/^エスカレーションはありません \(.*trouble list です\)。$/u);
		// A follow-up is a new one; one that no longer stands is withdrawn.
		await viaSocket(
			service,
			[
				"escalation",
				"new",
				"--task",
				"1",
				"--title",
				"staging も",
				"--body",
				BRIEF,
			],
			undefined,
		);
		await viaSocket(
			service,
			["escalation", "withdraw", "!2", "--note", "不要"],
			coordinator,
		);
		expect(() =>
			viaSocket(
				service,
				["escalation", "list", "--state", "withdrawn", "--task", "1"],
				coordinator,
			),
		).toThrow(/--state withdrawn はなくなりました/u);
		// A CLI's prompt and question DevHub raises are of the kind
		// observed: the old names are refused, naming it.
		for (const kind of ["permission", "member_question"])
			expect(
				parseTellArguments(["escalation", "list", "--kind", kind]),
			).toMatchObject({
				kind: "invalid",
				message: expect.stringMatching(
					new RegExp(
						`--kind ${kind} はなくなりました。.*は --kind question です`,
						"u",
					),
				),
			});
		// What each was raised in, recorded by DevHub: nothing known here (no
		// caller's turn), so none — never "unknown". A filter over the open
		// ones (the closed ones are gone).
		expect((made.data as { cause?: unknown }).cause).toBeUndefined();
		expect(
			(
				await viaSocket(
					service,
					["escalation", "list", "--cause", "timer.review_plan"],
					coordinator,
				)
			).message,
		).toMatch(
			/^timer\.review_plan で上がったエスカレーションはありません \(.*trouble list です\)。$/u,
		);
		// The verbs of a thread are gone, each saying where its job went.
		for (const verb of ["ask", "hold", "wait", "resume", "close", "link"])
			expect(parseTellArguments(["escalation", verb, "1"])).toMatchObject({
				kind: "invalid",
				message: expect.stringMatching(
					/はなくなりました。エスカレーションは 1 つの問いとその答えです/u,
				),
			});
		// No question on a done task.
		ports.store.complete(1, undefined, Date.now());
		await expect(
			viaSocket(
				service,
				["escalation", "new", "--task", "1", "--title", "x", "--body", BRIEF],
				undefined,
			),
		).rejects.toThrow(
			/%1 「[^」]+」: \S+ に 完了 で閉じました.*。閉じたものは読むだけで、何も変えていません/u,
		);
	});

	it("attaches the pictures the command sent, and refuses what is not one", async () => {
		const { service, ports } = orchestrated();
		ports.service.newTask({ title: "ログイン画面" });
		const png = Buffer.from([
			0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1,
		]);
		const send = (argv: readonly string[], files: Record<string, string>) => {
			const words = tellFromWords(
				argv,
				"/srv/app",
				"/home/d",
				undefined,
				files,
			);
			if (words.kind !== "tell") throw new Error(JSON.stringify(words));
			return service.run(words.command, undefined);
		};
		const raise = (...attach: string[]) => [
			"escalation",
			"new",
			"--task",
			"1",
			"--title",
			"ログイン画面の新デザインを出してよいか",
			"--body",
			`${BRIEF}\n\n![修正後](shot.png)\n\n![修正前](before.png)`,
			...attach.flatMap((one) => ["--attach", one]),
		];
		const made = await send(
			raise("out/shot.png=修正後のログイン画面", "before.png=修正前"),
			{
				"/srv/app/out/shot.png": png.toString("base64"),
				"/srv/app/before.png": png.toString("base64"),
			},
		);
		expect(made.message).toContain(
			"画像を 2 枚、本文の置いた箇所に添付しました",
		);
		expect(
			ports.attached
				.at(-1)!
				.map((one) => [one.name, one.caption, one.bytes.length]),
		).toEqual([
			["shot.png", "修正後のログイン画面", png.length],
			["before.png", "修正前", png.length],
		]);
		await expect(
			send(raise("notes.txt"), { "/srv/app/notes.txt": "aGk=" }),
		).rejects.toThrow(/notes.txt は画像ではありません/u);
		expect(parseTellArguments(raise("att-00000000"))).toMatchObject({
			kind: "invalid",
			message: expect.stringMatching(/添付の id はなくなりました/u),
		});
		expect(parseTellArguments(["attachment", "add", "shot.png"])).toMatchObject(
			{
				kind: "invalid",
				message: expect.stringMatching(/escalation new --attach/u),
			},
		);
	});

	it("escalation answer is gone: the screening turn answers with escalation screen ID answer; the board is the person's", () => {
		for (const line of [
			["escalation", "answer", "1", "--yes", "--reason", "x"],
			["escalation", "answer", "1", "--option", "a"],
		])
			expect(parseTellArguments(line)).toMatchObject({
				kind: "invalid",
				message: expect.stringMatching(
					/escalation answer はなくなりました。.*escalation screen ID answer --text/u,
				),
			});
		const ports = new FakePorts();
		expect(Object.keys(ports.orchestrator).sort()).toEqual(
			[
				"acknowledge",
				"answerFor",
				"beginStart",
				"bindTask",
				"choosePrimary",
				"passTrouble",
				"resolveTrouble",
				"succeedTaskAgent",
				"tellLeader",
				"board",
				"finishTask",
				"dropTask",
				"cleanupTask",
				"configuredRoot",
				"editTask",
				"emit",
				"escalations",
				"editEdges",
				"editGate",
				"events",
				"focus",
				"linkPull",
				"mode",
				"newGate",
				"newTask",
				"passGate",
				"readCards",
				"pause",
				"pickAgent",
				"raise",
				"recheck",
				"raiseTrouble",
				"separateTrouble",
				"reviseTrouble",
				"decoy",
				"decoyCounts",
				"forwardQuestion",
				"removeGate",
				"resume",
				"resumeTarget",
				"screen",
				"setDeadline",
				"setMode",
				"standing",
				"cardState",
				"start",
				"stopFork",
				"status",
				"tasks",
				"timers",
				"reraiseEscalation",
				"routerContext",
				"planReview",
				"unbindTask",
				"unlinkPull",
				"placementProblem",
				"setPriorityOrder",
				"instructMember",
				"taskHeldBy",
				"editEscalation",
				"editMemory",
				"forks",
				"dropFork",
				"dropWaitingForks",
				"waitGate",
				"withdraw",
				"gateMetHow",
				"closed",
				"sessionGone",
				"folderGone",
			].sort(),
		);
		// Nothing a tell command can carry reaches an answer.
		const source = readFileSync(
			new URL("./service.ts", import.meta.url),
			"utf8",
		);
		expect(source).not.toMatch(/\.answer\(\s*command\.id/u);
		expect(source).not.toMatch(/role:\s*"human"/u);
	});

	it("starts one with every choice named, and only one", async () => {
		const { service, ports } = setup();
		await expect(
			viaSocket(service, ["orchestrator", "start"], coordinator),
		).rejects.toThrow(
			/--root <path> を付けてください.*\/Users\/me\/orchestrator/u,
		);
		expect(ports.calls).toEqual([]);
		// Its profile is gone: it always runs Claude Code, on [orchestrator] model.
		await expect(async () =>
			viaSocket(
				service,
				["orchestrator", "start", "--root", "/srv/o", "--profile", "claude"],
				coordinator,
			),
		).rejects.toThrow(
			/--profile はなくなりました。.*\[orchestrator\] model、effort、env/u,
		);
		await viaSocket(
			service,
			["orchestrator", "start", "--root", "/srv/o"],
			undefined,
		);
		expect(ports.calls).toEqual(["orchestrator-start /srv/o"]);
		// The init line, then the person's grant DevHub says for them.
		expect(ports.delivered[0]?.[1]).toContain(GRANT_HEAD);
		expect(ports.delivered[0]?.[1]?.split("\n\n---\n\n")[0]).toBe(
			"[devhub.init] — devhub --tell board で現状を確認してください。",
		);
		await expect(
			viaSocket(
				service,
				["orchestrator", "start", "--root", "/srv/o"],
				undefined,
			),
		).rejects.toThrow(/もう動いています/u);
		const status = await viaSocket(
			service,
			["orchestrator", "status"],
			undefined,
		);
		expect(status.data).toMatchObject({ agentId: ORCHESTRATOR });
	});

	it("gives one subject's whole state in one call: a task, an item, or an agent", async () => {
		const { service, ports } = orchestrated();
		const PR = "https://github.com/acme/app/pull/9";
		ports.items = [
			{
				item: { repo: "acme/app", number: 9, title: "設定画面", url: PR },
				kind: "pr",
				state: "open",
				// Not the person's: no task is made for it (an assigned one gets one).
				assignedToMe: false,
				projects: [{ project: "acme/7", lane: "Review" }],
				pull: {
					number: 9,
					url: PR,
					state: "open",
					review: "changes_requested",
					unresolved: 2,
					// The threads waiting on us: what review_comments counts.
					awaiting: 2,
					checks: "failing",
				},
			},
		];
		const lonely = await viaSocket(
			service,
			["--json", "status", "acme/app#9"],
			undefined,
		);
		expect(lonely.data).toMatchObject({
			subject: "item",
			item: {
				kind: "pr",
				ref: "pr=acme/app#9",
				state: "open",
				assigned: false,
				inPopulation: false,
				projects: [{ project: "acme/7", lane: "Review" }],
				pullRequest: { review: "changes_requested", unresolved: 2 },
			},
			tasks: [],
		});
		const worker = ports.spaces[0]!.agents[0]!;
		ports.spaces[0] = {
			...ports.spaces[0]!,
			agents: [{ ...worker, status: "idle", managed: true }],
		};
		const made = ports.service.newTask({
			title: "設定画面のレビュー対応",
			issue: "https://github.com/acme/app/issues/8",
		});
		const task = ports.store.syncPulls(made.id, [PR], made.updatedAt);
		ports.service.bindTask(task.id, [worker.id], "primary");
		// Its agent idle past the grace a task gets once it can move.
		ports.clock.now += 10 * 60_000;
		ports.service.observe();
		const linked = await viaSocket(
			service,
			["--json", "status", PR],
			undefined,
		);
		// Its Issue's card not read yet: 未読. Its events wait for the cards
		// (DevHub says nothing of its own about a task it cannot place): no
		// run went to its member.
		expect(linked.data).toMatchObject({
			needsAction: null,
			tasks: [{ id: task.id, state: "unread" }],
		});
		const byTask = await viaSocket(
			service,
			["--json", "status", `%${String(task.id)}`],
			undefined,
		);
		expect(byTask.data).toMatchObject({
			subject: "task",
			task: { id: task.id },
			items: [{ ref: "pr=acme/app#9", pullRequest: { checks: "failing" } }],
			agents: [{ id: worker.id, status: "idle" }],
		});
		// What its member must hear is the task's rows to it, not a leader line.
		expect(
			taskStandings(ports.store.standings(), task.id).map(
				(one) => `${one.kind} ${one.marks}`,
			),
		).toEqual([
			expect.stringMatching(/^ci_failing /u),
			expect.stringMatching(/^review_comments /u),
			// The review's verdict is its own event (changes requested).
			`changes_requested ${PR}`,
		]);
		const byAgent = await viaSocket(
			service,
			["status", worker.id.slice(0, 4)],
			undefined,
		);
		expect(byAgent.data).toMatchObject({
			subject: "agent",
			agent: { id: worker.id },
			task: { id: task.id, title: "設定画面のレビュー対応" },
			workspace: { issue: null },
		});
		expect(byAgent.message).toContain(
			`task: %${String(task.id)}「設定画面のレビュー対応」`,
		);
		await expect(
			viaSocket(service, ["status", "acme/app#404"], undefined),
		).rejects.toThrow(
			/は acme\/app#404 を読んでいません: 登録した Projects をまだ読んでいません。.*GitHub polling:/u,
		);
		await expect(
			viaSocket(service, ["status", "%99"], undefined),
		).rejects.toThrow(/%99 はありません/u);
	});

	it("lists what needs action on the board, and counts my items in status", async () => {
		const { service, ports } = orchestrated();
		const empty = await viaSocket(service, ["board"], undefined);
		expect(empty.data).toMatchObject({ needsAction: [] });
		expect(empty.message).toContain("needs action (0):");
		ports.github = {
			state: "active",
			assigned: 5,
			boards: [{ ref: "acme/7", title: "Team" }, { ref: "me/2" }],
		};
		const status = await viaSocket(
			service,
			["orchestrator", "status"],
			undefined,
		);
		expect(status.message).toContain("GitHub polling: active");
		expect(status.message).toContain(
			"GitHub polling: active, Projects で自分に割り当てられた開いている項目 5 件, Projects acme/7 me/2",
		);
		// No Project registered: said plainly, never as a fault.
		ports.github = { state: "active", assigned: 0, boards: [] };
		const none = await viaSocket(
			service,
			["orchestrator", "status"],
			undefined,
		);
		expect(none.message).toContain(
			"GitHub polling: active, 自分への割り当てなし: Project の登録なし (タスクがリンクするカードは読みます)",
		);
		ports.github = {
			state: "active",
			boards: [{ ref: "acme/7" }],
			reading: "searching the open items assigned to me, page 2",
			lastAt: Date.UTC(2026, 10, 5, 3, 0, 0),
			lastOutcome: "failed",
			nextAt: Date.UTC(2026, 10, 5, 3, 3, 0),
			problem: "Project acme/7: Resource protected by SAML enforcement.",
			problemAt: Date.UTC(2026, 10, 5, 3, 0, 0),
		};
		const failing = await viaSocket(
			service,
			["orchestrator", "status"],
			undefined,
		);
		expect(failing.message).toContain(
			"GitHub polling: active, 対象はまだ分かっていません: searching the open items assigned to me, page 2, Projects acme/7, last GraphQL poll 2026-11-05T03:00:00.000Z (failed: Project acme/7: Resource protected by SAML enforcement.), next poll 2026-11-05T03:03:00.000Z, last error (since 2026-11-05T03:00:00.000Z): Project acme/7: Resource protected by SAML enforcement.",
		);
		// A request out, or the next right after it: never a next poll before the last.
		ports.github = {
			state: "active",
			boards: [{ ref: "acme/7" }],
			lastAt: Date.UTC(2026, 10, 5, 3, 0, 0),
			lastOutcome: "in_flight",
			nextAt: Date.UTC(2026, 10, 5, 2, 59, 0),
		};
		const out = await viaSocket(service, ["orchestrator", "status"], undefined);
		expect(out.message).toContain(
			"last GraphQL poll 2026-11-05T03:00:00.000Z (in flight), next poll right after this one",
		);
	});

	it("pauses events: an answer and a request go while paused; a script's line is kept and said once on resume (no queue)", async () => {
		const { service, ports } = orchestrated();
		ports.delivered = [];
		await viaSocket(service, ["orchestrator", "pause"], undefined);
		ports.service.newTask({ title: "仕事" });
		ports.service.raise({
			origin: "leader",
			kind: "question",
			recommendation: { text: "推奨どおり", reversible: true },
			taskId: 1,
			title: "one",
			markdown: "x",
		});
		// Shown at the next pass (no raiser to wait for).
		ports.service.observe();
		await ports.service.answer(1, "a");
		// The answer, once: the main leader carries it, so no copy besides;
		// after the words, as DevHub's, what it does with them (#321). The
		// leader's memory is empty: nothing goes with it (#329).
		expect(ports.delivered.map(([, text]) => text)).toEqual([
			`!1 「a」\n${answerAbout({ id: 1, title: "仕事" }, 1, "one")}`,
			answeredNext(1),
		]);
		ports.delivered = [];
		ports.service.request("b");
		expect(ports.delivered.map(([, text]) => text)).toEqual([
			expect.stringMatching(/^%2 マスターからの依頼 .*\nb$/u),
		]);
		ports.delivered = [];
		expect(ports.service.emit("custom.deploy", "staging").fate).toBe("kept");
		expect(ports.service.emit("custom.build", "done").fate).toBe("kept");
		expect(ports.delivered).toEqual([]);
		expect(ports.service.wire()).toMatchObject({ paused: true });
		// Kept as rows of the ledger, not dispatched: nothing in the log yet.
		expect(ports.service.eventLog(2).map((one) => one.type)).not.toContain(
			"custom.deploy",
		);
		const resumed = await viaSocket(
			service,
			["orchestrator", "resume"],
			undefined,
		);
		expect(resumed.data).toEqual({ paused: false, mode: "full" });
		// Each said once, on the turn-on, and never again.
		const said = () =>
			ports.delivered
				.map(([, text]) => text)
				.join("\n")
				.match(/\[custom\.(deploy|build)\][^\n]*/gu);
		expect(said()).toEqual([
			"[custom.deploy] — スクリプトか別のツールが送った知らせ (custom.deploy): staging",
			"[custom.build] — スクリプトか別のツールが送った知らせ (custom.build): done",
		]);
		ports.service.observe();
		expect(said()).toHaveLength(2);
	});

	it("lists recent events with what came of them, as lines or as data", async () => {
		const { service, ports } = orchestrated();
		ports.service.newTask({ title: "仕事" });
		ports.service.raise({
			origin: "leader",
			kind: "question",
			recommendation: { text: "推奨どおり", reversible: true },
			taskId: 1,
			title: "決めて",
			markdown: "A?",
		});
		// Shown at the next pass (no raiser to wait for).
		ports.service.observe();
		await ports.service.answer(1, "A");
		ports.service.emit("custom.deploy", "staging");
		const listed = await viaSocket(
			service,
			["orchestrator", "events", "--last", "5"],
			coordinator,
		);
		expect(listed.message).toMatch(
			/delivered +\[person.answered\] %1「仕事」 !1「決めて」/u,
		);
		expect(listed.message).toMatch(/\[custom\.deploy\] — .*: staging/u);
		expect(
			(
				await viaSocket(
					service,
					["orchestrator", "events", "--last", "1"],
					coordinator,
				)
			).message,
		).not.toContain("[init]");
		const parsed = parseTellArguments(["orchestrator", "events", "--json"]);
		expect(parsed).toMatchObject({
			kind: "tell",
			json: true,
			command: { verb: "orchestrator-events", last: 20 },
		});
		const data = (
			await viaSocket(service, ["orchestrator", "events"], coordinator)
		).data as { events: { type: string; fate: string; event: unknown }[] };
		// Full sends each at once: nothing waits for a batch.
		expect(data.events.map((one) => [one.type, one.fate])).toEqual([
			["devhub.init", "delivered"],
			["person.answered", "delivered"],
			["custom.deploy", "delivered"],
		]);
		expect(
			data.events.find((one) => one.type === "person.answered")?.event,
		).toMatchObject({
			type: "person.answered",
			escalationId: 1,
		});
		expect(
			parseTellArguments(["orchestrator", "events", "--last", "0"]),
		).toMatchObject({ kind: "invalid" });
	});

	it("emits custom events: at once while on, kept while off and said once on; a filtered type is refused", async () => {
		const { service, ports } = orchestrated();
		// The router at rest: each turn it carries is over at the next
		// reading (one turn per subject, and these share one).
		for (const space of ports.spaces)
			for (const one of space.agents)
				if (one.id === "bbbb2222-0000")
					(one as { status: string }).status = "idle";
		ports.delivered = [];
		const emit = (type: string, text: string) =>
			viaSocket(
				service,
				["orchestrator", "emit", "--type", type, "--text", text],
				undefined,
			);
		const line =
			"[custom.deploy] — スクリプトか別のツールが送った知らせ (custom.deploy): staging OK";
		await viaSocket(service, ["orchestrator", "pause"], undefined);
		const kept = await emit("custom.deploy", "staging OK");
		expect(kept.message).toContain(line);
		expect(kept.message).toMatch(/保留 \(off\)/u);
		expect(kept.data).toMatchObject({ fate: "kept", type: "custom.deploy" });
		// The same type and text fold into one row.
		await emit("custom.deploy", "staging OK");
		expect(ports.delivered).toEqual([]);
		expect(
			ports.store
				.standings()
				.filter((row) => row.kind === "emitted")
				.map((row) => row.marks),
		).toEqual(["custom.deploy staging OK"]);
		await viaSocket(service, ["orchestrator", "resume"], undefined);
		expect(ports.delivered.map(([, text]) => text)).toEqual([line]);
		// Said once: the row is gone, and a later pass says nothing more.
		ports.service.observe();
		expect(ports.delivered).toHaveLength(1);
		expect(
			ports.store.standings().filter((row) => row.kind === "emitted"),
		).toEqual([]);
		// On, it goes at once.
		const delivered = await emit("custom.deploy", "staging OK");
		expect(delivered.data).toMatchObject({ fate: "delivered" });
		expect(delivered.message).toMatch(/-- delivered$/u);
		expect(ports.delivered).toHaveLength(2);
		// The same again is a new line too, not folded into the one just
		// said: it goes once the router's turn on that one is over.
		ports.service.observe();
		expect((await emit("custom.deploy", "staging OK")).data).toMatchObject({
			fate: "delivered",
		});
		expect(ports.delivered).toHaveLength(3);
		// Its turn over at the next reading: said, the row gone.
		ports.service.observe();
		// A type [orchestrator] events filters out is refused: a non-zero exit
		// with the reason, and nothing is sent or kept, on or off.
		ports.events = ["custom.*", "!custom.noise"];
		await expect(emit("custom.noise", "x")).rejects.toThrow(
			/custom\.noise は \[orchestrator\] events で外されていて/u,
		);
		await viaSocket(service, ["orchestrator", "pause"], undefined);
		await expect(emit("custom.noise", "x")).rejects.toThrow(
			/何も送らず取っておいてもいません/u,
		);
		expect(
			ports.store.standings().filter((row) => row.kind === "emitted"),
		).toEqual([]);
		expect(ports.delivered).toHaveLength(3);
		for (const bad of [
			["orchestrator", "emit", "--type", "deploy", "--text", "x"],
			["orchestrator", "emit", "--type", "custom.Deploy", "--text", "x"],
			["orchestrator", "emit", "--type", "custom.deploy"],
		])
			expect(parseTellArguments(bad)).toMatchObject({ kind: "invalid" });
		expect(
			parseTellArguments([
				"orchestrator",
				"emit",
				"--type",
				"custom.x",
				"--text",
				"-",
			]),
		).toMatchObject({ command: { verb: "orchestrator-emit", text: "-" } });
	});

	it("lists the person's timers; set and clear are gone", async () => {
		const { service } = orchestrated();
		expect(
			(await viaSocket(service, ["orchestrator", "timer", "list"], undefined))
				.message,
		).toMatch(/^タイマーはありません/u);
		for (const args of [
			["orchestrator", "timer", "set", "sweep", "30m"],
			["orchestrator", "timer", "clear", "sweep"],
		])
			expect(parseTellArguments(args)).toMatchObject({
				kind: "invalid",
				message: expect.stringMatching(
					/はなくなりました。リーダーは自分のタイマーを作りません/u,
				),
			});
	});

	it("focuses the Orchestrator screen only on 'focus orchestrator'", async () => {
		const { service, ports } = orchestrated();
		await viaSocket(service, ["board"], undefined);
		await viaSocket(service, ["orchestrator", "status"], undefined);
		expect(ports.focusedOrchestrator).toBe(false);
		await viaSocket(service, ["focus", "orchestrator"], undefined);
		expect(ports.focusedOrchestrator).toBe(true);
	});
});

describe("devhub: links from the command line", () => {
	function orchestrated() {
		const world = setup();
		world.conversation.pending = [];
		world.ports.service.assign("bbbb2222-0000");
		return world;
	}

	it("prints the canonical link to each kind of place, checked", async () => {
		const { service, ports } = orchestrated();
		ports.service.newTask({ title: "t" });
		await viaSocket(
			service,
			["escalation", "new", "--task", "1", "--title", "t", "--body", BRIEF],
			undefined,
		);
		const link = async (...argv: string[]) =>
			(await viaSocket(service, ["link", ...argv], coordinator)).message;
		expect(await link("agent", "Claude 1")).toBe("devhub:agent/aaaa1111-0000");
		expect(await link("agent", "aaaa")).toBe("devhub:agent/aaaa1111-0000");
		expect(await link("workspace", "app")).toBe("devhub:workspace/w1");
		expect(await link("file", "/src/app/src/main.ts:12:3")).toBe(
			"devhub:file/src/app/src/main.ts:12:3",
		);
		expect(await link("escalation", "#1")).toBe("devhub:escalation/1");
		expect(await link("task", "1")).toBe("devhub:task/1");
		expect(await link("orchestrator")).toBe("devhub:orchestrator");
		expect(await link("session", "sess-1234")).toBe("devhub:session/sess-1234");
		await expect(link("agent", "nobody")).rejects.toThrow(
			/というエージェントはいません/u,
		);
		await expect(link("escalation", "9")).rejects.toThrow(/!9 はありません/u);
		await expect(link("file", "/etc/hosts")).rejects.toThrow(
			/\/etc\/hosts を含む開いているワークスペースはありません/u,
		);
		await expect(link("file", "/src/app/src/gone.ts")).rejects.toThrow(
			/ファイル .* はありません/u,
		);
		await expect(link("file", "/src/app/src")).rejects.toThrow(
			/はフォルダです。devhub:file リンクにはファイルを渡してください/u,
		);
		await expect(link("session", "other")).rejects.toThrow(
			/を動かしているエージェントはいません/u,
		);
		expect(parseTellArguments(["link", "robot", "x"])).toMatchObject({
			kind: "invalid",
			message: expect.stringMatching(/agent, workspace, file/u),
		});
	});

	it("checks an escalation's devhub: links, in --link and in the body, and stores them canonically", async () => {
		const { service, ports } = orchestrated();
		ports.service.newTask({ title: "t" });
		ports.service.newTask({ title: "u" });
		const made = await viaSocket(
			service,
			[
				"escalation",
				"new",
				"--task",
				"1",
				"--title",
				"t",
				"--body",
				`${BRIEF}\nSee [the file](devhub:file/src/app/src/main.ts:4).`,
				"--link",
				"devhub:agent/aaaa",
				"--link",
				"https://github.com/acme/app/pull/7",
			],
			undefined,
		);
		expect(made.data).toMatchObject({
			links: [
				"devhub:agent/aaaa1111-0000",
				"https://github.com/acme/app/pull/7",
			],
		});
		await viaSocket(
			service,
			[
				"escalation",
				"new",
				"--task",
				"2",
				"--title",
				"follow-up",
				"--body",
				BRIEF,
				"--link",
				"devhub:workspace/app",
			],
			undefined,
		);
		expect(ports.service.escalations()[1]!.links).toContain(
			"devhub:workspace/w1",
		);
		const refused = (argv: string[]) =>
			viaSocket(
				service,
				[
					"escalation",
					"new",
					"--task",
					"1",
					"--title",
					"x",
					"--body",
					BRIEF,
					...argv,
				],
				undefined,
			);
		// An invalid scheme: the valid forms are listed.
		await expect(refused(["--link", "devhub:robot/1"])).rejects.toThrow(
			/は正しい devhub: リンクではありません[\s\S]*devhub:agent\/[\s\S]*devhub:orchestrator/u,
		);
		// Nothing was raised by a refusal.
		expect(ports.service.escalations()).toHaveLength(2);
		// A target that is not open: never a refusal of the whole
		// escalation. A --link is left out, a body's link is said; each is a
		// pre-check the screening reads too.
		const dead = await refused(["--link", "devhub:agent/ffff9999"]);
		expect(dead.message).toMatch(
			/次の点に気づきました[\s\S]*--link devhub:agent\/ffff9999 は行き先がない \(.*というエージェントはいません.*\) ので、リンクから外しました/u,
		);
		const raised = ports.service.escalations().at(-1)!;
		expect(raised.links).not.toContain("devhub:agent/ffff9999");
		expect(raised.checks).toEqual([
			expect.stringMatching(/devhub:agent\/ffff9999/u),
		]);
		ports.service.withdraw(raised.id, "リンクを直す");
		const inBody = await viaSocket(
			service,
			[
				"escalation",
				"new",
				"--task",
				"1",
				"--title",
				"x",
				"--body",
				`${BRIEF}\n[gone](devhub:escalation/42)`,
			],
			undefined,
		);
		expect(inBody.message).toMatch(
			/本文のリンク devhub:escalation\/42 は行き先がありません/u,
		);
	});
});

describe("devhub --tell usage", () => {
	it("answers the readout as text and JSON, and reads nothing else", async () => {
		const { ports, service, advance } = setup();
		const resetsAt = 5 * 3_600_000;
		advance(60_000);
		ports.usageReport = {
			clis: [
				{
					cli: "claude",
					read: { at: 0, by: "reader" },
					windows: [
						{
							window: "5-hour",
							durationMinutes: 300,
							usedPercent: 16,
							resetsAt,
							seenAt: 0,
						},
					],
				},
				{
					cli: "codex",
					note: "no_plan_limits",
					read: { at: 30_000, by: "reader" },
				},
			],
		};
		const answer = await viaSocket(service, ["usage", "--json"], coordinator);
		expect(ports.calls).toEqual(["usage"]);
		expect(answer.message.split("\n")).toHaveLength(2);
		expect(answer.message).toMatch(/^claude: 5-hour 16% resets /u);
		expect(answer.data).toMatchObject({
			schema: 1,
			clis: [
				{
					cli: "claude",
					plan: "limits",
					ageSeconds: 60,
					windows: [{ window: "5-hour", usedPercent: 16, ageSeconds: 60 }],
				},
				{ cli: "codex", plan: "no_plan_limits", windows: [], problem: null },
			],
		});
	});
});

describe("devhub --tell usage --by", () => {
	it("asks for the range it names, and answers the table and the report", async () => {
		const { ports, service, advance } = setup();
		advance(10 * 3_600_000);
		const answer = await viaSocket(
			service,
			["usage", "--by", "model", "--since", "3h", "--cache", "weighted"],
			coordinator,
		);
		expect(ports.tokenQueries).toEqual([
			{ range: "custom", by: "model", from: 7 * 3_600_000 },
		]);
		expect(answer.message).toMatch(/est\. cost/u);
		expect(answer.data).toMatchObject({ schema: 1, cache: "weighted" });
		await viaSocket(service, ["usage", "--by", "task"], coordinator);
		expect(ports.tokenQueries[1]).toEqual({ range: "window5h", by: "task" });
		// The limits are still what `usage` alone says.
		await viaSocket(service, ["usage"], coordinator);
		expect(ports.tokenQueries).toHaveLength(2);
	});
});

describe("the orchestrator's workspace, by name", () => {
	const withOrchestrator = (ports: FakePorts) => {
		ports.spaces = [
			...ports.spaces,
			workspace({
				id: "orch-ws",
				name: "Orchestrator",
				root: "/Users/me/orchestrator",
				orchestrator: true,
				selected: false,
				agents: [],
			}),
		];
	};

	it('is addressed as "orchestrator" by workspaces, workspace show and agent new', async () => {
		const { service, ports } = setup();
		withOrchestrator(ports);
		const listed = await service.run({ verb: "workspace-list" }, undefined);
		expect(listed.message).toContain(
			"orch-ws  Orchestrator  /Users/me/orchestrator",
		);
		expect(listed.data).toMatchObject({
			workspaces: [{}, {}, { id: "orch-ws", orchestrator: true }],
		});
		const status = await viaSocket(
			service,
			["workspace", "show", "orchestrator"],
			undefined,
		);
		expect(status.message).toMatch(/^Orchestrator \(orch-ws\)/u);
		const created = await viaSocket(
			service,
			[
				"agent",
				"new",
				"--workspace",
				"orchestrator",
				"--profile",
				"codex",
				"--unmanaged",
			],
			coordinator,
		);
		expect(ports.calls).toContain("create orch-ws codex gui");
		expect(created.data).toMatchObject({ workspaceId: "orch-ws" });
	});

	it("refuses to close it, as it refuses Scratch", async () => {
		const { service, ports } = setup();
		withOrchestrator(ports);
		await expect(
			viaSocket(service, ["workspace", "close", "orchestrator"], undefined),
		).rejects.toThrow(/orchestrator's workspace cannot be closed/u);
		expect(ports.calls.some((call) => call.startsWith("close"))).toBe(false);
	});
});

describe("resuming the agent that did a task's work", () => {
	const ISSUE = "https://github.com/acme/app/issues/128";
	const live = {
		agentId: "dddd4444-0000",
		name: "128 login fix",
		named: true,
		profileId: "claude",
		kind: "claude",
		presentation: "gui" as const,
		machine: "local",
		folder: "/src/app_128",
		branch: "128-fix",
		session: "c1aa-0001",
	};

	/** Task 1, linked to the Issue, its agent stopped on a session. */
	function worked(ports: FakePorts) {
		const task = ports.service.newTask({
			title: "ログイン修正",
			issue: ISSUE,
		});
		ports.service.bindTask(task.id, [live.agentId], "primary");
		observeAll(ports.service, [live]);
		observeAll(ports.service, []);
		return task;
	}

	it("refuses the retired memo, saying where its job went", () => {
		for (const argv of [
			["task", "edit", "1", "--memo", "x"],
			["task", "edit", "1", "--clear-memo"],
			["task", "new", "--title", "A", "--memo", "x"],
			["memo", "set", "x", "y"],
		])
			expect(parseTellArguments(argv)).toMatchObject({
				kind: "invalid",
				message: expect.stringMatching(
					/memo はなくなりました \(タスクにメモはありません\)/u,
				),
			});
	});

	it("resumes a task's agent on its latest session, in its folder, with the prompt", async () => {
		const { service, ports } = setup();
		worked(ports);
		ports.paths.set("/src/app_128", "directory");
		ports.pastIn.set("here /src/app_128 claude", [
			{ ...PAST.claude![0]!, cwd: "/src/app_128" },
		]);
		const answer = await viaSocket(
			service,
			["--json", "agent", "resume", "%1", "--prompt", "指摘に対応して"],
			self,
		);
		expect(ports.calls).toContain(
			"resume-in local:/src/app_128 claude c1aa-0001",
		);
		expect(answer.data).toMatchObject({
			agentId: "resumed-agent",
			task: 1,
			was: "dddd4444-0000",
		});
		const [to, text] = ports.queued.at(-1)!;
		expect(to).toBe("resumed-agent");
		expect(text).toBe("指摘に対応して");
		// The resumed agent is bound to the task again.
		expect(ports.service.task(1)!.agents.map((one) => one.agentId)).toContain(
			"resumed-agent",
		);
	});

	// statiolake/project-items#336: a task waiting on a gate is resumed
	// all the same; its wait is said with the answer, never a refusal.
	it("resumes the agent of a task that waits on a gate, saying what it waits on", async () => {
		const { service, ports } = setup();
		worked(ports);
		ports.service.newGate({
			conditions: [{ kind: "external", what: "Bob の返事" }],
			by: { kind: "party", name: "Bob" },
			before: ["t1"],
			expectMs: 86_400_000,
		});
		expect(
			(await viaSocket(service, ["task", "show", "1"], self)).message,
		).toContain("plan: gate=1 external 'Bob の返事' 待ち");
		ports.paths.set("/src/app_128", "directory");
		ports.pastIn.set("here /src/app_128 claude", [
			{ ...PAST.claude![0]!, cwd: "/src/app_128" },
		]);
		const answer = await viaSocket(service, ["agent", "resume", "%1"], self);
		expect(ports.calls).toContain(
			"resume-in local:/src/app_128 claude c1aa-0001",
		);
		expect(answer.message).toMatch(
			/%1 は計画の中で gate=1 external 'Bob の返事' を待っています/u,
		);
	});

	it("hands a waiting task's resume with a prompt to run_background, and carries it out", async () => {
		const { service, ports } = setup();
		worked(ports);
		ports.service.newGate({
			conditions: [{ kind: "external", what: "Bob の返事" }],
			by: { kind: "party", name: "Bob" },
			before: ["t1"],
			expectMs: 86_400_000,
		});
		ports.paths.set("/src/app_128", "directory");
		ports.pastIn.set("here /src/app_128 claude", [
			{ ...PAST.claude![0]!, cwd: "/src/app_128" },
		]);
		const accepted: StartCommand[] = [];
		(ports.orchestrator as { runBackground?: unknown }).runBackground = (
			_task: number,
			start: StartCommand,
		) => accepted.push(start);
		const held = await viaSocket(
			service,
			["agent", "resume", "%1", "--prompt", "指摘に対応して"],
			self,
		);
		expect(held.message).toMatch(
			/^開始しました: DevHub が %1 の agent resume を実行し/u,
		);
		expect(held.message).toContain(
			"%1 は計画の中で gate=1 external 'Bob の返事' を待っています",
		);
		await new TellService(ports).runStart(accepted[0]!);
		expect(ports.calls).toContain(
			"resume-in local:/src/app_128 claude c1aa-0001",
		);
	});

	it("sends the leader's words to another agent of a task (not its member) directly, never as the task's instruction", async () => {
		const { service, ports } = setup();
		ports.spaces = [
			workspace({
				agents: [
					agent({ id: "bbbb2222-0000", name: "orchestrator", status: "idle" }),
					agent({ id: "cccc3333-0000", name: "reviewer", status: "idle" }),
					agent({ status: "idle" }),
				],
			}),
		];
		const task = ports.service.newTask({ title: "二人" });
		ports.service.bindTask(task.id, ["cccc3333-0000"], "primary");
		// Bound last: the member %T names.
		ports.service.bindTask(task.id, ["aaaa1111-0000"], "primary");
		ports.service.assign("bbbb2222-0000");
		ports.conversations.set("cccc3333-0000", new FakeConversation());
		expect(
			ports.service.taskWire(ports.service.task(task.id)!).primaryAgentId,
		).toBe("aaaa1111-0000");
		const sent = await viaSocket(
			service,
			["agent", "send", "cccc", "--text", "ここを見て"],
			coordinator,
		);
		expect(sent.message).not.toMatch(
			/に渡しました。DevHub が次の入力の区切りで/u,
		);
		expect(ports.service.task(task.id)?.instruction).toBeUndefined();
	});

	it("gives the leader's words to a task's member as the task's instruction, sent by the loop even while it works", async () => {
		const { service, ports } = setup();
		ports.spaces = [
			workspace({
				agents: [
					agent({ id: "bbbb2222-0000", name: "orchestrator", status: "idle" }),
					agent({
						id: "cccc3333-0000",
						name: "C",
						status: "working",
						presentation: "gui",
						managed: true,
					}),
					agent({ status: "idle", managed: true }),
				],
			}),
		];
		const busy = ports.service.newTask({ title: "C" });
		ports.service.bindTask(busy.id, ["cccc3333-0000"], "primary");
		const idle = ports.service.newTask({ title: "止まっている" });
		ports.service.bindTask(idle.id, ["aaaa1111-0000"], "primary");
		ports.service.assign("bbbb2222-0000");
		for (const [who, words] of [
			["cccc", "次へ"],
			["aaaa", "続きをやって"],
		] as const) {
			const given = await viaSocket(
				service,
				["agent", "send", who, "--text", words],
				coordinator,
			);
			expect(given.message).toMatch(/^%\d+ のメンバー .* に渡しました/u);
			expect(given.message).not.toMatch(/queue/u);
		}
		// Both went: the working one's at its next input point.
		for (const words of ["次へ", "続きをやって"])
			expect(ports.delivered.some(([, text]) => text.includes(words))).toBe(
				true,
			);
	});

	it("refuses the leader's words to a terminal a task holds from before, saying why; the person's agent send types into it", async () => {
		const { service, ports } = setup();
		ports.spaces = [
			workspace({
				agents: [
					agent({ id: "bbbb2222-0000", name: "orchestrator", status: "idle" }),
					agent({ status: "idle", presentation: "tui" }),
				],
			}),
		];
		const task = ports.service.newTask({ title: "端末" });
		// Bound before a terminal was refused (the store kept it).
		ports.store.bind(
			task.id,
			[{ agentId: "aaaa1111-0000", name: "A" }],
			0,
			"primary",
		);
		ports.service.assign("bbbb2222-0000");
		await expect(
			viaSocket(
				service,
				["agent", "send", "aaaa", "--text", "続きをやって"],
				coordinator,
			),
		).rejects.toThrow(
			/^%\d+ のメンバーへの言葉は届けられません: .*リーダーからは何も送らず、.*何も変えていません。$/u,
		);
		expect(ports.queued).toEqual([]);
		expect(ports.service.task(task.id)?.instruction).toBeUndefined();
		const typed = await viaSocket(
			service,
			["agent", "send", "aaaa", "--text", "ここを見て"],
			undefined,
		);
		expect(typed.message).not.toMatch(
			/に渡しました。DevHub が次の入力の区切りで/u,
		);
		expect(ports.queued.map(([, text]) => text).join("\n")).toContain(
			"ここを見て",
		);
		// At once: the terminal's turn is interrupted for the person's words
		// (the owner's decision), never the task's instruction.
		expect(ports.interrupting).toEqual(["aaaa1111-0000"]);
		expect(typed.message).toBe("Claude 1 に送り、そのために番を中断しました。");
		expect(ports.service.task(task.id)?.instruction).toBeUndefined();
	});

	it("queues the person's agent send to a terminal no task holds, typed once it is idle", async () => {
		const { service, ports } = setup();
		ports.spaces = [
			workspace({
				agents: [agent({ status: "working", presentation: "tui" })],
			}),
		];
		const typed = await viaSocket(
			service,
			["agent", "send", "aaaa", "--text", "あとで見て"],
			undefined,
		);
		expect(ports.interrupting).toEqual([]);
		expect(typed.message).toBe(
			"Claude 1 宛てに並べました。エージェントが手すきになったら入力します。",
		);
	});

	it("keeps the leader's words for a member DevHub does not follow on the task, saying truthfully that they wait", async () => {
		const { service, ports } = setup();
		ports.spaces = [
			workspace({
				agents: [
					agent({ id: "bbbb2222-0000", name: "orchestrator", status: "idle" }),
					agent({ status: "idle", presentation: "gui" }),
				],
			}),
		];
		const task = ports.service.newTask({ title: "管理外" });
		ports.store.bind(
			task.id,
			[{ agentId: "aaaa1111-0000", name: "A" }],
			0,
			"primary",
		);
		ports.service.assign("bbbb2222-0000");
		// Its agent is open, but not managed (`followOf`): the member the
		// task names all the same.
		const wire = ports.service.taskWire(ports.service.task(task.id)!);
		expect(wire.primaryAgentId).toBe("aaaa1111-0000");
		const kept = await viaSocket(
			service,
			["agent", "send", "aaaa", "--text", "続きをやって"],
			coordinator,
		);
		expect(kept.message).toBe(
			`%${String(task.id)} への指示として取っておきました (まだ何も送っていません)。DevHub は Claude 1 を追っていません (管理下でないか、追えない種類です)。追えるようになるまで言葉はタスクで待ちます。`,
		);
		expect(kept.message).not.toMatch(/next input point|is stopped/u);
		expect(kept.data).toMatchObject({ task: task.id, reach: "unfollowed" });
		expect(ports.service.task(task.id)?.instruction).toEqual([
			expect.objectContaining({ text: "続きをやって" }),
		]);
		expect(ports.queued).toEqual([]);
		expect(ports.delivered.filter(([to]) => to === "aaaa1111-0000")).toEqual(
			[],
		);
	});

	it("refuses the leader's words to a task's member when this DevHub cannot give them as its instruction, sending nothing", async () => {
		const { service, ports } = setup();
		ports.spaces = [
			workspace({
				agents: [
					agent({ id: "bbbb2222-0000", name: "orchestrator", status: "idle" }),
					agent({ status: "idle", presentation: "tui" }),
				],
			}),
		];
		const task = ports.service.newTask({ title: "端末" });
		ports.store.bind(
			task.id,
			[{ agentId: "aaaa1111-0000", name: "A" }],
			0,
			"primary",
		);
		ports.service.assign("bbbb2222-0000");
		(ports.orchestrator as { instructMember?: unknown }).instructMember =
			undefined;
		await expect(
			viaSocket(
				service,
				["agent", "send", "aaaa", "--text", "続きをやって"],
				coordinator,
			),
		).rejects.toThrow(/^%\d+ のメンバー .*何も送っていません。$/u);
		expect(ports.queued).toEqual([]);
	});

	it("resumes a task whose card is in a blocked lane, and sends to its idle agent, as for any task", async () => {
		const { service, ports } = setup();
		worked(ports);
		ports.paths.set("/src/app_128", "directory");
		ports.pastIn.set("here /src/app_128 claude", [
			{ ...PAST.claude![0]!, cwd: "/src/app_128" },
		]);
		readBlocked(ports, ISSUE);
		expect(ports.service.taskWire(ports.service.task(1)!).cardsHold).toBe(
			"ブロック中",
		);
		const resumed = await viaSocket(service, ["agent", "resume", "%1"], self);
		expect(resumed.message).not.toMatch(/cannot start|^queued:/u);
		expect(ports.calls).toContain(
			"resume-in local:/src/app_128 claude c1aa-0001",
		);
	});

	it("hands a resume with a prompt to run_background whole; a resume with no prompt runs now (project-items#50)", async () => {
		const { service, ports } = setup();
		worked(ports);
		ports.paths.set("/src/app_128", "directory");
		ports.pastIn.set("here /src/app_128 claude", [
			{ ...PAST.claude![0]!, cwd: "/src/app_128" },
		]);
		const accepted: StartCommand[] = [];
		(ports.orchestrator as { runBackground?: unknown }).runBackground = (
			_task: number,
			start: StartCommand,
		) => accepted.push(start);
		const held = await viaSocket(
			service,
			["agent", "resume", "%1", "--prompt", "指摘に対応して"],
			self,
		);
		expect(held.message).toMatch(
			/^開始しました: DevHub が %1 の agent resume を実行し/u,
		);
		expect(accepted).toEqual([
			expect.objectContaining({
				verb: "agent-resume",
				command: expect.objectContaining({ prompt: "指摘に対応して" }),
			}),
		]);
		// Carried out: resumed, its prompt its first message.
		await new TellService(ports).runStart(accepted[0]!);
		expect(ports.calls).toContain(
			"resume-in local:/src/app_128 claude c1aa-0001",
		);
	});

	it("never holds the person's own resume with no prompt: opening is not a turn", async () => {
		const { service, ports } = setup();
		worked(ports);
		ports.paths.set("/src/app_128", "directory");
		ports.pastIn.set("here /src/app_128 claude", [
			{ ...PAST.claude![0]!, cwd: "/src/app_128" },
		]);
		ports.service.newTask({ title: "先" });
		ports.service.newTask({ title: "その次" });
		ports.service.setPriorityOrder([2, 3, 1]);
		ports.service.setMode("saving");
		(ports.orchestrator as { runBackground?: unknown }).runBackground = () => {
			throw new Error("the person's resume never goes through run_background");
		};
		const persons = await service.run(
			{ verb: "agent-resume", session: "%1", byPerson: true },
			undefined,
		);
		expect(persons.message).not.toMatch(/queued/u);
		expect(ports.calls).toContain(
			"resume-in local:/src/app_128 claude c1aa-0001",
		);
	});

	it("names the agent by its id or name too, and says when there is nothing to resume", async () => {
		const { service, ports } = setup();
		const task = ports.service.newTask({ title: "ログイン修正" });
		ports.service.bindTask(task.id, ["aaaa1111-0000"], "primary");
		observeAll(ports.service, [{ ...live, agentId: "aaaa1111-0000" }]);
		withAgent(ports, "aaaa1111-0000", {});
		// Open now: nothing to resume.
		const open = await viaSocket(service, ["agent", "resume", "%1"], self);
		expect(open.message).toMatch(/は起動中で、再開するものはない/u);
		// Its profile changes in place, by the switch; its model through a
		// stop and a resume (statiolake/project-items#316, #318).
		expect(open.message).toContain(
			"プロファイルを替えるには devhub --tell agent restart aaaa1111 --profile <プロファイル>",
		);
		expect(open.message).toContain(
			"モデルを替えるには devhub --tell agent stop aaaa1111 で止めてから、devhub --tell agent resume aaaa1111 --model <モデル> で再開する",
		);
		const other = setup();
		worked(other.ports);
		other.ports.paths.set("/src/app_128", "directory");
		// The session gone from the CLI: refused, with what to do instead.
		await expect(
			viaSocket(other.service, ["agent", "resume", "128 login fix"], self),
		).rejects.toThrow(
			/CLI にもうありません .*新しいエージェントを始めてください/su,
		);
		other.ports.service.newTask({ title: "空" });
		await expect(
			viaSocket(other.service, ["agent", "resume", "%2"], self),
		).rejects.toThrow(/%2 にはエージェントがいません。主担当を始めてください/u);
		expect(
			other.ports.calls.filter((call) => call.startsWith("resume")),
		).toEqual([]);
	});

	it("names which of a task's agents %T chose and why, the same for resume and send", async () => {
		const { service, ports } = setup();
		const task = ports.service.newTask({ title: "ログイン修正" });
		withAgent(ports, "aaaa1111-0000", {});
		withAgent(ports, "bbbb2222-0000", {});
		ports.service.bindTask(task.id, ["aaaa1111-0000"], "primary");
		ports.service.bindTask(task.id, ["bbbb2222-0000"], "secondary");
		// The primary member, whoever the latest escalation's contact is.
		ports.service.raise({
			origin: "leader",
			kind: "question",
			recommendation: { text: "r", reversible: true },
			taskId: task.id,
			title: "q",
			markdown: "## 決めてほしいこと\nq",
			agentId: "bbbb2222-0000",
		});
		const open = await viaSocket(service, ["agent", "resume", "%1"], self);
		expect(open.message).toMatch(
			/^agent=aaaa1111 \(.*\) は開いている: 主担当。タスクのほかのエージェント \(指定するなら id で\): agent=bbbb2222 \(.*\) \(agent resume <id> \/ agent send <id>\)。\n/u,
		);
		// agent send %T: the same one.
		const sent = await viaSocket(
			service,
			["--json", "agent", "send", "%1", "--text", "続けて"],
			self,
		);
		expect(sent.data).toMatchObject({ agentId: "aaaa1111-0000" });
	});

	it("binds a new agent to its task, and tells it the prompt", async () => {
		const { service, ports } = setup();
		ports.service.newTask({ title: "A" });
		const made = await viaSocket(
			service,
			[
				"agent",
				"new",
				"--workspace",
				"w1",
				"--profile",
				"claude",
				"--managed",
				"--task",
				"1",
				"--prompt",
				"始めて",
				"--primary",
			],
			self,
		);
		expect(made.message).toContain("%1 に付けました");
		expect(ports.queued.at(-1)![1]).toContain("始めて");
		const id = (made.data as { agentId: string }).agentId;
		expect(ports.service.taskOfAgent(id)?.id).toBe(1);
	});

	// --- the model of an agent (`model/agentModel.ts`) ---------------------

	it("starts a Claude agent on the model asked for, and says it", async () => {
		const { service, ports } = setup();
		const work = ports.service.newTask({ title: "W" });
		const made = await viaSocket(
			service,
			[
				"--json",
				"agent",
				"new",
				"--workspace",
				"w1",
				"--profile",
				"claude",
				"--managed",
				"--task",
				String(work.id),
				"--primary",
				"--model",
				"haiku",
			],
			self,
		);
		expect(ports.calls).toContain("create w1 claude gui model haiku");
		expect(made.message).toContain("(claude、GUI、モデル haiku)");
		expect(made.data).toMatchObject({ model: "haiku" });
		const task = ports.service.newTask({ title: "T", issue: ISSUE });
		const assigned = await viaSocket(
			service,
			[
				"issue",
				"assign",
				ISSUE,
				"--repo",
				"https://github.com/o/r",
				"--root",
				"--profile",
				"claude",
				"--action",
				"none",
				"--branch",
				"acme/app#128-work",
				"--name",
				"work",
				"--task",
				String(task.id),
				"--managed",
				"--model",
				"claude-sonnet-4-5",
				"--primary",
			],
			self,
		);
		expect(assigned.message).toContain("に取りかかります");
		expect(ports.calls.find((call) => call.startsWith("assign "))).toContain(
			'"model":"claude-sonnet-4-5"',
		);
	});

	it("refuses --model for a profile that is not Claude's, starting nothing", async () => {
		const { service, ports } = setup();
		for (const argv of [
			[
				"agent",
				"new",
				"--workspace",
				"w1",
				"--profile",
				"codex",
				"--managed",
				"--model",
				"sonnet",
			],
			[
				"issue",
				"assign",
				ISSUE,
				"--repo",
				"https://github.com/o/r",
				"--root",
				"--profile",
				"codex",
				"--action",
				"none",
				"--managed",
				"--model",
				"opus",
			],
		])
			await expect(viaSocket(service, argv, self)).rejects.toThrow(
				/--model は Claude のプロファイル用です。'codex' は codex を動かし/u,
			);
		await expect(
			viaSocket(
				service,
				[
					"issue",
					"assign",
					ISSUE,
					"--repo",
					"https://github.com/o/r",
					"--root",
					"--editor-only",
					"--model",
					"opus",
				],
				self,
			),
		).rejects.toThrow(/--model はエージェントについてのもので/u);
		expect(
			ports.calls.filter(
				(call) => call.startsWith("create") || call.startsWith("assign"),
			),
		).toEqual([]);
	});

	it("resumes on the model the session ran on, carried on rather than chosen, or the stronger one asked for, chosen", async () => {
		const { service, ports } = setup();
		worked(ports);
		ports.paths.set("/src/app_128", "directory");
		ports.pastIn.set("here /src/app_128 claude", [
			{ ...PAST.claude![0]!, cwd: "/src/app_128", model: "haiku" },
		]);
		// Without --model: main starts it on the session's own, carried on
		// rather than chosen (no `--model` provenance), and the answer says which.
		const kept = await viaSocket(
			service,
			["--json", "agent", "resume", "%1"],
			self,
		);
		expect(ports.calls).toContain(
			"resume-in local:/src/app_128 claude c1aa-0001 model haiku (carried on)",
		);
		expect(kept.data).toMatchObject({ model: "haiku" });
		// Escalated: --model wins over what it ran on.
		const other = setup();
		worked(other.ports);
		other.ports.paths.set("/src/app_128", "directory");
		other.ports.pastIn.set("here /src/app_128 claude", [
			{ ...PAST.claude![0]!, cwd: "/src/app_128", model: "haiku" },
		]);
		const stronger = await viaSocket(
			other.service,
			["--json", "agent", "resume", "%1", "--model", "opus"],
			self,
		);
		expect(other.ports.calls).toContain(
			"resume-in local:/src/app_128 claude c1aa-0001 model opus (chosen)",
		);
		expect(stronger.message).toContain("(claude、モデル opus)");
		// A Codex session cannot be given one.
		const codex = setup();
		codex.ports.past.set("codex", PAST["codex"]!);
		await expect(
			viaSocket(
				codex.service,
				[
					"agent",
					"resume",
					"x1dd-0001",
					"--workspace",
					"w1",
					"--model",
					"haiku",
				],
				self,
			),
		).rejects.toThrow(/--model は Claude のプロファイル用です。'codex'/u);
		expect(
			codex.ports.calls.filter((call) => call.startsWith("resume")),
		).toEqual([]);
	});

	it("resumes a session under the --profile it names on that profile's model, saying the one it ran on is not carried over", async () => {
		const { service, ports } = setup();
		ports.past.set("claude", [{ ...PAST.claude![0]!, model: "haiku" }]);
		ports.switchedModels.set("claude", "opus");
		const answer = await viaSocket(
			service,
			[
				"--json",
				"agent",
				"resume",
				"c1aa-0001",
				"--workspace",
				"w1",
				"--profile",
				"claude",
			],
			self,
		);
		expect(ports.calls).toContain(
			"resume w1 claude c1aa-0001 model opus (carried on)",
		);
		expect(answer.message).toContain(
			"セッションが動いていたモデル haiku は引き継がず、プロファイル claude のモデル opus で動きます。",
		);
		expect(answer.data).toMatchObject({ dropped: "haiku" });
		// Without --profile it goes on on the model it ran on.
		const kept = setup();
		kept.ports.past.set("claude", [{ ...PAST.claude![0]!, model: "haiku" }]);
		await viaSocket(
			kept.service,
			["agent", "resume", "c1aa-0001", "--workspace", "w1"],
			self,
		);
		expect(kept.ports.calls).toContain(
			"resume w1 claude c1aa-0001 model haiku (carried on)",
		);
	});

	it("resumes a stopped agent under another profile on that profile's model, never the one it ran on (statiolake/project-items#332)", async () => {
		const { service, ports } = setup();
		worked(ports);
		ports.paths.set("/src/app_128", "directory");
		ports.pastIn.set("here /src/app_128 claude", [
			{ ...PAST.claude![0]!, cwd: "/src/app_128", model: "haiku" },
		]);
		const profiles = ports.profiles.bind(ports);
		ports.profiles = () => [
			...profiles(),
			{
				id: "claude-work",
				name: "Claude (work)",
				kind: "claude",
				presentation: "gui",
			},
		];
		ports.switchedModels.set("claude-work", "sonnet");
		// agent stop, then agent restart --profile: the task's agent is
		// resumed under the profile, on its model, not the session's haiku.
		await viaSocket(
			service,
			["--json", "agent", "restart", "%1", "--profile", "claude-work"],
			self,
		);
		expect(ports.calls).toContain(
			"resume-in local:/src/app_128 claude-work c1aa-0001 model sonnet (carried on)",
		);
	});

	it("shows an agent's model, and whether it is the profile's, in agents and agent show", async () => {
		const { service, ports } = setup();
		withAgent(ports, "aaaa1111-0000", {
			model: "haiku",
			chosenModel: "haiku",
			profileModel: "opus",
		});
		const list = await viaSocket(service, ["agent", "list"], self);
		expect(list.message).toContain("model haiku");
		const status = await viaSocket(
			service,
			["--json", "agent", "show", "aaaa"],
			self,
		);
		expect(status.message).toContain(
			"\nmodel     haiku (開始時に --model で、プロファイルの opus に代えて選んだもの)",
		);
		expect(status.data).toMatchObject({
			model: "haiku",
			chosenModel: "haiku",
			profileModel: "opus",
		});
	});

	it("never says --model chose a model no start chose: DevHub's default on a profile that names none", async () => {
		const { service, ports } = setup();
		// [agents.claude] model = "opus" put it on the command line; the
		// profile names none and no --model was given.
		withAgent(ports, "aaaa1111-0000", { model: "opus" });
		const status = await viaSocket(service, ["agent", "show", "aaaa"], self);
		expect(status.message).not.toContain("chosen");
		expect(status.message).toContain(
			"\nmodel     opus (開始時の指定: 当時のプロファイル、DevHub の既定 (settings.toml の [agents]) か再開したセッションのもの。いまのプロファイルは なし、--model の指定なし)",
		);
	});
});

describe("a start with a task is never untasked, not for an instant", () => {
	/**
	 * The app as it is: the agent is in its workspace from its creation, and
	 * every step of a start (made managed, named, tagged) is a save that the
	 * orchestrator may read the invariant on — a poll, a timer, a store
	 * change landing in between.
	 */
	class LivePorts extends FakePorts {
		/** Born under management (a managed workspace, a restored session). */
		bornManaged = false;
		readonly fired: string[] = [];
		constructor() {
			super();
			// Every reading, as it is taken: an agent that needs action for
			// having no task, even once, is an onset.
			const observe = this.service.observe.bind(this.service);
			this.service.observe = () => {
				observe();
				for (const one of this.service.needsAction())
					if (one.kind === "agent" && !this.fired.includes(one.key))
						this.fired.push(one.key);
			};
		}
		#appear(id: string, managed: boolean, name = id) {
			this.spaces = this.spaces.map((space) =>
				space.id === "w1"
					? {
							...space,
							agents: [
								...space.agents.filter((one) => one.id !== id),
								agent({ id, name, status: "working", managed }),
							],
						}
					: space,
			);
			this.service.observe();
		}
		override async createAgent(
			workspaceId: string,
			profileId: string,
			model?: string,
			name?: string,
			context?: SessionContext,
		) {
			const id = await super.createAgent(
				workspaceId,
				profileId,
				model,
				name,
				context,
			);
			this.#appear(id, this.bornManaged, name);
			return id;
		}
		override async assignIssue(
			request: IssueAssignRequest,
			prepared?: unknown,
			context?: SessionContext,
		) {
			const assigned = await super.assignIssue(request, prepared, context);
			if (assigned.agentId !== undefined)
				this.#appear(assigned.agentId, request.managed === true);
			return assigned;
		}
		override async resumeSessionIn(
			folder: string,
			machine: string,
			profileId: string,
			session: TellPastSession,
			model?: StartModel,
			context?: SessionContext,
		) {
			const id = await super.resumeSessionIn(
				folder,
				machine,
				profileId,
				session,
				model,
				context,
			);
			// Its session was managed: the window restores that at once.
			this.#appear(id, true);
			return id;
		}
		override async manageAgent(agentId: string) {
			await super.manageAgent(agentId);
			this.service.observe();
		}
		override async renameAgent(agentId: string, name: string) {
			await super.renameAgent(agentId, name);
			this.service.observe();
		}
		override async setAgentMeta(
			agentId: string,
			key: string,
			value: string | undefined,
		) {
			await super.setAgentMeta(agentId, key, value);
			this.service.observe();
		}
	}

	function world() {
		const ports = new LivePorts();
		ports.conversations.get("aaaa1111-0000")!.pending = [];
		ports.service.assign("bbbb2222-0000");
		const service = new TellService(ports, {
			now: () => 0,
			sleep: () => Promise.resolve(),
		});
		const task = ports.service.newTask({ title: "ログイン修正" });
		return { ports, service, task };
	}

	it("(the detector sees a managed agent with no task)", async () => {
		const { ports } = world();
		await ports.manageAgent("aaaa1111-0000");
		expect(ports.fired).toEqual(["agent aaaa1111-0000"]);
	});

	const bound = (ports: LivePorts, task: number) =>
		ports.service.task(task)!.agents.map((one) => one.agentId);

	it("agent new --task, from the orchestrator's side, named and tagged", async () => {
		const { ports, service, task } = world();
		await viaSocket(
			service,
			[
				"agent",
				"new",
				"--workspace",
				"w1",
				"--profile",
				"claude",
				"--managed",
				"--name",
				"login",
				"--meta",
				"k=v",
				"--task",
				String(task.id),
				"--primary",
			],
			coordinator,
		);
		expect(bound(ports, task.id)).toEqual(["new-agent"]);
		expect(ports.fired).toEqual([]);
	});

	it("agent new --task says what the agent is for, as it is made: its task (the sim's F5: members started together had none)", async () => {
		const { ports, service, task } = world();
		await viaSocket(
			service,
			[
				"agent",
				"new",
				"--workspace",
				"w1",
				"--profile",
				"claude",
				"--managed",
				"--name",
				"login",
				"--task",
				String(task.id),
				"--primary",
			],
			coordinator,
		);
		expect(ports.contexts).toEqual([{ role: "worker", task: task.id }]);
	});

	it("never starts a second agent of the same name for a task (the sim's F2: two member-1 on one task)", async () => {
		const { ports, service, task } = world();
		const start = (name: string) =>
			viaSocket(
				service,
				[
					"agent",
					"new",
					"--workspace",
					"w1",
					"--profile",
					"claude",
					"--managed",
					"--name",
					name,
					"--task",
					String(task.id),
					"--primary",
				],
				coordinator,
			);
		await start("login");
		await expect(start("login")).rejects.toThrow(
			/にはもうエージェント “login” がいます \(new-agen、主担当、開いている: agent send new-agen で届きます\)/u,
		);
		expect(bound(ports, task.id)).toEqual(["new-agent"]);
		// Another role is another name.
		await start("review");
		expect(ports.contexts).toHaveLength(2);
	});

	it("agent new --task, born under management", async () => {
		const { ports, service, task } = world();
		ports.bornManaged = true;
		await viaSocket(
			service,
			[
				"agent",
				"new",
				"--workspace",
				"w1",
				"--profile",
				"claude",
				"--managed",
				"--name",
				"login",
				"--task",
				String(task.id),
				"--primary",
			],
			coordinator,
		);
		expect(bound(ports, task.id)).toEqual(["new-agent"]);
		expect(ports.fired).toEqual([]);
	});

	it("the person's own agent new --task --managed", async () => {
		const { ports, service, task } = world();
		await service.run(
			{
				verb: "agent-new",
				workspace: "w1",
				profile: "claude",
				managed: true,
				name: "login",
				task: task.id,
				role: "primary",
			},
			undefined,
		);
		expect(bound(ports, task.id)).toEqual(["new-agent"]);
		expect(ports.fired).toEqual([]);
	});

	it("issue assign --task", async () => {
		const { ports, service } = world();
		const task = ports.service.newTask({
			title: "Fix",
			issue: "https://github.com/o/r/issues/123",
		});
		await service.run(
			{
				verb: "issue-assign",
				url: "https://github.com/o/r/issues/123",
				repo: "https://github.com/o/r",
				branch: "123-fix",
				worktreeName: "r_123-fix",
				name: "123 fix",
				place: "worktree",
				editorOnly: false,
				profile: "claude",
				action: "issue_assignment",
				managed: true,
				meta: [{ key: "k", value: "v" }],
				task: task.id,
				role: "primary",
			},
			coordinator,
		);
		expect(bound(ports, task.id)).toEqual(["issue-agent"]);
		expect(ports.fired).toEqual([]);
	});

	it("agent resume %T", async () => {
		const { ports, service, task } = world();
		const was = {
			agentId: "dddd4444-0000",
			name: "128 login fix",
			named: true,
			profileId: "claude",
			kind: "claude",
			presentation: "gui" as const,
			machine: "local",
			folder: "/src/app_128",
			branch: "128-fix",
			session: "c1aa-0001",
		};
		ports.service.bindTask(task.id, [was.agentId], "primary");
		observeAll(ports.service, [was]);
		observeAll(ports.service, []);
		ports.paths.set("/src/app_128", "directory");
		ports.pastIn.set("here /src/app_128 claude", [
			{ ...PAST.claude![0]!, cwd: "/src/app_128" },
		]);
		await viaSocket(
			service,
			["agent", "resume", `%${String(task.id)}`],
			coordinator,
		);
		expect(bound(ports, task.id)).toContain("resumed-agent");
		expect(ports.fired).toEqual([]);
	});

	/** The session of a removed worktree `folder`, as its clone lists it. */
	const left = (
		folder: string,
		branch: string | undefined,
	): TellPastSession => ({
		...PAST.claude![0]!,
		cwd: folder,
		branch,
		resumableHere: false,
		worktree: {
			root: folder,
			...(branch === undefined ? {} : { branch }),
			present: false,
		},
	});

	/** A task's agent that ran in `folder` and left, its session listed by its clone. */
	function leftIn(folder: string, branch: string | undefined) {
		const built = world();
		const { ports, task } = built;
		const was = {
			agentId: "dddd4444-0000",
			name: "128 login fix",
			named: true,
			profileId: "claude",
			kind: "claude",
			presentation: "gui" as const,
			machine: "local",
			folder,
			...(branch === undefined ? {} : { branch }),
			session: "c1aa-0001",
		};
		ports.service.bindTask(task.id, [was.agentId], "primary");
		observeAll(ports.service, [was]);
		observeAll(ports.service, []);
		// The folder is gone, and a folder that is not there lists nothing:
		// its session is listed by the clone it was a worktree of (the open
		// workspace /src/app), as a removed worktree's.
		ports.past.set("claude", [left(folder, branch)]);
		return built;
	}
	const resumeTask = (built: ReturnType<typeof leftIn>) =>
		viaSocket(
			built.service,
			["agent", "resume", `%${String(built.task.id)}`],
			coordinator,
		);

	it("agent resume %T --profile goes on under that profile", async () => {
		const built = leftIn("/src/app_128", "128-fix");
		const base = built.ports.profiles();
		built.ports.profiles = () => [
			...base,
			{ ...base[0]!, id: "claude-b", name: "Claude B" },
		];
		built.ports.past.set("claude-b", [left("/src/app_128", "128-fix")]);
		const answer = await viaSocket(
			built.service,
			["agent", "resume", `%${String(built.task.id)}`, "--profile", "claude-b"],
			coordinator,
		);
		expect(JSON.stringify(answer)).toContain("claude-b");
		expect(built.ports.calls.join("\n")).toMatch(/claude-b c1aa-0001/);
	});

	it("agent resume %T --profile refuses an unknown profile by name", async () => {
		const built = leftIn("/src/app_128", "128-fix");
		await expect(
			viaSocket(
				built.service,
				["agent", "resume", `%${String(built.task.id)}`, "--profile", "nope"],
				coordinator,
			),
		).rejects.toThrow(/プロファイル 'nope' はありません/);
	});

	it("agent resume %T --profile refuses a profile of another CLI", async () => {
		const built = leftIn("/src/app_128", "128-fix");
		await expect(
			viaSocket(
				built.service,
				["agent", "resume", `%${String(built.task.id)}`, "--profile", "codex"],
				coordinator,
			),
		).rejects.toThrow(/セッションは別の CLI では続けられません/);
		expect(built.ports.calls.join("\n")).not.toMatch(/resume/);
	});

	it("says what is in the way of resuming a task's stopped agent from its record alone, as one typed answer the board and the resume share", () => {
		const agent = {
			name: "Claude 1",
			kind: "claude",
			session: "c1aa-0001",
			sessionGone: false,
			folderGone: undefined,
			folder: "/src/app_128",
			machine: "local",
			profileId: "claude",
		};
		const { ports, service } = leftIn("/src/app_128", "128-fix");
		const asked = ports.calls.length;
		const pathsAsked = ports.pathsAsked;
		// Nothing on record: nothing known in the way, whatever is on disk.
		expect(service.taskAgentObstacle(agent)).toBeUndefined();
		ports.paths.set("/src/app_128", "file");
		expect(service.taskAgentObstacle(agent)).toBeUndefined();
		// Its folder found a file (at its stop, or by a resume).
		expect(
			service.taskAgentObstacle({
				...agent,
				folderGone: { kind: "folder_file", folder: "/src/app_128/" },
			}),
		).toEqual({ kind: "folder_file", folder: "/src/app_128" });
		// Found gone with no clone to make it again.
		const noClone = {
			...agent,
			folder: "/elsewhere/proj_128",
			folderGone: {
				kind: "clone_unknown",
				folder: "/elsewhere/proj_128",
				clones: [],
			},
		} as const;
		expect(service.taskAgentObstacle(noClone)).toEqual({
			kind: "clone_unknown",
			folder: "/elsewhere/proj_128",
			clones: [],
		});
		// A record of another folder than the one it ran in says nothing.
		expect(
			service.taskAgentObstacle({ ...noClone, folder: "/src/app_128" }),
		).toBeUndefined();
		// The clone known now in memory counts: the workspace /src/app is open,
		// so a worktree of it found gone is made again from it.
		expect(
			service.taskAgentObstacle({
				...agent,
				folderGone: {
					kind: "clone_unknown",
					folder: "/src/app_128",
					clones: [],
				},
			}),
		).toBeUndefined();
		// A worktree DevHub removed is on its record, whatever it was named.
		ports.removed.set("/elsewhere/proj_128", "/src/elsewhere");
		expect(service.taskAgentObstacle(noClone)).toBeUndefined();
		ports.removed.delete("/elsewhere/proj_128");
		expect(
			service.taskAgentObstacle({ ...agent, profileId: "retired" }),
		).toEqual({ kind: "profile_gone", profile: "retired" });
		// Whether the CLI keeps the session is the record's too.
		ports.present.set("c1aa-0001", false);
		expect(service.taskAgentObstacle(agent)).toBeUndefined();
		expect(service.taskAgentObstacle({ ...agent, sessionGone: true })).toEqual({
			kind: "session_gone",
			cli: expect.any(String),
			folder: "/src/app_128",
		});
		expect(service.taskAgentObstacle({ ...agent, session: undefined })).toEqual(
			{ kind: "no_session", agent: "Claude 1" },
		);
		// A record from before DevHub kept where it ran.
		expect(
			service.taskAgentObstacle({
				...agent,
				folder: undefined,
				profileId: undefined,
			}),
		).toEqual({ kind: "place_unknown", agent: "Claude 1" });
		expect(service.taskAgentObstacle({ ...agent, kind: "cursor" })).toEqual({
			kind: "cli_unresumable",
			cli: "cursor",
		});
		// Neither the filesystem nor the CLI's store was asked.
		expect(ports.pathsAsked).toBe(pathsAsked);
		expect(ports.calls.slice(asked)).toEqual([]);
	});

	it("asks what a stopped task agent's folder is once, of the filesystem, for its record", async () => {
		const { ports, service } = leftIn("/src/app_128", "128-fix");
		// Gone, and its one clone (the open workspace /src/app) makes it again.
		expect(
			await service.folderObstacle("/src/app_128", "local"),
		).toBeUndefined();
		ports.paths.set("/src/app_128", "directory");
		expect(
			await service.folderObstacle("/src/app_128", "local"),
		).toBeUndefined();
		ports.paths.set("/src/app_128", "file");
		expect(await service.folderObstacle("/src/app_128/", "local")).toEqual({
			kind: "folder_file",
			folder: "/src/app_128",
		});
		expect(
			await service.folderObstacle("/elsewhere/proj_128", "local"),
		).toEqual({
			kind: "clone_unknown",
			folder: "/elsewhere/proj_128",
			clones: [],
		});
		ports.paths.set("/src/my", "directory");
		ports.paths.set("/src/my_app", "directory");
		expect(await service.folderObstacle("/src/my_app_128", "local")).toEqual({
			kind: "clone_unknown",
			folder: "/src/my_app_128",
			clones: ["/src/my", "/src/my_app"],
		});
	});

	it("carries a stopped agent with something in the way as not resumable, with what, on the board", () => {
		const { ports, task } = leftIn("/src/app_128", "128-fix");
		const member = () =>
			ports.service
				.taskWires()
				.find((one) => one.id === task.id)!
				.agents.find((one) => one.agentId === "dddd4444-0000")!;
		expect(member()).toMatchObject({ live: false, resumable: true });
		expect(member().obstacle).toBeUndefined();

		const obstacle = { kind: "profile_gone", profile: "retired" } as const;
		ports.service.setResumeObstacles(new Map([["dddd4444-0000", obstacle]]));
		expect(member()).toMatchObject({ resumable: false, obstacle });

		// Read again with nothing in the way: offered again.
		ports.service.setResumeObstacles(new Map());
		expect(member()).toMatchObject({ resumable: true });
		expect(member().obstacle).toBeUndefined();
	});

	it("refuses agent resume %T with the obstacle typed, the CLI's sentence its message", async () => {
		const refusal = async (built: ReturnType<typeof leftIn>) =>
			(await resumeTask(built).catch(
				(error: unknown) => error,
			)) as ResumeRefused;

		const noClone = await refusal(leftIn("/elsewhere/proj_128", "128-fix"));
		expect(noClone).toBeInstanceOf(ResumeRefused);
		expect(noClone.obstacle).toEqual({
			kind: "clone_unknown",
			folder: "/elsewhere/proj_128",
			clones: [],
		});
		expect(noClone.message).toMatch(/は local にもうなく/u);

		// Asked by the id, its CLI no longer keeps the session.
		const dropped = leftIn("/src/app_128", "128-fix");
		dropped.ports.present.set("c1aa-0001", false);
		const gone = await refusal(dropped);
		expect(gone).toBeInstanceOf(ResumeRefused);
		expect(gone.obstacle).toMatchObject({
			kind: "session_gone",
			folder: "/src/app_128",
		});
		expect(gone.message).toMatch(/CLI にもうありません/u);
		// The record says so now: the board's pill stops offering it.
		expect(
			dropped.ports.service
				.tasks()
				.flatMap((task) => task.agents)
				.find((one) => one.agentId === "dddd4444-0000")?.sessionGone,
		).toBe("c1aa-0001");
	});

	it("refuses agent resume %T of a record without its folder or profile with the obstacle typed, said in Japanese", async () => {
		// A record written before DevHub kept where its agent ran.
		const built = leftIn("/src/app_128", "128-fix");
		const base = built.ports.orchestrator;
		(built.ports as { orchestrator: TellPorts["orchestrator"] }).orchestrator =
			{
				...base,
				resumeTarget: (text) => {
					const found = base.resumeTarget?.(text);
					if (found === undefined) return undefined;
					const {
						folder: _folder,
						machine: _machine,
						profileId: _profile,
						...agent
					} = found.agent;
					return { ...found, agent };
				},
			};
		const refused = (await resumeTask(built).catch(
			(error: unknown) => error,
		)) as ResumeRefused;
		expect(refused).toBeInstanceOf(ResumeRefused);
		expect(refused.obstacle).toEqual({
			kind: "place_unknown",
			agent: "128 login fix",
		});
		expect(obstacleSaid(refused.obstacle)).toMatch(
			/記録されていないため、会話を続けられません/u,
		);
		expect(refused.message).toMatch(
			/はフォルダかプロファイルなしで記録された/u,
		);
	});

	it("agent resume %T goes on with a session no listing shows: the CLI is asked by its id (#317)", async () => {
		// Older than the newest a listing offers: no listing has it, and the
		// CLI still keeps it.
		const built = leftIn("/src/app_128", "128-fix");
		built.ports.past.set("claude", []);
		built.ports.present.set("c1aa-0001", true);
		await resumeTask(built);
		expect(built.ports.calls).toContain(
			"present local:/src/app_128 claude c1aa-0001",
		);
		expect(built.ports.calls).toContain("resume w1 claude c1aa-0001");
		expect(bound(built.ports, built.task.id)).toContain("resumed-agent");
	});

	it("agent resume %T tears down a broken row on the session first, then starts it afresh on the id", async () => {
		const built = leftIn("/src/app_128", "128-fix");
		built.ports.past.set("claude", [
			{ ...left("/src/app_128", "128-fix"), liveAgentId: "eeee5555-0000" },
		]);
		built.ports.spaces = built.ports.spaces.map((space, at) =>
			at === 0
				? {
						...space,
						agents: [
							...space.agents,
							agent({
								id: "eeee5555-0000",
								name: "128 login fix",
								failure: { code: "conversation_stopped", detail: undefined },
							}),
						],
					}
				: space,
		);
		await resumeTask(built);
		const stop = built.ports.calls.indexOf("stop eeee5555-0000");
		const resume = built.ports.calls.indexOf("resume w1 claude c1aa-0001");
		expect(stop).toBeGreaterThanOrEqual(0);
		expect(resume).toBeGreaterThan(stop);
	});

	it("agent resume %T leaves a well row on the session alone, and says it is open", async () => {
		const built = leftIn("/src/app_128", "128-fix");
		built.ports.past.set("claude", [
			{ ...left("/src/app_128", "128-fix"), liveAgentId: "eeee5555-0000" },
		]);
		built.ports.spaces = built.ports.spaces.map((space, at) =>
			at === 0
				? {
						...space,
						agents: [
							...space.agents,
							agent({ id: "eeee5555-0000", name: "128 login fix" }),
						],
					}
				: space,
		);
		const answer = await resumeTask(built);
		expect(JSON.stringify(answer)).toContain("alreadyRunning");
		expect(built.ports.calls.join("\n")).not.toMatch(/^stop |^resume /mu);
	});

	it("agent resume %T checks the worktree out again when its folder is gone", async () => {
		// /src/app is an open workspace's repository: the worktree comes from it.
		const built = leftIn("/src/app_128", "128-fix");
		await resumeTask(built);
		// Asked of the clone's open workspace, as its removed worktree's.
		expect(built.ports.calls).toContain("resume w1 claude c1aa-0001");
		expect(built.ports.resumed.at(-1)?.worktree).toEqual({
			root: "/src/app_128",
			branch: "128-fix",
			present: false,
		});
		expect(
			built.ports.calls.some((call) => call.startsWith("sessions-in")),
		).toBe(false);
		expect(bound(built.ports, built.task.id)).toContain("resumed-agent");
	});

	it("agent resume %T makes a worktree whose branch is gone again: the branch is the record's, cut again where it is gone", async () => {
		// The task's record says 128-fix, which may be gone; the session's own
		// last line says main. The worktree is made again on 128-fix
		// (`resumeFolder` cuts it from the default branch when it is gone),
		// never resumed in the clone's main checkout.
		const built = leftIn("/src/app_128", "128-fix");
		built.ports.past.set("claude", [left("/src/app_128", "main")]);
		expect(
			built.service.taskAgentObstacle({
				name: "Claude 1",
				kind: "claude",
				session: "c1aa-0001",
				sessionGone: false,
				folderGone: undefined,
				folder: "/src/app_128",
				machine: "local",
				profileId: "claude",
			}),
		).toBeUndefined();
		await resumeTask(built);
		expect(built.ports.calls).toContain("resume w1 claude c1aa-0001");
		expect(built.ports.resumed.at(-1)?.worktree).toEqual({
			root: "/src/app_128",
			branch: "128-fix",
			present: false,
		});
	});

	it("agent resume %T makes a worktree whose session recorded no branch again", async () => {
		const built = leftIn("/src/app_128", undefined);
		await resumeTask(built);
		expect(built.ports.calls).toContain("resume w1 claude c1aa-0001");
		expect(built.ports.resumed.at(-1)?.worktree).toEqual({
			root: "/src/app_128",
			present: false,
		});
	});

	it("agent resume %T makes the worktree again on the branch the task's record names, not the one the CLI last wrote", async () => {
		const built = leftIn("/src/app_128", "128-fix");
		built.ports.past.set("claude", [left("/src/app_128", "main")]);
		await resumeTask(built);
		expect(built.ports.resumed.at(-1)?.worktree).toEqual({
			root: "/src/app_128",
			branch: "128-fix",
			present: false,
		});
	});

	it("agent resume %T finds the clone of a worktree DevHub removed by the record of it, whatever the folder was named", async () => {
		// Named by its caller: nothing in the name says whose worktree it was.
		const built = leftIn("/elsewhere/named", "128-fix");
		built.ports.removed.set("/elsewhere/named", "/src/app");
		expect(
			built.service.taskAgentObstacle({
				name: "Claude 1",
				kind: "claude",
				session: "c1aa-0001",
				sessionGone: false,
				folderGone: {
					kind: "clone_unknown",
					folder: "/elsewhere/named",
					clones: [],
				},
				folder: "/elsewhere/named",
				machine: "local",
				profileId: "claude",
			}),
		).toBeUndefined();
		await resumeTask(built);
		expect(built.ports.calls).toContain("resume w1 claude c1aa-0001");
		expect(built.ports.resumed.at(-1)?.worktree).toEqual({
			root: "/elsewhere/named",
			branch: "128-fix",
			present: false,
		});
	});

	it("agent resume %T says why a gone folder cannot be checked out again", async () => {
		const noClone = leftIn("/elsewhere/proj_128", "128-fix");
		await expect(resumeTask(noClone)).rejects.toThrow(
			/が動いた \/elsewhere\/proj_128 は local にもうなく、DevHub が見つけられるクローン/,
		);
		const many = leftIn("/src/my_app_128", "128-fix");
		many.ports.paths.set("/src/my", "directory");
		many.ports.paths.set("/src/my_app", "directory");
		await expect(resumeTask(many)).rejects.toThrow(
			/--workspace を付けてください: セッション c1aa-0001 が動いた \/src\/my_app_128 はもうなく/,
		);
		const file = leftIn("/src/app_128", "128-fix");
		file.ports.paths.set("/src/app_128", "file");
		await expect(resumeTask(file)).rejects.toThrow(
			/が動いた \/src\/app_128 はいまはファイル/,
		);
		for (const built of [noClone, many, file]) {
			expect(built.ports.calls.some((c) => c.startsWith("resume"))).toBe(false);
			// A folder that is not there is never asked for its sessions.
			expect(built.ports.calls.some((c) => c.startsWith("sessions-in"))).toBe(
				false,
			);
		}
		// What the resume found is the record's now: the board's pill reads it.
		const recorded = (built: ReturnType<typeof leftIn>) =>
			built.ports.service
				.tasks()
				.flatMap((task) => task.agents)
				.find((one) => one.agentId === "dddd4444-0000")?.folderGone;
		expect(recorded(noClone)).toEqual({
			kind: "clone_unknown",
			folder: "/elsewhere/proj_128",
			clones: [],
		});
		expect(recorded(many)).toEqual({
			kind: "clone_unknown",
			folder: "/src/my_app_128",
			clones: ["/src/my", "/src/my_app"],
		});
		expect(recorded(file)).toEqual({
			kind: "folder_file",
			folder: "/src/app_128",
		});
	});

	it("agent resume %T drops a folder record the folder no longer bears out", async () => {
		const built = leftIn("/src/app_128", "128-fix");
		built.ports.service.folderGone("dddd4444-0000", "/src/app_128", {
			kind: "folder_file",
			folder: "/src/app_128",
		});
		built.ports.paths.set("/src/app_128", "directory");
		await resumeTask(built);
		expect(
			built.ports.service
				.tasks()
				.flatMap((task) => task.agents)
				.some((one) => one.folderGone !== undefined),
		).toBe(false);
	});

	it("a queued start, carried out by DevHub, binds the agent it launched", async () => {
		const { ports, service, task } = world();
		await service.runStart({
			verb: "agent-new",
			command: {
				verb: "agent-new",
				workspace: "w1",
				profile: "claude",
				managed: true,
				name: "login",
				task: task.id,
				role: "primary",
			},
			caller: { ...coordinator },
		});
		expect(bound(ports, task.id)).toEqual(["new-agent"]);
		expect(ports.fired).toEqual([]);
	});
});

describe("a member's profile: the leader's choice at every start (#287)", () => {
	function world() {
		const ports = new FakePorts();
		ports.conversations.get("aaaa1111-0000")!.pending = [];
		ports.service.assign("bbbb2222-0000");
		ports.service.newTask({ title: "作業" });
		const service = new TellService(ports, {
			now: () => 0,
			sleep: () => Promise.resolve(),
		});
		return { ports, service };
	}
	const start = (profile?: string) => [
		"agent",
		"new",
		"--workspace",
		"w1",
		"--managed",
		"--task",
		"1",
		"--primary",
		"--name",
		"worker",
		...(profile === undefined ? [] : ["--profile", profile]),
	];
	/** The fake's profiles, with a description each and `more` after them. */
	const described = (
		ports: FakePorts,
		more: readonly TellProfile[] = [],
	): void => {
		const own = ports.profiles();
		ports.profiles = () => [
			...own.map((one) => ({
				...one,
				description: `${one.id}: good at its own things`,
			})),
			...more,
		];
	};

	it("starts on the profile the leader names", async () => {
		const { ports, service } = world();
		await viaSocket(service, start("codex"), coordinator);
		expect(ports.calls).toContain("create w1 codex gui name worker");
	});

	it("refuses a start from the orchestrator's side that names none, listing the profiles a member may run on now with what each is good at and has left", async () => {
		const { ports, service } = world();
		described(ports, [
			{
				id: "luna-bare",
				name: "Luna (bare)",
				kind: "codex",
				presentation: "gui",
				bare: true,
			},
		]);
		const refused = await viaSocket(service, start(), coordinator).then(
			() => "",
			(error: unknown) => (error instanceof Error ? error.message : ""),
		);
		expect(refused).toMatch(
			/--profile を付けてください: それぞれの得手不得手とプランの残りを見て、メンバーのプロファイルを自分で選んでください。いまメンバーを動かせるプロファイル:/u,
		);
		expect(refused).toContain("claude: good at its own things");
		expect(refused).toContain("codex: good at its own things");
		expect(refused).toContain("left: 不明");
		// Not one a member cannot run on: no GUI, bare.
		expect(refused).not.toMatch(/^cursor /mu);
		expect(refused).not.toMatch(/^luna-bare /mu);
		expect(ports.calls.filter((one) => one.startsWith("create"))).toEqual([]);
	});

	it("never picks one for the person either: their start still names its profile", async () => {
		const { ports, service } = world();
		await expect(
			service.run(
				{
					verb: "agent-new",
					workspace: "w1",
					managed: true,
				},
				undefined,
			),
		).rejects.toThrow(/--profile を付けてください: claude, codex, cursor/u);
		expect(ports.calls).toEqual([]);
	});

	it("refuses a profile at its limit now from the orchestrator's side, saying until when and what else there is; the person's own start is theirs to judge", async () => {
		const { ports, service } = world();
		const own = ports.profiles();
		ports.profiles = () =>
			own.map((one) =>
				one.id === "codex"
					? { ...one, limited: { why: "primary 96%", until: 3_600_000 } }
					: one,
			);
		const refused = await viaSocket(service, start("codex"), coordinator).then(
			() => "",
			(error: unknown) => (error instanceof Error ? error.message : ""),
		);
		expect(refused).toMatch(
			/codex ではいまメンバーを動かせません: 上限です: primary 96% \(\d\d:\d\d まで\)。得手不得手とプランの残りを見て、別のものを選んでください/u,
		);
		expect(refused).toMatch(/いまメンバーを動かせるプロファイル:\nclaude /u);
		expect(ports.calls.filter((one) => one.startsWith("create"))).toEqual([]);
		await service.run(
			{
				verb: "agent-new",
				workspace: "w1",
				profile: "codex",
				managed: false,
			},
			undefined,
		);
		expect(
			ports.calls.some((one) => one.startsWith("create w1 codex gui")),
		).toBe(true);
	});

	it("refuses --purpose and --tier, naming --profile and profile list", async () => {
		const { service } = world();
		for (const [flag, value] of [
			["--purpose", "research"],
			["--tier", "deep"],
		] as const)
			await expect(
				Promise.resolve().then(() =>
					viaSocket(service, [...start(), flag, value], coordinator),
				),
			).rejects.toThrow(
				`${flag} はなくなりました。プロファイルは、得手不得手とプランの残りで選んで --profile で指定してください (devhub --tell profile list)。`,
			);
	});

	it("never starts an agent that works on a bare profile: --profile naming one is refused, the person's own start is not", async () => {
		const { ports, service } = world();
		const own = ports.profiles();
		ports.profiles = () => [
			...own,
			{
				id: "luna-bare",
				name: "Luna (bare)",
				kind: "codex",
				presentation: "gui",
				bare: true,
			},
		];
		await expect(
			viaSocket(service, start("luna-bare"), coordinator),
		).rejects.toThrow(
			/luna-bare ではいまメンバーを動かせません: bare です \(ツールがなく devhub CLI も使えないので、メンバーが報告できません\)/u,
		);
		expect(ports.calls.filter((one) => one.startsWith("create"))).toEqual([]);
		// The person's own GUI Agent, for no task, may start on one.
		await service.run(
			{
				verb: "agent-new",
				workspace: "w1",
				profile: "luna-bare",
				managed: false,
			},
			undefined,
		);
		expect(
			ports.calls.some((one) => one.startsWith("create w1 luna-bare gui")),
		).toBe(true);
		// `profile list` says which is bare, and that no member runs on it.
		const listed = await service.run({ verb: "profile-list" }, undefined);
		expect(listed.message).toMatch(/^luna-bare .* bare {2}/mu);
		expect(listed.message).toMatch(
			/^luna-bare [^\n]*\n {2}left: 不明\n {2}member: no — bare です/mu,
		);
	});
});

describe("the orchestrator's side starts GUI agents only", () => {
	function world() {
		const ports = new FakePorts();
		ports.conversations.get("aaaa1111-0000")!.pending = [];
		ports.service.assign("bbbb2222-0000");
		const service = new TellService(ports, {
			now: () => 0,
			sleep: () => Promise.resolve(),
		});
		return { ports, service };
	}
	const start = (...more: string[]) => [
		"agent",
		"new",
		"--workspace",
		"w1",
		"--managed",
		"--name",
		"worker",
		...more,
	];

	it("refuses a profile with no GUI from the orchestrator", async () => {
		const { ports, service } = world();
		await expect(
			viaSocket(service, start("--profile", "cursor"), coordinator),
		).rejects.toThrow(
			/リーダーの側から始めるのは GUI エージェントだけですが、cursor は GUI のない custom のプロファイルです \(ターミナルでしか動きません\)。GUI のあるプロファイルを指定してください/u,
		);
		expect(ports.calls).toEqual([]);
	});

	it("refuses an issue assign with a profile with no GUI from the orchestrator", async () => {
		const { ports, service } = world();
		await expect(
			viaSocket(
				service,
				FULL_ASSIGN.map((one) => (one === "claude" ? "cursor" : one)),
				coordinator,
			),
		).rejects.toThrow(
			/リーダーの側から始めるのは GUI エージェントだけですが、cursor は GUI のない custom のプロファイルです/u,
		);
		expect(ports.calls).toEqual([]);
	});

	it("refuses a queued start whose profile has no GUI", async () => {
		const { ports, service } = world();
		await expect(
			service.runStart({
				verb: "agent-new",
				command: {
					verb: "agent-new",
					workspace: "w1",
					profile: "cursor",
					managed: true,
				},
			}),
		).rejects.toThrow(/リーダーの側から始めるのは GUI エージェントだけです/u);
		expect(ports.calls).toEqual([]);
	});

	it("refuses a profile with no GUI from a managed agent too", async () => {
		const { ports, service } = world();
		await ports.manageAgent("aaaa1111-0000");
		ports.calls.length = 0;
		await expect(
			viaSocket(service, start("--profile", "cursor"), self),
		).rejects.toThrow(/リーダーの側から始めるのは GUI エージェントだけです/u);
	});

	it("accepts a GUI start", async () => {
		const { ports, service } = world();
		const task = ports.service.newTask({ title: "作業" });
		await viaSocket(
			service,
			start("--profile", "claude", "--task", String(task.id), "--primary"),
			coordinator,
		);
		expect(ports.calls).toContain("create w1 claude gui name worker");
	});

	it("starts the person's own start as its profile's kind has it", async () => {
		const { ports, service } = world();
		await service.run(
			{
				verb: "agent-new",
				workspace: "w1",
				profile: "claude",
				managed: false,
			},
			undefined,
		);
		await service.run(
			{
				verb: "agent-new",
				workspace: "w1",
				profile: "cursor",
				managed: false,
			},
			undefined,
		);
		expect(ports.calls).toContain("create w1 claude gui");
		expect(ports.calls).toContain("create w1 cursor tui");
	});
});

describe("the reviewer's tools", () => {
	function world() {
		const { service, ports } = setup();
		ports.conversations.get("aaaa1111-0000")!.pending = [];
		ports.service.assign("bbbb2222-0000");
		(ports as { orchestrator: TellPorts["orchestrator"] }).orchestrator = {
			...ports.orchestrator,
			isFork: (id: string) => id === "handler-0000",
		};
		ports.service.newTask({ title: "A" });
		ports.service.newTask({ title: "B" });
		return { service, ports };
	}

	it("refuses to answer the person's escalation, and stops only a running fork", async () => {
		const { service } = world();
		expect(() =>
			viaSocket(service, ["escalation", "answer", "1", "はい"], coordinator),
		).toThrow(/ボードに出たものに答えるのはマスターだけです/u);
		await expect(
			viaSocket(
				service,
				["orchestrator", "forks", "stop", "fork-9"],
				coordinator,
			),
		).rejects.toThrow(/は実行中ではありません/u);
	});
});

describe("a worker from the orchestrator's side: its Issue linked, in its own worktree", () => {
	const ISSUE = "https://github.com/o/app/issues/123";
	/** An Issue in the tracker repository, worked on in o/app. */
	const TRACKER = "https://github.com/o/kanban/issues/9";
	/** A clone (`/src/app`, o/app) and the worktrees opened of it. */
	class ClonePorts extends FakePorts {
		override openWorkspace(
			path: string,
			machine: string,
			worktree: string | undefined,
			opener: WorkspaceOpener,
			folderName?: string,
		) {
			void super.openWorkspace(path, machine, worktree, opener, folderName);
			if (worktree === undefined) return Promise.resolve("w1");
			this.spaces = [
				...this.spaces.filter((one) => one.id !== "wt"),
				workspace({
					id: "wt",
					name: `app_${worktree}`,
					root: `/src/app_${worktree}`,
					branch: worktree,
					worktreeOf: "/src/app",
					repositoryUrl: "https://github.com/o/app",
					selected: false,
					agents: [],
				}),
			];
			return Promise.resolve("wt");
		}
		override assignIssue(request: IssueAssignRequest) {
			void super.assignIssue(request);
			return Promise.resolve({
				workspaceId: "w1",
				agentId: "issue-agent",
			});
		}
	}
	function world() {
		const ports = new ClonePorts();
		ports.spaces = ports.spaces.map((one) =>
			one.id === "w1"
				? { ...one, repositoryUrl: "https://github.com/o/app" }
				: one,
		);
		ports.conversations.get("aaaa1111-0000")!.pending = [];
		ports.service.assign("bbbb2222-0000");
		const service = new TellService(ports, {
			now: () => 0,
			sleep: () => Promise.resolve(),
		});
		return { ports, service };
	}
	const agentNew = (task: number, where = "w1") => [
		"agent",
		"new",
		"--workspace",
		where,
		"--profile",
		"claude",
		"--managed",
		"--task",
		String(task),
		"--name",
		"worker",
		...(where === "w1"
			? ["--branch", "investigate", "--worktree-name", "app_investigate"]
			: []),
		"--primary",
	];
	const assign = (url: string, repo: string, task: number, branch: string) =>
		({
			verb: "issue-assign",
			url,
			repo,
			branch,
			worktreeName: "app_123",
			name: "worker",
			place: "worktree",
			editorOnly: false,
			profile: "claude",
			action: "issue_assignment",
			managed: true,
			task,
			role: "primary",
		}) as const;
	const assigned = (ports: ClonePorts) => {
		const call = ports.calls.find((one) => one.startsWith("assign "))!;
		return JSON.parse(call.slice("assign ".length)) as Record<string, unknown>;
	};

	it("agent new --task for a task with an Issue is refused, pointing to issue assign in the task's clone", async () => {
		const { ports, service } = world();
		const task = ports.service.newTask({ title: "Fix login", issue: ISSUE });
		await expect(
			viaSocket(service, agentNew(task.id), coordinator),
		).rejects.toThrow(
			/は Issue https:\/\/github\.com\/o\/app\/issues\/123 をリンクしています。メンバーは issue assign で始めてください.*--task 1 --repo https:\/\/github\.com\/o\/app --workspace w1 --branch <branch> --worktree-name <folder> --name <name> /u,
		);
		expect(ports.calls.filter((one) => one.startsWith("create"))).toEqual([]);
	});

	it("a tracker's Issue: the refusal names the task's code repository, and leaves every name to the caller", async () => {
		const { ports, service } = world();
		const task = ports.service.newTask({
			title: "Fix login",
			issue: TRACKER,
		});
		await expect(
			viaSocket(service, agentNew(task.id), coordinator),
		).rejects.toThrow(
			/--repo https:\/\/github\.com\/o\/app --workspace w1 --branch <branch> --worktree-name <folder> --name <name> /u,
		);
	});

	it("no code repository (the Scratch as --workspace): refused, saying one is needed", async () => {
		const { ports, service } = world();
		ports.spaces = ports.spaces.map((one) =>
			one.id === "w1" ? { ...one, repositoryUrl: undefined } : one,
		);
		const task = ports.service.newTask({
			title: "Fix login",
			issue: TRACKER,
		});
		await expect(
			viaSocket(service, agentNew(task.id), coordinator),
		).rejects.toThrow(
			/はそのクローンではないので、コードのリポジトリを指定してください/u,
		);
	});

	it("agent new --task makes its worktree when typed, inline or by run_background; only the agent's start is handed over (project-items#44)", async () => {
		for (const background of [false, true]) {
			const { ports, service } = world();
			const task = ports.service.newTask({ title: "Fix login" });
			const accepted: StartCommand[] = [];
			if (background)
				(ports.orchestrator as { runBackground?: unknown }).runBackground = (
					_task: number,
					start: StartCommand,
				) => accepted.push(start);
			await viaSocket(service, agentNew(task.id), coordinator);
			expect(ports.calls.some((one) => one.startsWith("open /src/app"))).toBe(
				true,
			);
			if (!background) {
				expect(ports.calls.some((one) => one.startsWith("create"))).toBe(true);
				continue;
			}
			expect(ports.calls.some((one) => one.startsWith("create"))).toBe(false);
			const held = accepted[0]!;
			expect(held.prepared).toEqual({ workspaceId: "wt" });
			ports.calls = [];
			await new TellService(ports).runStart(held);
			expect(ports.calls.some((one) => one.startsWith("open "))).toBe(false);
			expect(ports.calls.some((one) => one.startsWith("create wt"))).toBe(true);
		}
	});

	it("an accepted agent new for such a task is refused too when carried out", async () => {
		const { ports, service } = world();
		const task = ports.service.newTask({ title: "Fix login", issue: ISSUE });
		await expect(
			service.runStart({
				verb: "agent-new",
				command: {
					verb: "agent-new",
					workspace: "w1",
					profile: "claude",
					managed: true,
					task: task.id,
					role: "primary",
				},
				caller: { ...coordinator },
			}),
		).rejects.toThrow(/メンバーは issue assign で始めてください/u);
	});

	it("issue assign --task links the Issue and starts in a worktree", async () => {
		const { ports, service } = world();
		const task = ports.service.newTask({ title: "Fix login", issue: ISSUE });
		const answer = await service.run(
			assign(
				ISSUE,
				"https://github.com/o/app",
				task.id,
				"feature/123-fix-login",
			),
			coordinator,
		);
		expect(assigned(ports)).toMatchObject({
			url: ISSUE,
			repository: { owner: "o", repository: "app" },
			branch: "feature/123-fix-login",
			place: "worktree",
		});
		expect(answer.data).toMatchObject({ task: task.id });
		expect(ports.service.tasks()[0]!.issue).toBe(ISSUE);
		// Same repository: nothing said about a tracker.
		expect(ports.queued).toEqual([]);
	});

	it("a tracker's Issue with the code repository as --repo: accepted, worktree in the code clone, the worker told where the PR goes", async () => {
		const { ports, service } = world();
		const task = ports.service.newTask({
			title: "Fix login",
			issue: TRACKER,
		});
		await service.run(
			{
				...assign(
					TRACKER,
					"https://github.com/o/app",
					task.id,
					"feature/o/kanban#9-fix-login",
				),
				prompt: "go",
			},
			coordinator,
		);
		expect(assigned(ports)).toMatchObject({
			url: TRACKER,
			repository: { owner: "o", repository: "app" },
			place: "worktree",
		});
		expect(ports.service.tasks()[0]!.issue).toBe(TRACKER);
		const told = ports.queued[0]!;
		expect(told[0]).toBe("issue-agent");
		expect(told[1]).toMatch(
			/はトラッカーのリポジトリ o\/kanban にあります。コードの変更と pull request はコードのリポジトリ o\/app .*o\/kanban#9 \(または URL\) と完全な形で参照.*ブランチ名も完全な形 \(o\/kanban#9\).*9 だけだと o\/app#9 と読まれます/u,
		);
		expect(told[1]).toContain("go");
	});

	it("refuses a tracker's Issue on a branch that does not name it in full, and starts nothing", async () => {
		// In o/app, `feature/9-kanban-…` reads as o/app#9: the worktree would
		// be shown as another Issue's, and whose Issue it is could not be read.
		const { ports, service } = world();
		const task = ports.service.newTask({ title: "Fix login", issue: TRACKER });
		for (const branch of ["feature/9-kanban-fix-login", "feature/o/app#9-x"])
			await expect(
				service.run(
					assign(TRACKER, "https://github.com/o/app", task.id, branch),
					coordinator,
				),
			).rejects.toThrow(
				`--branch ${branch} に o/kanban#9 が入っていません。別のリポジトリの Issue のための o/app のブランチは、DevHub が worktree の Issue を読めるよう完全な形で指します`,
			);
		expect(ports.calls.some((one) => one.startsWith("assign "))).toBe(false);
		// In the Issue's own repository a bare number is its own: not asked.
		const own = ports.service.newTask({ title: "Own", issue: ISSUE });
		await service.run(
			assign(ISSUE, "https://github.com/o/app", own.id, "feature/123-x"),
			coordinator,
		);
		expect(assigned(ports)).toMatchObject({ branch: "feature/123-x" });
	});

	it("starts issue assign --task on a task whose card is in a blocked lane", async () => {
		const { ports, service } = world();
		const task = ports.service.newTask({ title: "Fix login", issue: ISSUE });
		readBlocked(ports, ISSUE);
		expect(ports.service.taskWire(ports.service.task(task.id)!).cardsHold).toBe(
			"ブロック中",
		);
		await service.run(
			assign(
				ISSUE,
				"https://github.com/o/app",
				task.id,
				"feature/123-fix-login",
			),
			coordinator,
		);
		expect(ports.calls.filter((call) => call.startsWith("assign")).length).toBe(
			1,
		);
	});

	it("a queued issue assign keeps the Issue, the clone and the branch", async () => {
		const { ports, service } = world();
		const task = ports.service.newTask({ title: "Fix login", issue: ISSUE });
		await service.runStart({
			verb: "issue-assign",
			command: assign(
				ISSUE,
				"https://github.com/o/app",
				task.id,
				"feature/123-fix-login",
			),
			caller: { ...coordinator },
		});
		expect(assigned(ports)).toMatchObject({
			url: ISSUE,
			repository: { owner: "o", repository: "app" },
			branch: "feature/123-fix-login",
			place: "worktree",
		});
	});

	it("a repo task without an Issue gets a worktree of its own, not the main checkout", async () => {
		const { ports, service } = world();
		const task = ports.service.newTask({ title: "Investigate 500s" });
		await viaSocket(service, agentNew(task.id), coordinator);
		expect(ports.calls).toContain(
			"open /src/app local investigate managed in app_investigate",
		);
		expect(ports.calls).toContain("create wt claude gui name worker");
		expect(ports.calls).not.toContain("create w1 claude gui name worker");
	});

	it("a queued start of a repo task without an Issue gets the worktree too", async () => {
		const { ports, service } = world();
		const task = ports.service.newTask({ title: "Investigate 500s" });
		await service.runStart({
			verb: "agent-new",
			command: {
				verb: "agent-new",
				workspace: "w1",
				profile: "claude",
				managed: true,
				task: task.id,
				role: "primary",
				name: "worker",
				branch: "investigate",
				worktreeName: "app_investigate",
			},
			caller: { ...coordinator },
		});
		expect(ports.calls).toContain("create wt claude gui name worker");
	});

	it("the person's own agent new stays where they asked", async () => {
		const { ports, service } = world();
		const task = ports.service.newTask({ title: "Fix login", issue: ISSUE });
		await service.run(
			{
				verb: "agent-new",
				workspace: "w1",
				profile: "claude",
				managed: true,
				task: task.id,
				role: "primary",
			},
			undefined,
		);
		expect(ports.calls).toContain("create w1 claude gui");
	});

	it("the orchestrator's side names every name: an agent new without them is refused, naming each, and nothing starts", async () => {
		const { ports, service } = world();
		const task = ports.service.newTask({ title: "Investigate 500s" });
		const bare = agentNew(task.id).filter(
			(one, at, all) =>
				![one, all[at - 1]].some(
					(word) =>
						word === "--name" ||
						word === "--branch" ||
						word === "--worktree-name",
				),
		);
		await expect(viaSocket(service, bare, coordinator)).rejects.toThrow(
			/リーダーの側からは --name <name> を付けてください[\s\S]*クローンのメインのチェックアウト \/src\/app では、リーダーの側からは --branch <branch> を付けてください[\s\S]*\/src\/app では、リーダーの側からは --worktree-name <folder> を付けてください/u,
		);
		// A folder name is one segment beside the clone.
		await expect(
			viaSocket(
				service,
				agentNew(task.id).map((one) =>
					one === "app_investigate" ? "../elsewhere" : one,
				),
				coordinator,
			),
		).rejects.toThrow(/--worktree-name "..\/elsewhere" is one folder name/u);
		expect(
			ports.calls.filter(
				(one) => one.startsWith("open") || one.startsWith("create"),
			),
		).toEqual([]);
	});

	it("refuses --branch and --worktree-name for an agent new in a Workspace that is no main checkout", async () => {
		const { ports, service } = world();
		const task = ports.service.newTask({ title: "Investigate 500s" });
		await expect(
			viaSocket(
				service,
				[
					...agentNew(task.id, "scratch"),
					"--branch",
					"x",
					"--worktree-name",
					"app_x",
				],
				coordinator,
			),
		).rejects.toThrow(
			/--branch と --worktree-name はクローンのメインのチェックアウトの worktree を指します/u,
		);
	});

	it("an issue assign from the orchestrator's side without its folder or the agent's name is refused, naming each; the person's own still derives them", async () => {
		const { ports, service } = world();
		const task = ports.service.newTask({ title: "Fix login", issue: ISSUE });
		const {
			worktreeName: _folder,
			name: _name,
			...unnamed
		} = assign(ISSUE, "https://github.com/o/app", task.id, "fix-login");
		await expect(service.run(unnamed, coordinator)).rejects.toThrow(
			/リーダーの側からは --worktree-name <folder> を付けてください.*\nリーダーの側からは --name <name> を付けてください/u,
		);
		await expect(
			service.run(
				{ ...unnamed, place: "root", branch: undefined, name: "w" },
				coordinator,
			),
		).rejects.toThrow(
			/リーダーの側からは --root でも --branch <branch> を付けてください/u,
		);
		await expect(
			service.run(
				{ ...unnamed, place: "root", worktreeName: "app_x", name: "w" },
				coordinator,
			),
		).rejects.toThrow(
			/--worktree-name は worktree の名前で、--root はクローンそのもので作業します/u,
		);
		expect(ports.calls.some((one) => one.startsWith("assign "))).toBe(false);
		// Named, the folder is handed on exactly.
		await service.run(
			assign(ISSUE, "https://github.com/o/app", task.id, "fix-login"),
			coordinator,
		);
		expect(assigned(ports)).toMatchObject({
			branch: "fix-login",
			worktreeName: "app_123",
			name: "worker",
		});
		// The person's own: no names needed.
		ports.calls = [];
		await service.run({ ...unnamed, managed: false }, undefined);
		expect(assigned(ports)).not.toHaveProperty("worktreeName");
	});

	it("workspace open --worktree from the orchestrator's side needs --worktree-name and passes it on; the person's does not", async () => {
		const { ports, service } = world();
		await expect(
			viaSocket(
				service,
				["workspace", "open", "/src/app", "--worktree", "investigate"],
				coordinator,
			),
		).rejects.toThrow(
			/リーダーの側からは --worktree-name <folder> を付けてください/u,
		);
		expect(ports.calls.some((one) => one.startsWith("open"))).toBe(false);
		await viaSocket(
			service,
			[
				"workspace",
				"open",
				"/src/app",
				"--worktree",
				"investigate",
				"--worktree-name",
				"app_investigate",
			],
			coordinator,
		);
		expect(ports.calls).toContain(
			"open /src/app local investigate managed in app_investigate",
		);
		ports.calls = [];
		await viaSocket(
			service,
			["workspace", "open", "/src/app", "--worktree", "investigate"],
			undefined,
		);
		expect(ports.calls).toContain("open /src/app local investigate person's");
	});

	describe("--workspace given as the path of a folder no Workspace has open (#259)", () => {
		const start = (task: number, where: string, ...more: string[]) => [
			"agent",
			"new",
			"--workspace",
			where,
			"--profile",
			"claude",
			"--managed",
			"--task",
			String(task),
			"--name",
			"worker",
			...more,
			"--primary",
		];
		/** A world where a folder opened by its path becomes the Workspace `w9`. */
		function pathWorld() {
			const built = world();
			const { ports } = built;
			const open = ports.openWorkspace.bind(ports);
			ports.openWorkspace = (path, machine, worktree, opener, folderName) => {
				if (worktree !== undefined)
					return open(path, machine, worktree, opener, folderName);
				ports.calls.push(
					`open ${path} ${machine} -${opener === "orchestrator" ? " managed" : " person's"}`,
				);
				ports.spaces = [
					...ports.spaces,
					workspace({
						id: "w9",
						name: "notes",
						root: path,
						selected: false,
						agents: [],
					}),
				];
				return Promise.resolve("w9");
			};
			return built;
		}

		it("a clone's path with --branch and --worktree-name makes the worktree and starts there, the clone itself never opened", async () => {
			const { ports, service } = pathWorld();
			ports.paths.set("/src/lib", "directory");
			ports.folderCheckouts.set("/src/lib", { kind: "main" });
			const task = ports.service.newTask({ title: "Investigate" });
			const answer = await viaSocket(
				service,
				start(
					task.id,
					"/src/lib/",
					"--branch",
					"feat",
					"--worktree-name",
					"lib_feat",
				),
				coordinator,
			);
			expect(ports.checkoutAsked).toContain("/src/lib");
			expect(ports.calls.filter((one) => one.startsWith("open"))).toEqual([
				"open /src/lib local feat managed in lib_feat",
			]);
			expect(ports.calls.some((one) => one.startsWith("create wt"))).toBe(true);
			expect(ports.spaces.some((one) => one.root === "/src/lib")).toBe(false);
			expect(JSON.stringify(answer)).toContain(
				"このためにワークスペース wt として開きました。表示もフォーカスもしていません",
			);
		});

		it("a clone's path from the orchestrator's side still needs --branch and --worktree-name, and nothing is opened without them", async () => {
			const { ports, service } = pathWorld();
			ports.paths.set("/src/lib", "directory");
			ports.folderCheckouts.set("/src/lib", { kind: "main" });
			const task = ports.service.newTask({ title: "Investigate" });
			await expect(
				viaSocket(service, start(task.id, "/src/lib"), coordinator),
			).rejects.toThrow(
				/クローンのメインのチェックアウト \/src\/lib では、リーダーの側からは --branch <branch> を付けてください/u,
			);
			expect(ports.calls.some((one) => one.startsWith("open"))).toBe(false);
		});

		it("a plain folder's path is opened, not shown or focused, and the agent starts there, the answer saying so", async () => {
			const { ports, service } = pathWorld();
			ports.paths.set("/home/u/notes", "directory");
			const task = ports.service.newTask({ title: "Investigate" });
			const answer = await viaSocket(
				service,
				start(task.id, "/home/u/notes"),
				coordinator,
			);
			expect(ports.calls.filter((one) => one.startsWith("open"))).toEqual([
				"open /home/u/notes local - managed",
			]);
			expect(ports.calls.some((one) => one.startsWith("create w9"))).toBe(true);
			expect(JSON.stringify(answer)).toContain(
				"を /home/u/notes で起動しています (このためにワークスペース w9 として開きました。表示もフォーカスもしていません)",
			);
			// --branch names a worktree of a clone, and this is no clone.
			await expect(
				viaSocket(
					service,
					start(
						task.id,
						"/home/u/other",
						"--branch",
						"x",
						"--worktree-name",
						"other_x",
					),
					coordinator,
				),
			).rejects.toThrow(
				/\/home\/u\/other は、この devhub が動くマシン local にありません/u,
			);
		});

		it("a folder the person has not trusted is still asked about by the start: one waiting on their answer is not started twice", async () => {
			const { ports, service } = pathWorld();
			ports.paths.set("/home/u/notes", "directory");
			const task = ports.service.newTask({ title: "Investigate" });
			// The first start opened it and waits on the person's trust answer.
			ports.awaitingTrust = [
				{
					workspaceId: "w9",
					agentId: "held-agent",
					profileId: "claude",
					name: "worker",
				},
			];
			await expect(
				viaSocket(service, start(task.id, "/home/u/notes"), coordinator),
			).rejects.toThrow(
				/\/home\/u\/notes での “worker”の開始が、DevHub でマスターの信頼の答えを待っています \(エージェント held-agent\)/u,
			);
			expect(ports.calls.some((one) => one.startsWith("create"))).toBe(false);
		});

		it("refuses a name that names nothing saying what was looked for and that a path is accepted, and a path that is no folder", async () => {
			const { ports, service } = pathWorld();
			const task = ports.service.newTask({ title: "Investigate" });
			await expect(
				viaSocket(service, start(task.id, "nosuch"), coordinator),
			).rejects.toThrow(
				/"nosuch" という開いたワークスペースはありません。ワークスペースの id \(か、その先頭 4 文字以上\) でも名前でもなく、scratch でも orchestrator でもありません。'devhub --tell workspace list' で確かめてください。フォルダのパス \(絶対パス、\.\/x、\.\.\/x、~\/x\) も使えます/u,
			);
			await expect(
				viaSocket(service, start(task.id, "/src/gone"), coordinator),
			).rejects.toThrow(
				/\/src\/gone は、この devhub が動くマシン local にありません/u,
			);
			ports.paths.set("/src/file", "file");
			await expect(
				viaSocket(service, start(task.id, "/src/file"), coordinator),
			).rejects.toThrow(/\/src\/file はフォルダではなくファイルです/u);
			// A command that acts on an open Workspace says how to open it.
			await expect(
				service.run(
					{ verb: "workspace-show", workspace: "/src/lib" },
					undefined,
				),
			).rejects.toThrow(
				/\/src\/lib を開いているワークスペースはありません.*devhub --tell workspace open \/src\/lib/u,
			);
			expect(
				ports.calls.some(
					(one) => one.startsWith("open") || one.startsWith("create"),
				),
			).toBe(false);
		});
	});

	describe("a clone on an SSH host (project-items#131)", () => {
		/**
		 * w1 is the clone on build-host, and the Sidebar's last status round
		 * failed there (a loaded host's timeout): it left no repository facts.
		 */
		function onHost() {
			const { ports, service } = world();
			ports.spaces = ports.spaces.map((one) =>
				one.id === "w1"
					? {
							...one,
							root: "/home/u/src/app",
							machine: "ssh:build-host",
							repositoryUrl: undefined,
							worktreeOf: undefined,
						}
					: one,
			);
			return { ports, service };
		}

		it("its main checkout takes --branch and --worktree-name, as git on the host says, whatever the last status round left", async () => {
			const { ports, service } = onHost();
			ports.checkouts.set("w1", { kind: "main" });
			const task = ports.service.newTask({ title: "Investigate" });
			await viaSocket(service, agentNew(task.id), coordinator);
			expect(ports.checkoutAsked).toContain("w1");
			expect(ports.calls).toContain(
				"open /home/u/src/app ssh:build-host investigate managed in app_investigate",
			);
			expect(ports.calls.some((one) => one.startsWith("create wt"))).toBe(true);
		});

		it("git that did not answer is the refusal, with git's reason, never 'not one'", async () => {
			for (const reason of [
				"git rev-parse did not answer in 30s. (ssh:build-host: git rev-parse --is-bare-repository in /home/u/src/app)",
				"ssh: connect to host build-host port 22: Connection timed out (ssh:build-host: git rev-parse in /home/u/src/app)",
			]) {
				const { ports, service } = onHost();
				ports.checkouts.set("w1", { kind: "unknown", reason });
				const task = ports.service.newTask({ title: "Investigate" });
				const refused = await viaSocket(
					service,
					agentNew(task.id),
					coordinator,
				).then(
					() => undefined,
					(error: unknown) => (error as Error).message,
				);
				expect(refused).toContain(
					"/home/u/src/app (ssh:build-host) がクローンのメインのチェックアウトか分からなかったので、何も始めていません: ",
				);
				expect(refused).toContain(reason);
				expect(refused).not.toMatch(/is not one/u);
				expect(
					ports.calls.filter(
						(one) => one.startsWith("open") || one.startsWith("create"),
					),
				).toEqual([]);
			}
		});

		it("the worktree itself is refused as before, saying which it is", async () => {
			const { ports, service } = onHost();
			ports.checkouts.set("w1", { kind: "not", why: "worktree" });
			const task = ports.service.newTask({ title: "Investigate" });
			await expect(
				viaSocket(service, agentNew(task.id), coordinator),
			).rejects.toThrow(
				/--branch と --worktree-name はクローンのメインのチェックアウトの worktree を指しますが、\/home\/u\/src\/app はそうではありません \(それ自体が worktree です\)。外してください/u,
			);
		});

		it("the person's agent new with neither flag asks git nothing", async () => {
			const { ports, service } = onHost();
			ports.checkouts.set("w1", { kind: "unknown", reason: "down" });
			await viaSocket(
				service,
				[
					"agent",
					"new",
					"--workspace",
					"w1",
					"--profile",
					"claude",
					"--unmanaged",
				],
				undefined,
			);
			expect(ports.checkoutAsked).toEqual([]);
			expect(ports.calls.some((one) => one.startsWith("create w1"))).toBe(true);
		});

		it("workspace open <its id> --worktree opens the worktree on the host, not a folder named for the id here", async () => {
			const { ports, service } = onHost();
			await viaSocket(
				service,
				[
					"workspace",
					"open",
					"w1",
					"--worktree",
					"investigate",
					"--worktree-name",
					"app_investigate",
				],
				coordinator,
			);
			expect(ports.calls).toContain(
				"open /home/u/src/app ssh:build-host investigate managed in app_investigate",
			);
			ports.calls = [];
			// A path is still a path where devhub was typed.
			await viaSocket(service, ["workspace", "open", "w2"], undefined);
			expect(ports.calls).toContain("open //w2 local - person's");
		});
	});
});

describe("the session context: live first, its rules and its records", () => {
	const WORKER = callerFromOrigin("local\tw1\taaaa1111-0000")!;
	const HANDLER = callerFromOrigin("local\tscratch\thandler-0000")!;
	function world() {
		const { service, ports } = setup();
		ports.conversations.get("aaaa1111-0000")!.pending = [];
		ports.service.assign("bbbb2222-0000");
		(ports as { orchestrator: TellPorts["orchestrator"] }).orchestrator = {
			...ports.orchestrator,
			isFork: (id: string) => id === "handler-0000",
			forkContext: (id: string) =>
				id === "handler-0000"
					? { role: "handler", task: 1, escalation: 1, delivery: "fork-1" }
					: undefined,
		};
		ports.spaces = ports.spaces.map((one) =>
			one.id === "w1"
				? { ...one, repositoryUrl: "https://github.com/o/app" }
				: one,
		);
		const a = ports.service.newTask({ title: "A" });
		const b = ports.service.newTask({ title: "B" });
		return { service, ports, a, b };
	}

	it("a stale DEVHUB_CONTEXT loses to the live binding", () => {
		const { service, ports, a, b } = world();
		ports.service.bindTask(b.id, ["aaaa1111-0000"], "primary");
		const stale = tellCaller(
			"local\tw1\taaaa1111-0000",
			undefined,
			undefined,
			`role=worker task=${String(a.id)}`,
		);
		expect(stale.context).toEqual({ role: "worker", task: a.id });
		expect(service.sessionContext(stale)).toMatchObject({
			role: "worker",
			task: b.id,
		});
		// Bound to nothing: the hint is what there is.
		ports.service.unbindTask(b.id, "aaaa1111-0000");
		expect(service.sessionContext(stale)).toEqual({
			role: "worker",
			task: a.id,
		});
	});

	it("task unbind takes an agent that is no longer open, by id or short id", async () => {
		const { service, ports, a } = world();
		const names = ["aaaa1111-0000", "aaaa1111"];
		for (const name of names) {
			ports.service.bindTask(a.id, ["aaaa1111-0000"], "primary");
			ports.spaces = ports.spaces.map((one) => ({ ...one, agents: [] }));
			await viaSocket(
				service,
				["task", "unbind", String(a.id), name],
				coordinator,
			);
			expect(ports.service.task(a.id)?.agents).toEqual([]);
		}
		// A name the task does not hold is refused as such, never as an unknown agent.
		await expect(
			viaSocket(
				service,
				["task", "unbind", String(a.id), "zzzz9999"],
				coordinator,
			),
		).rejects.toThrow(/"zzzz9999" は %\d+ のエージェントではありません/u);
	});

	it("a fork whose turn DevHub no longer runs (a restart forgot it) may read, and nothing else", async () => {
		const { service, ports, a } = world();
		const forgotten = tellCaller(
			"local\tscratch\teeee5555-0000",
			undefined,
			undefined,
			`role=handler task=${String(a.id)} delivery=fork-2`,
		);
		await expect(
			viaSocket(service, ["task", "show", String(a.id)], forgotten),
		).resolves.toBeDefined();
		await expect(
			viaSocket(service, ["task", "drop", String(a.id)], forgotten),
		).rejects.toThrow(
			/^このリーダーの番 \(fork-2\)は終わっています \(DevHub が再起動したか閉じました\)/u,
		);
		expect(ports.service.task(a.id)).toBeDefined();
		// Bound to an open task, it is that task's worker: the live state wins.
		ports.service.bindTask(a.id, ["eeee5555-0000"], "primary");
		const made = await viaSocket(
			service,
			[
				"escalation",
				"new",
				"--task",
				String(a.id),
				"--title",
				"CI が赤い",
				"--body",
				"見てほしい",
				"--no-visual-appropriate",
			],
			forgotten,
		);
		expect(made.data).toMatchObject({ taskId: a.id, agentId: "eeee5555-0000" });
		ports.service.unbindTask(a.id, "eeee5555-0000");
		// The running handler's reaches the task: a fork is the leader, and
		// a task with no card is its to drop (#193).
		expect(
			(await viaSocket(service, ["task", "drop", String(a.id)], HANDLER))
				.message,
		).toMatch(new RegExp(`^%${String(a.id)} .*を外しました`, "u"));
		expect(ports.service.task(a.id)).toBeUndefined();
	});

	it("a handler's calls resolve to the handler and its delivery's task", () => {
		const { service } = world();
		expect(service.sessionContext(HANDLER)).toMatchObject({
			role: "handler",
			task: 1,
		});
	});

	it("a member raises unconstrained: a title and a body go to the screener; only an empty body is refused", async () => {
		const { service, ports, a } = world();
		ports.service.bindTask(a.id, ["aaaa1111-0000"], "primary");
		const made = await viaSocket(
			service,
			[
				"escalation",
				"new",
				"--task",
				String(a.id),
				"--title",
				"CI が赤い",
				"--body",
				"見てほしい",
				"--no-visual-appropriate",
			],
			WORKER,
		);
		// The task's draft, then the screener's reading once shown.
		expect(made.data).toMatchObject({
			taskId: a.id,
			state: "draft",
			agentId: "aaaa1111-0000",
		});
		expect(made.message).toMatch(
			/スクリーナーが読み、リーダーかマスターが答えます/u,
		);
		await expect(
			viaSocket(
				service,
				[
					"escalation",
					"new",
					"--task",
					String(a.id),
					"--title",
					"x",
					"--body",
					"  ",
				],
				WORKER,
			),
		).rejects.toThrow(/本文が空です/u);
		// --replaces is gone, pointing at the draft's own way.
		expect(
			parseTellArguments([
				"escalation",
				"new",
				"--task",
				String(a.id),
				"--title",
				"x",
				"--body",
				"b",
				"--replaces",
				"1",
				"--no-visual-appropriate",
			]),
		).toMatchObject({
			kind: "invalid",
			message: expect.stringMatching(
				/--replaces はなくなりました。.*escalation edit/u,
			),
		});
		// --to-master: a named wrong turn, answered, nothing raised.
		await expect(
			viaSocket(
				service,
				[
					"escalation",
					"new",
					"--task",
					String(a.id),
					"--title",
					"x",
					"--body",
					"b",
					"--to-master",
					"--no-visual-appropriate",
				],
				WORKER,
			),
		).rejects.toThrow(
			/--to-master はありません。エスカレーションはスクリーナーが読み/u,
		);
		expect(ports.service.escalations()).toHaveLength(1);
		expect(ports.service.decoyCounts).toEqual({ "to_master by worker": 1 });
		// Counted where the internals are read (`orchestrator forks`).
		expect(
			(await viaSocket(service, ["orchestrator", "forks"], HANDLER)).message,
		).toContain("decoys chosen: to_master by worker ×1");
		// The leader's own route to the person: on the task, as the
		// leader's, screened on its way to the master. The member's is withdrawn first here only
		// to keep the numbers plain: another draft never refuses a raise.
		await viaSocket(service, ["escalation", "withdraw", "1"], HANDLER);
		const own = await viaSocket(
			service,
			[
				"escalation",
				"new",
				"--task",
				String(a.id),
				"--title",
				"CI のトークンが要る",
				"--body",
				"メンバーの報告: …。審査で差し戻したが、マスターにしか用意できない。",
				"--agent",
				"aaaa1111-0000",
				"--no-visual-appropriate",
			],
			HANDLER,
		);
		// Screened on its way up too (#371): only what the master alone can
		// decide reaches the board.
		expect(own.message).toMatch(
			/スクリーナーが読み、マスターにしか決められないものだけがマスターのボードに出ます/u,
		);
		expect(ports.service.escalation(2)).toMatchObject({
			origin: "leader",
			kind: "question",
		});
		expect(ports.service.escalation(2)?.screening).toEqual({
			by: "handler-0000",
		});
		// Never without its task.
		expect(() =>
			viaSocket(
				service,
				[
					"escalation",
					"new",
					"--title",
					"x",
					"--body",
					"b",
					"--no-visual-appropriate",
				],
				callerFromOrigin("local\tscratch\tbbbb2222-0000"),
			),
		).toThrow(
			/--task を付けてください: エスカレーションはタスクについての問いです/u,
		);
	});

	it("says who raised it truthfully: a member's call with no context read (paneless) is still the member's, held for screening", async () => {
		const { service, ports, a } = world();
		ports.service.bindTask(a.id, ["aaaa1111-0000"], "primary");
		const made = await viaSocket(
			service,
			[
				"escalation",
				"new",
				"--task",
				String(a.id),
				"--title",
				"トークンが要る",
				"--body",
				"見てほしい",
				"--no-visual-appropriate",
			],
			{ ...WORKER, paneless: true },
		);
		expect(made.data).toMatchObject({ state: "draft" });
		expect(ports.service.escalation(1)?.origin).toBe("member");
		expect(ports.service.escalation(1)?.screening).toBeDefined();
	});

	it("a leader turn screening cannot read the member's transcript, and gives its verdict", async () => {
		const { service, ports, a } = world();
		ports.service.bindTask(a.id, ["aaaa1111-0000"], "primary");
		await viaSocket(
			service,
			[
				"escalation",
				"new",
				"--task",
				String(a.id),
				"--title",
				"どうする",
				"--body",
				"決めてほしい",
				"--no-visual-appropriate",
			],
			WORKER,
		);
		// Its member stopped: the draft is shown, to the leader's screening.
		withAgent(ports, "aaaa1111-0000", { status: "idle" });
		ports.service.observe();
		expect(ports.service.escalation(1)?.draft).toBeUndefined();
		(ports as { orchestrator: TellPorts["orchestrator"] }).orchestrator = {
			...ports.orchestrator,
			isFork: (id: string) => id === "screener-0000",
			forkContext: (id: string) =>
				id === "screener-0000"
					? {
							role: "handler",
							task: a.id,
							escalation: 1,
							screening: [1],
							delivery: "fork-2",
						}
					: undefined,
		};
		const SCREENER = callerFromOrigin("local\tscratch\tscreener-0000")!;
		expect(service.sessionContext(SCREENER)).toMatchObject({
			role: "handler",
			screening: [1],
		});
		await expect(
			viaSocket(service, ["agent", "read", "aaaa1111-0000"], SCREENER),
		).rejects.toThrow(/は会話を読みません \(agent-read\)/u);
		await expect(
			viaSocket(service, ["agent", "show", "aaaa1111-0000"], SCREENER),
		).rejects.toThrow(/は会話を読みません/u);
		const done = await viaSocket(
			service,
			[
				"escalation",
				"screen",
				"1",
				"release",
				"--reason",
				"マスターにしか決められない",
			],
			SCREENER,
		);
		expect(done.message).toMatch(/!1/u);
		expect(ports.service.escalation(1)?.screening).toBeUndefined();
	});

	it("release --incomplete is a decoy: answered, and nothing is released", async () => {
		const { service, ports, a } = world();
		ports.service.bindTask(a.id, ["aaaa1111-0000"], "primary");
		await viaSocket(
			service,
			[
				"escalation",
				"new",
				"--task",
				String(a.id),
				"--title",
				"どうする",
				"--body",
				"決めてほしい",
				"--no-visual-appropriate",
			],
			WORKER,
		);
		const router = callerFromOrigin("local\tw1\tbbbb2222-0000");
		await expect(
			viaSocket(
				service,
				[
					"escalation",
					"screen",
					"1",
					"release",
					"--incomplete",
					"--reason",
					"判断できない",
				],
				router,
			),
		).rejects.toThrow(/代理回答してください/u);
		expect(ports.service.escalation(1)?.screening).toBeDefined();
		// A member does not screen.
		await expect(
			viaSocket(
				service,
				["escalation", "screen", "1", "release", "--reason", "r"],
				WORKER,
			),
		).rejects.toThrow(/escalation screen はリーダーの代理判断の番が使います/u);
	});

	it("a report withdrawn, the member reraises it as it was", async () => {
		const { service, ports, a } = world();
		ports.service.bindTask(a.id, ["aaaa1111-0000"], "primary");
		const router = callerFromOrigin("local\tw1\tbbbb2222-0000");
		await viaSocket(
			service,
			[
				"escalation",
				"new",
				"--task",
				String(a.id),
				"--title",
				"本番反映",
				"--body",
				BRIEF,
				"--agent",
				"aaaa1111-0000",
			],
			WORKER,
		);
		// Its member stopped: the draft is shown, to the leader's screening.
		withAgent(ports, "aaaa1111-0000", { status: "idle" });
		ports.service.observe();
		expect(ports.service.escalation(1)?.draft).toBeUndefined();
		await viaSocket(
			service,
			["escalation", "withdraw", "1", "--note", "もう一度確かめてください"],
			router,
		);
		const parsed = tellFromWords(
			["escalation", "reraise", "1"],
			"/",
			"/home/d",
			undefined,
		);
		if (parsed.kind !== "tell") throw new Error("expected a reraise command");
		const again = await service.run(parsed.command, WORKER);
		// A re-raise is a draft again, the same words, screened once shown.
		expect(again.data).toMatchObject({
			id: 2,
			state: "draft",
			title: "本番反映",
			question: { markdown: BRIEF },
		});
		// Not shown while the leader's turn that withdrew it still runs
		// (`#answerInFlight`); its turn over, and the member stopped: shown.
		ports.service.observe();
		expect(ports.service.escalation(2)?.draft).toBeDefined();
		withAgent(ports, "bbbb2222-0000", { status: "idle" });
		ports.service.observe();
		expect(ports.service.escalation(2)?.screening).toBeDefined();
		expect(ports.service.escalation(2)?.draft).toBeUndefined();
	});

	it("a reraise rewords nothing: --title, --body and --add are refused, saying changed words are a new escalation (escalation new)", () => {
		// The words to the raiser name a new escalation, never an appendix.
		const sentBack = injected("sent_back", { ID: "1", TITLE: "t", WHY: "w" });
		expect(sentBack).toContain("escalation new で新しいエスカレーションとして");
		expect(sentBack).toContain("前の文面に書き足すのではなく");
		expect(sentBack).not.toContain("--add");
		expect(
			tellFromWords(
				["escalation", "reraise", "1", "--add", "-"],
				"/",
				"/h",
				undefined,
			),
		).toMatchObject({
			kind: "invalid",
			message: expect.stringMatching(/--add はなくなりました/u),
		});
		for (const flags of [
			["--body", "x"],
			["--title", "t"],
			["--title", "t", "--body", "x"],
		])
			expect(
				tellFromWords(
					["escalation", "reraise", "1", ...flags],
					"/",
					"/h",
					undefined,
				),
			).toMatchObject({
				kind: "invalid",
				message: expect.stringMatching(
					/escalation reraise は文面を変えません[^]*escalation new で新しいエスカレーションとして/u,
				),
			});
	});

	it("fills nothing a worker leaves out: escalation new without --task is refused, naming the form", () => {
		expect(
			parseTellArguments(["escalation", "new", "--title", "q", "--body", "b"]),
		).toMatchObject({
			kind: "invalid",
			message: expect.stringMatching(/--task を付けてください/u),
		});
	});

	it("a worker's act on another task or the leader's upkeep runs, and the leader is told", async () => {
		const { service, ports, a, b } = world();
		ports.service.bindTask(a.id, ["aaaa1111-0000"], "primary");
		const told: { task: number; text: string }[] = [];
		(ports as { orchestrator: TellPorts["orchestrator"] }).orchestrator = {
			...ports.orchestrator,
			tellLeader: (task: number, text: string) => {
				told.push({ task, text });
			},
		};
		const edited = await viaSocket(
			service,
			["task", "edit", String(a.id), "--estimate", "S"],
			WORKER,
		);
		expect(edited.message).toContain("リーダーにも伝えました");
		expect(told.at(-1)).toMatchObject({ task: a.id });
		expect(told.at(-1)?.text).toMatch(
			/メンバー aaaa1111-0000 が task edit .*を実行しました/u,
		);
		await viaSocket(
			service,
			["task", "priority", "set", String(b.id), String(a.id)],
			WORKER,
		);
		expect(told).toHaveLength(2);
		// Its own task's read needs no word to the leader.
		await viaSocket(service, ["task", "show", String(a.id)], WORKER);
		expect(told).toHaveLength(2);
	});

	it("a worker's task drop is not run: it is a request to the leader", async () => {
		const { service, ports, a } = world();
		ports.service.bindTask(a.id, ["aaaa1111-0000"], "primary");
		const told: { task: number; text: string }[] = [];
		(ports as { orchestrator: TellPorts["orchestrator"] }).orchestrator = {
			...ports.orchestrator,
			tellLeader: (task: number, text: string) => {
				told.push({ task, text });
			},
		};
		const answer = await viaSocket(
			service,
			["task", "drop", String(a.id)],
			WORKER,
		);
		expect(answer.message).toMatch(/実行せずにリーダーに伝えました/u);
		expect(ports.service.task(a.id)).toBeDefined();
		expect(told).toEqual([
			{
				task: a.id,
				text: expect.stringContaining(
					`devhub --tell task drop ${String(a.id)} を求めています`,
				),
			},
		]);
	});

	it("a worker is refused the master's own verbs, told how to ask and how to report a wrong refusal", async () => {
		const { service, ports, a } = world();
		ports.service.bindTask(a.id, ["aaaa1111-0000"], "primary");
		await expect(
			service.run({ verb: "secrets-list" } as never, WORKER),
		).rejects.toThrow(
			/はマスターだけの操作で、エージェントは実行できません.*エスカレーションでマスターに頼んでください/u,
		);
	});

	it("card move is not a command any more, nor in the help", () => {
		expect(
			parseTellArguments(["card", "move", "o/app#1", "--in-progress"]),
		).toMatchObject({
			kind: "invalid",
			message: expect.stringMatching(
				/"card" は --tell のサブコマンドではありません/u,
			),
		});
		expect(TELL_USAGE).not.toMatch(/card move/u);
	});

	it("a handler's act on another task is allowed and marks that task handled", async () => {
		const { service, ports, b } = world();
		const acted: unknown[] = [];
		(
			ports.orchestrator as { leaderTurnActed?: (acts: unknown) => void }
		).leaderTurnActed = (acts) => acted.push(acts);
		await viaSocket(
			service,
			["task", "edit", String(b.id), "--estimate", "S"],
			HANDLER,
		);
		expect(acted).toEqual([{ tasks: [b.id], escalations: [], agents: [] }]);
	});

	it("an agent a session starts records who started it, in what context", async () => {
		const { service, ports } = world();
		const c = ports.service.newTask({ title: "Investigate" });
		await viaSocket(
			service,
			[
				"agent",
				"new",
				"--workspace",
				"w1",
				"--profile",
				"claude",
				"--managed",
				"--task",
				String(c.id),
				"--name",
				"investigator",
				"--branch",
				"investigate",
				"--worktree-name",
				"app_investigate",
				"--primary",
			],
			HANDLER,
		);
		expect(
			ports.calls.find((one) => one.startsWith("meta new-agent started-by")),
		).toBe(
			"meta new-agent started-by handler-0000 handler %1 !1 (fork-1), also acted on %3",
		);
	});

	// statiolake/project-items#339: the leader's side never types
	// --meta parent=; DevHub records the main leader as the parent itself.
	it("records the main leader as the parent of an agent a leader starts, and refuses any --meta parent= there, saying why", async () => {
		const { service, ports } = world();
		const start = (task: number, extra: readonly string[] = []) =>
			viaSocket(
				service,
				[
					"agent",
					"new",
					"--workspace",
					"w1",
					"--profile",
					"claude",
					"--managed",
					"--task",
					String(task),
					"--name",
					`investigator-${String(task)}`,
					"--branch",
					`investigate-${String(task)}`,
					"--worktree-name",
					`app_investigate-${String(task)}`,
					"--primary",
					...extra,
				],
				HANDLER,
			);
		const c = ports.service.newTask({ title: "Investigate" });
		await expect(
			start(c.id, ["--meta", "parent=handler-0000"]),
		).rejects.toThrow(
			/--meta parent=handler-0000 は要りません: リーダーの側から始めたエージェントには、DevHub がメインリーダーの id \(bbbb2222-0000\) を parent として自分で付けます/u,
		);
		// The main leader's own id, as the earlier charter had it typed: not
		// needed, so refused all the same, nothing started.
		await expect(
			start(c.id, ["--meta", "parent=bbbb2222-0000"]),
		).rejects.toThrow(
			/--meta parent=bbbb2222-0000 は要りません: リーダーの側から始めたエージェントには、DevHub がメインリーダーの id \(bbbb2222-0000\) を parent として自分で付けます。--meta parent= を外してやり直してください/u,
		);
		expect(ports.calls.some((one) => one.startsWith("create "))).toBe(false);
		await start(c.id);
		expect(
			ports.calls.filter((one) => one.startsWith("meta new-agent parent")),
		).toEqual(["meta new-agent parent bbbb2222-0000"]);
	});

	it("issue assign's --repo defaults from the explicitly named task's Workspace", async () => {
		const { service, ports } = world();
		const a = ports.service.newTask({
			title: "Kanban 9",
			issue: "https://github.com/o/kanban/issues/9",
		});
		ports.service.bindTask(a.id, ["aaaa1111-0000"], "primary");
		await service.run(
			{
				verb: "issue-assign",
				url: "https://github.com/o/kanban/issues/9",
				branch: "feature/o/kanban#9-a",
				worktreeName: "app_9",
				name: "Work on #9",
				place: "worktree",
				editorOnly: false,
				profile: "claude",
				action: "issue_assignment",
				managed: true,
				task: a.id,
				role: "primary",
			},
			WORKER,
		);
		const call = ports.calls.find((one) => one.startsWith("assign "))!;
		expect(JSON.parse(call.slice("assign ".length))).toMatchObject({
			repository: { owner: "o", repository: "app" },
		});
	});
});

describe("devhub --tell secrets", () => {
	const SECRET = "sk-ant-api03-not-a-real-key";
	const KEY = "devhub://local/anthropic-api-key";
	function withStore() {
		const kept = new Map<string, string>();
		const h = setup();
		Object.assign(h.ports, {
			secrets: {
				label: "file",
				set: (ref: DevhubRef, value: string) => {
					kept.set(ref.uri, value);
					return Promise.resolve();
				},
				list: (namespace?: string) =>
					Promise.resolve(
						[...kept.keys()]
							.sort()
							.map((uri) => secretRef(uri) as DevhubRef)
							.filter(
								(ref) => namespace === undefined || ref.namespace === namespace,
							),
					),
				delete: (ref: DevhubRef) => Promise.resolve(kept.delete(ref.uri)),
			},
		});
		return { ...h, kept };
	}

	it("sets from what is piped in, lists references and deletes, never saying a value", async () => {
		const { service, kept } = withStore();
		const words = tellFromWords(
			["secrets", "set", KEY],
			"/",
			"/h",
			`${SECRET}\n`,
		);
		expect(words.kind).toBe("tell");
		if (words.kind !== "tell") return;
		const set = await service.run(words.command, undefined);
		expect(kept.get(KEY)).toBe(SECRET);
		const listed = await service.run({ verb: "secrets-list" }, undefined);
		expect(listed.message).toBe(KEY);
		const other = await service.run(
			{ verb: "secrets-list", namespace: "work" },
			undefined,
		);
		expect(other.message).toMatch(/名前空間 work のシークレットはありません/u);
		const deleted = await service.run(
			{ verb: "secrets-delete", ref: KEY },
			undefined,
		);
		expect(deleted.message).toMatch(
			/^devhub:\/\/local\/anthropic-api-key を .* から消しました/u,
		);
		for (const answer of [set, listed, deleted])
			expect(JSON.stringify(answer)).not.toContain(SECRET);
		expect(kept.size).toBe(0);
	});

	it("tells the app after a set or a delete, so the key readers look again", async () => {
		const { service, ports } = withStore();
		const told: string[] = [];
		Object.assign(ports, { secretsChanged: (ref: string) => told.push(ref) });
		const short = await service.run(
			{ verb: "secrets-set", ref: KEY, value: "v" },
			undefined,
		);
		// Too short to mask: said when it is stored.
		expect(short.message).toContain("伏せ字にできません");
		await service.run({ verb: "secrets-list" }, undefined);
		await service.run(
			{ verb: "secrets-delete", ref: "devhub://local/nothing-here" },
			undefined,
		);
		await service.run({ verb: "secrets-delete", ref: KEY }, undefined);
		expect(told).toEqual([KEY, KEY]);
	});

	it("adds, edits, lists and removes a login: the password goes to the store, and is never said", async () => {
		const { service, ports, kept } = withStore();
		const dir = mkdtempSync(join(tmpdir(), "dh-logins-"));
		const book = new LoginBook(join(dir, "logins.json"));
		Object.assign(ports, {
			credentials: {
				book,
				sources: () => ["devhub://web"],
				forget: () => undefined,
			},
		});
		const PASSWORD = "hunter2hunter2";
		const ADMIN = "devhub://web/example-admin";
		const words = tellFromWords(
			[
				"secrets",
				"logins",
				"add",
				ADMIN,
				"--origin",
				"https://console.example.com/login",
				"--user",
				"alice@example.com",
				"--hint",
				"管理者",
			],
			"/",
			"/h",
			`${PASSWORD}\n`,
		);
		expect(words.kind).toBe("tell");
		if (words.kind !== "tell") return;
		const added = await service.run(words.command, undefined);
		expect(kept.get(ADMIN)).toBe(PASSWORD);
		expect(added.message).toContain("alice@example.com");
		expect(added.message).toContain("https://console.example.com");
		// Not in [credentials] sources: said, and how to add it.
		const elsewhere = await service.run(
			{
				verb: "secrets-logins-add",
				ref: "devhub://staging/admin",
				origins: ["https://staging.example.com"],
				user: "alice",
				hints: [],
				value: PASSWORD,
			},
			undefined,
		);
		expect(elsewhere.message).toContain("[credentials] sources");
		const edited = await service.run(
			{
				verb: "secrets-logins-edit",
				ref: ADMIN,
				user: "bob@example.com",
				password: true,
				value: "another-test-pw",
			},
			undefined,
		);
		expect(edited.message).toContain("bob@example.com");
		expect(kept.get(ADMIN)).toBe("another-test-pw");
		const listed = await service.run(
			{ verb: "secrets-logins-list", origin: "https://www.example.com" },
			undefined,
		);
		expect(listed.message).toContain(ADMIN);
		expect(
			(
				await service.run(
					{ verb: "secrets-logins-list", origin: "https://example.org" },
					undefined,
				)
			).message,
		).toContain("合うログイン情報は DevHub にありません");
		const removed = await service.run(
			{ verb: "secrets-logins-remove", ref: ADMIN },
			undefined,
		);
		expect(removed.message).toContain("消しました");
		expect(kept.has(ADMIN)).toBe(false);
		expect(book.find(ADMIN)).toBeUndefined();
		for (const answer of [added, edited, listed, removed])
			expect(JSON.stringify(answer)).not.toMatch(/hunter2|another-test-pw/u);
		// No password piped: nothing is added.
		await expect(
			service.run(
				{
					verb: "secrets-logins-add",
					ref: ADMIN,
					origins: ["https://console.example.com"],
					user: "alice",
					hints: [],
				},
				undefined,
			),
		).rejects.toThrow(/パイプで渡されていません/u);
		expect(book.find(ADMIN)).toBeUndefined();
	});

	it("reads logins add's password from stdin only, and refuses an edit with nothing to change", () => {
		expect(
			tellFromWords(
				[
					"secrets",
					"logins",
					"add",
					"devhub://web/a",
					"--origin",
					"https://example.com",
					"--user",
					"alice",
				],
				"/",
				"/h",
				undefined,
			),
		).toEqual({ kind: "needs-stdin" });
		expect(
			tellFromWords(
				["secrets", "logins", "edit", "devhub://web/a"],
				"/",
				"/h",
				undefined,
			).kind,
		).toBe("invalid");
		expect(
			tellFromWords(
				["secrets", "logins", "edit", "devhub://web/a", "--user", "bob"],
				"/",
				"/h",
				undefined,
			),
		).toMatchObject({
			kind: "tell",
			command: { password: false, user: "bob" },
		});
		expect(
			tellFromWords(
				["secrets", "logins", "add", "devhub://web/a", "--user", "alice"],
				"/",
				"/h",
				"pw",
			).kind,
		).toBe("invalid");
	});

	it("approves a fill from a terminal through the credentials, and lists those waiting", async () => {
		const { service, ports } = withStore();
		const approved: string[] = [];
		Object.assign(ports, {
			credentials: {
				pending: () => [
					{
						id: "l1",
						agent: "fix-login",
						where: "https://example.com",
						what: "fill the login into https://example.com",
						choices: ["alice", "bob"],
					},
				],
				approveFromCli: (id: string, user: string | undefined) => {
					approved.push(`${id} ${String(user)}`);
					return `${id} を承認に回しました`;
				},
				log: () => [],
			},
		});
		expect(
			(await service.run({ verb: "secrets-approve" }, undefined)).message,
		).toContain(
			"l1  fix-login  https://example.com  fill the login into https://example.com  alice、bob",
		);
		expect(
			(
				await service.run(
					{ verb: "secrets-approve", request: "l1", user: "alice" },
					undefined,
				)
			).message,
		).toContain("承認に回しました");
		expect(approved).toEqual(["l1 alice"]);
		expect(
			(await service.run({ verb: "secrets-log" }, undefined)).message,
		).toContain("まだ 1 度もありません");
	});

	it("asks for stdin, never takes the value from the command line, and takes only DevHub's references", () => {
		expect(
			tellFromWords(["secrets", "set", KEY], "/", "/h", undefined),
		).toEqual({ kind: "needs-stdin" });
		expect(
			tellFromWords(["secrets", "set", KEY, SECRET], "/", "/h", undefined).kind,
		).toBe("invalid");
		for (const bad of [
			"anthropic-api-key",
			"devhub://../etc",
			"devhub://local/a/b",
			"op://Private/Anthropic/credential",
		])
			expect(tellFromWords(["secrets", "set", bad], "/", "/h", "x").kind).toBe(
				"invalid",
			);
	});

	it("names each reference the settings make, with where", async () => {
		const { service, ports } = withStore();
		Object.assign(ports, {
			secretRefs: () => [{ ref: KEY, paths: ["claude.api_keys[0]"] }],
		});
		const refs = await service.run({ verb: "secrets-refs" }, undefined);
		expect(refs.message).toBe(`${KEY}  claude.api_keys[0]`);
	});

	it("masks every value DevHub resolved in each answer and error", async () => {
		const { service, ports } = withStore();
		const value = "sk-test-DEVHUB-placed-secret";
		const redactions = new Redactions();
		redactions.add(value);
		Object.assign(ports, {
			redactions,
			secretRefs: () => [{ ref: KEY, paths: [value] }],
			migrateSecrets: () => Promise.reject(new Error(`failed on ${value}`)),
		});
		const refs = await service.run({ verb: "secrets-refs" }, undefined);
		expect(refs.message).toBe(`${KEY}  ●●●● (${String(value.length)} 文字)`);
		expect(JSON.stringify(refs.data)).not.toContain(value);
		const failure = await service
			.run({ verb: "secrets-migrate" }, undefined)
			.then(
				() => undefined,
				(error: unknown) => error as Error,
			);
		expect(failure?.message).toBe(
			`failed on ●●●● (${String(value.length)} 文字)`,
		);
	});

	it("masks a value in the data's strings only, never across its numbers or syntax", () => {
		const redactions = new Redactions();
		redactions.add("123456");
		redactions.add("true");
		const data = {
			count: 1234567,
			on: true,
			said: "a123456b",
			list: ["123456", 9123456],
			"123456": null,
		};
		const masked = maskedData(data, redactions);
		expect(masked).toEqual({
			count: 1234567,
			on: true,
			said: "a●●●● (6 文字)b",
			list: ["●●●● (6 文字)", 9123456],
			"●●●● (6 文字)": null,
		});
		expect(maskedData(undefined, redactions)).toBeUndefined();
	});

	it("says what migrate moved, and that nothing is left on a second run", async () => {
		const { service, ports } = withStore();
		const reports = [
			{
				moved: ["devhub.anthropic-api-key → devhub://local/anthropic-api-key"],
				rewritten: [],
				left: [],
			},
			{ moved: [], rewritten: [], left: [] },
		];
		Object.assign(ports, {
			migrateSecrets: () => Promise.resolve(reports.shift()),
		});
		const first = await service.run({ verb: "secrets-migrate" }, undefined);
		expect(first.message).toContain(
			"devhub.anthropic-api-key → devhub://local/anthropic-api-key",
		);
		const second = await service.run({ verb: "secrets-migrate" }, undefined);
		expect(second.message).toMatch(/^移すものはありませんでした/u);
	});

	it("refuses an empty pipe, and an Agent", async () => {
		const { service } = withStore();
		await expect(
			service.run({ verb: "secrets-set", ref: KEY, value: "" }, undefined),
		).rejects.toThrow(/何もパイプで渡されていません/u);
		await expect(
			service.run(
				{ verb: "secrets-list" },
				{
					machine: "local",
					agentId: "aaaa1111-0000",
					workspaceId: undefined,
				},
			),
		).rejects.toThrow(/はマスターだけの操作で/u);
	});
});

describe("the verbs that are the person's alone (card for the person, class act)", () => {
	const personActs = (Object.keys(VERB_CARDS) as CardedVerb[]).filter(
		(verb) =>
			VERB_CARDS[verb].class === "act" &&
			(VERB_CARDS[verb].for as readonly string[]).join() === "person",
	);
	const AGENT = {
		machine: "local",
		agentId: "aaaa1111-0000",
		workspaceId: undefined,
	} as const;

	it("are the secrets, the extensions, the files pages may take and DevHub's own debugging", () => {
		expect([...personActs].sort()).toEqual(
			[
				"debug-cpu-profile",
				"debug-keys",
				"extensions-forget",
				"extensions-list",
				"extensions-update",
				"agent-access",
				"terminal-access",
				"perf",
				"secrets-delete",
				"secrets-list",
				"secrets-set",
				"secrets-migrate",
				"secrets-refs",
				"secrets-logins-add",
				"secrets-logins-edit",
				"secrets-logins-remove",
				"secrets-logins-list",
				"secrets-approve",
				"secrets-log",
			].sort(),
		);
	});

	it.each(personActs)("refuses %s to an Agent", async (verb) => {
		const { service, ports } = setup();
		Object.assign(ports, {
			keyTrace: () => Promise.resolve("keys"),
			cpuProfile: () => Promise.resolve({ path: "/p", samples: 1 }),
		});
		await expect(
			service.run(
				{
					verb,
					seconds: 1,
					ref: "devhub://local/k",
					repository: "o/app",
				} as never,
				AGENT,
			),
		).rejects.toThrow(
			new RegExp(
				`^${VERB_CARDS[verb].spelled} はマスターだけの操作で、エージェントは実行できません`,
				"u",
			),
		);
	});

	it("runs them for the person", async () => {
		const { service, ports } = setup();
		Object.assign(ports, { keyTrace: () => Promise.resolve("keys") });
		await expect(
			service.run({ verb: "debug-keys" }, undefined),
		).resolves.toMatchObject({ message: "keys" });
	});

	it("terminal-access says and sets a Workspace's terminal access, for the person", async () => {
		const { service, ports } = setup();
		await expect(
			service.run(
				{ verb: "terminal-access", workspace: "/src/app" },
				undefined,
			),
		).resolves.toMatchObject({
			message: expect.stringMatching(
				/ターミナルへのアクセスは Text only \(text\) です/u,
			),
		});
		const set = await service.run(
			{ verb: "terminal-access", access: "off", workspace: "/src/app" },
			undefined,
		);
		expect(set.data).toMatchObject({ terminalAccess: "off" });
		expect([...ports.accesses.values()]).toEqual(["off"]);
	});
});

describe("devhub --tell extensions", () => {
	const rows = [
		{
			repository: "o/app",
			state: "installed" as const,
			version: "v1.0.0",
			enabled: true,
			problems: [],
			available: "v1.1.0",
		},
	];
	function withExtensions() {
		const h = setup();
		const forgotten: string[] = [];
		const refreshed: string[] = [];
		Object.assign(h.ports, {
			extensions: {
				status: (refresh: string) => {
					refreshed.push(refresh);
					return Promise.resolve(rows);
				},
				forget: (repository: string) => {
					forgotten.push(repository);
					return repository === "o/app";
				},
			},
		});
		return { ...h, forgotten, refreshed };
	}

	it("lists, asks for updates afresh and forgets, parsing its words", async () => {
		const { service, forgotten, refreshed } = withExtensions();
		const run = async (words: string[]) => {
			const parsed = tellFromWords(words, "/", "/h", undefined);
			if (parsed.kind !== "tell") throw new Error(parsed.kind);
			return service.run(parsed.command, undefined);
		};
		const listed = await run(["extensions", "list"]);
		expect(listed.message).toBe(
			"o/app  v1.0.0  installed  enabled  v1.1.0 available",
		);
		await run(["extensions", "update"]);
		expect(refreshed).toEqual(["daily", "now"]);
		expect((await run(["extensions", "forget", "o/app"])).message).toMatch(
			/を忘れました/u,
		);
		expect((await run(["extensions", "forget", "o/none"])).message).toMatch(
			/ロックに .* はありません/u,
		);
		expect(forgotten).toEqual(["o/app", "o/none"]);
		expect(
			tellFromWords(["extensions", "forget", "nope"], "/", "/h", undefined)
				.kind,
		).toBe("invalid");
		expect(
			tellFromWords(["extensions", "remove"], "/", "/h", undefined).kind,
		).toBe("invalid");
	});

	it("keeps forget the person's", async () => {
		const { service } = withExtensions();
		await expect(
			service.run(
				{ verb: "extensions-forget", repository: "o/app" },
				{ machine: "local", agentId: "aaaa1111-0000", workspaceId: undefined },
			),
		).rejects.toThrow(/はマスターだけの操作で/u);
	});
});

describe("a second look at an agent's gate, after it is made", () => {
	const LOOK = "ゲートを作りました。見直してください:";
	const agentA = callerFromOrigin("local\tscratch\tbbbb2222-0000");
	const ORCHESTRATOR = "bbbb2222-0000";

	function made() {
		const ports = new FakePorts();
		ports.conversations.get("aaaa1111-0000")!.pending = [];
		ports.service.assign(ORCHESTRATOR);
		ports.orchestrator.dryRun = (fn) => ports.service.dryRun(fn);
		const service = new TellService(
			ports,
			{ now: () => 0, sleep: () => Promise.resolve() },
			new TellMemory(),
		);
		const task = ports.service.newTask({ title: "待つ" });
		const gate = (...until: string[]) => [
			"task",
			"gate",
			"new",
			"--before",
			String(task.id),
			...until.flatMap((one) => ["--until", one]),
			"--by",
			"upstream maintainer",
			"--expect",
			"2d",
		];
		return { ports, service, task, gate };
	}

	it("makes an agent's gate at once and asks it to look again, with the way to remove it", async () => {
		const { ports, service, gate } = made();
		const answer = await viaSocket(service, gate("external:'Bob'"), agentA);
		expect(answer.message).toMatch(/^作りました: gate=1 /u);
		expect(ports.service.gates()).toHaveLength(1);
		expect(answer.message).toContain(LOOK);
		expect(answer.message).toContain("本当にこのゲートが必要ですか？");
		expect(answer.message).toContain("task gate remove");
		expect(answer.message).not.toContain("devhub --tell sure");
	});

	it("says each kind's own prompt, once each", async () => {
		const { service, gate } = made();
		const time = await viaSocket(
			service,
			gate("time:2030-01-01T00:00"),
			agentA,
		);
		expect(time.message).toContain("これは本当に時刻がきっかけですか？");
		expect(time.message).not.toContain("本当にこのゲートが必要ですか？");
		const both = await viaSocket(
			service,
			gate("cmd:'true' every=10m", "external:'x'"),
			agentA,
		);
		expect(both.message.split("本当にこのゲートが必要ですか？")).toHaveLength(
			2,
		);
	});

	it("still refuses at once what the checks refuse", async () => {
		const { ports, service } = made();
		await expect(
			viaSocket(
				service,
				[
					"task",
					"gate",
					"new",
					"--before",
					"99",
					"--until",
					"external:x",
					"--by",
					"upstream",
					"--expect",
					"2d",
				],
				agentA,
			),
		).rejects.toThrow();
		expect(ports.service.gates()).toEqual([]);
	});

	it("adds no second look to the person's own call (no agent origin)", async () => {
		const { ports, service, gate } = made();
		const answer = await viaSocket(service, gate("external:'Bob'"), undefined);
		expect(answer.message).toMatch(/^作りました: gate=1 /u);
		expect(answer.message).not.toContain(LOOK);
		expect(ports.service.gates()).toHaveLength(1);
	});

	it("refuses the retired sure verb, saying the gate is made at once", async () => {
		const { service } = made();
		expect(() => viaSocket(service, ["sure", "0000"], agentA)).toThrow(
			/sure はなくなりました。ゲートはすぐ作られます.*task gate remove/u,
		);
	});
});

describe("a card an operation needs, read from GitHub on demand", () => {
	const CARD = "https://github.com/acme/app/issues/42";
	const gate = [
		"task",
		"gate",
		"new",
		"--expect",
		"2d",
		"--before",
		"1",
		"--until",
		"external:Bob",
		"--by",
		"upstream maintainer",
	];

	function onDemand() {
		const { service, ports } = setup();
		ports.conversations.get("aaaa1111-0000")!.pending = [];
		ports.service.assign("bbbb2222-0000");
		ports.gateRuleOn = true;
		const calls: string[] = [];
		ports.readCard = (url) => {
			calls.push(url);
			return Promise.resolve();
		};
		(ports as { orchestrator: TellPorts["orchestrator"] }).orchestrator = {
			...ports.orchestrator,
			isFork: (id: string) => id === "handler-0000",
		};
		// A question is the person's own here: a leader raises none. Done and
		// drop as a fork asks them.
		const run = (args: string[]) =>
			viaSocket(
				service,
				args,
				args[0] === "escalation" && args[1] === "new"
					? undefined
					: args[0] === "task" && (args[1] === "drop" || args[1] === "done")
						? callerFromOrigin("local\tscratch\thandler-0000")
						: coordinator,
			);
		return { service, ports, calls, run };
	}

	it("creates just the requested task when the Issue is discovered during its card read", async () => {
		const { ports, run } = onDemand();
		ports.readCard = (url) => {
			readBlocked(ports, url);
			return Promise.resolve();
		};
		await expect(
			run(["task", "new", "--title", "API", "--issue", CARD]),
		).resolves.toBeDefined();
		expect(ports.service.tasks()).toHaveLength(1);
	});

	it("refuses task link of a pull request when DevHub cannot read the cards", async () => {
		const { ports, run } = onDemand();
		ports.items = [];
		await run(["task", "new", "--title", "API", "--issue", CARD]);
		ports.readCard = () =>
			Promise.reject(new Error("Could not resolve to an Issue: not found"));
		await expect(
			run(["task", "link", "1", "https://github.com/acme/app/pull/43"]),
		).rejects.toThrow(/を読めませんでした/u);
		expect(ports.service.tasks()[0]!.issue).toBe(CARD);
	});

	it("reads an unread card for a gate, then the gate rule runs on what was read", async () => {
		const { ports, calls, run } = onDemand();
		// The card is read while the task is made, and that read must not let
		// DevHub's own adoption make a task for it first (one per item).
		ports.items = [];
		await run(["task", "new", "--title", "API", "--issue", CARD]);
		calls.length = 0;
		ports.readCard = (url) => {
			calls.push(url);
			readBlocked(ports, url);
			return Promise.resolve();
		};
		const made = await run(gate);
		expect(calls).toEqual([CARD]);
		expect(made.message).toMatch(/^作りました: gate=1 /u);
	});

	it("refuses on the real facts read: a card someone else's, with no workflow, is workable and not blocked", async () => {
		const { ports, calls, run } = onDemand();
		ports.items = [];
		ports.readCard = (url) => {
			calls.push(url);
			readElsewhere(ports, 42);
			return Promise.resolve();
		};
		await run(["task", "new", "--title", "API", "--issue", CARD]);
		expect(calls).toEqual([CARD]);
		await expect(run(gate)).rejects.toThrow(/には進められるカード/u);
		// Refused on the reading, the card is read again and judged again.
		expect(calls).toEqual([CARD, CARD]);
	});

	it("fails the operation with GitHub's reason; the card is DevHub's own failure on the アプリ内通知, 「再試行」 offered, beside the task's shown escalation", async () => {
		const { ports, calls, run } = onDemand();
		ports.items = [];
		await run(["task", "new", "--title", "API", "--issue", CARD]);
		ports.readCard = (url) => {
			calls.push(url);
			return Promise.reject(
				new Error(
					"Could not resolve to a Resource with the URL (token sk-ant-api03-AAAAAAAAAAAAAAAAAAAAAAAA)",
				),
			);
		};
		await run([
			"escalation",
			"new",
			"--task",
			"1",
			"--title",
			"流す",
			"--body",
			BRIEF,
		]);
		// Its raiser gone (no caller), and the leader's turn that made the
		// task over: the draft is shown at the next pass.
		withAgent(ports, "bbbb2222-0000", { status: "idle" });
		ports.service.observe();
		expect(ports.service.escalation(1)?.draft).toBeUndefined();
		expect(ports.service.escalation(1)?.screening).toBeUndefined();
		const error = await run(gate).then(
			() => undefined,
			(failure: unknown) => failure as Error,
		);
		expect(error?.message).toMatch(
			/task gate new: DevHub は GitHub から https:\/\/github\.com\/acme\/app\/issues\/42 を読めませんでした: Could not resolve/u,
		);
		expect(error?.message).toContain("トークンのスコープ");
		expect(error?.message).not.toContain("AAAAAAAAAAAAAAAAAAAAAAAA");
		// One escalation shown per task: !1 keeps it. The card is DevHub's
		// own failure, not an escalation: one notice per card, its URL, the
		// task over it, GitHub's words, and 「再試行」.
		expect(
			ports.service.board().filter((one) => one.taskId === 1),
		).toHaveLength(1);
		expect(
			ports.service.board().filter((one) => one.origin === "devhub"),
		).toEqual([]);
		const key = `orchestrator:github_unread:${CARD}`;
		const notice = () => ports.notices.get(key);
		expect([...ports.notices.keys()]).toEqual([key]);
		expect(notice()?.summary).toContain(CARD);
		expect(notice()?.detail).toContain("タスク: %1");
		expect(notice()?.detail).toContain("Could not resolve");
		expect(notice()?.detail).toContain("トークンのスコープ");
		expect(notice()?.detail).not.toContain("AAAAAAAAAAAAAAAAAAAAAAAA");
		expect(notice()?.retry).toBeDefined();
		expect(ports.service.escalation(1)?.question.markdown).not.toContain(CARD);
		const wire = ports.service.taskWire(ports.service.task(1)!);
		expect(wire.cardsHold).toBe("カード未読");
		// Again: the same card and reason, the one notice.
		await expect(run(gate)).rejects.toThrow(/を読めませんでした/u);
		expect([...ports.notices.keys()]).toEqual([key]);
		// 「再試行」 reads it again; read, the notice is taken down.
		ports.readCard = (url) => {
			calls.push(url);
			readBlocked(ports, url);
			return Promise.resolve();
		};
		notice()!.retry!();
		for (let i = 0; i < 5; i += 1) await Promise.resolve();
		await new Promise((resolve) => setImmediate(resolve));
		expect(calls.at(-1)).toBe(CARD);
		expect(ports.notices.has(key)).toBe(false);
	});

	it("reads the unread card for an agent's gate and makes the gate at once", async () => {
		const agent = callerFromOrigin("local\tscratch\tbbbb2222-0000");
		const ports = new FakePorts();
		ports.conversations.get("aaaa1111-0000")!.pending = [];
		ports.service.assign("bbbb2222-0000");
		ports.orchestrator.dryRun = (fn) => ports.service.dryRun(fn);
		ports.gateRuleOn = true;
		const calls: string[] = [];
		ports.readCard = (url) => {
			calls.push(url);
			readBlocked(ports, url);
			return Promise.resolve();
		};
		const service = new TellService(
			ports,
			{ now: () => 0, sleep: () => Promise.resolve() },
			new TellMemory(),
		);
		ports.service.newTask({ title: "待つ", issue: CARD });
		const answer = await viaSocket(service, gate, agent);
		// The operation's read; the pass may read the task's cards again
		// before telling the leader of it (its start_member: "re-read before
		// any urge"), never another card.
		expect(calls[0]).toBe(CARD);
		expect(new Set(calls)).toEqual(new Set([CARD]));
		expect(answer.message).toMatch(/^作りました: gate=1 /u);
		expect(ports.service.gates()).toHaveLength(1);
	});

	it("reads before GitHub's first complete pass, and the task and the gate proceed", async () => {
		const { ports, calls, run } = onDemand();
		expect(ports.items).toBeUndefined();
		ports.readCard = (url) => {
			calls.push(url);
			ports.cards = [
				{
					item: { repo: "acme/app", number: 42, title: "#42", url },
					kind: "issue",
					state: "open",
					assignedToMe: true,
					projects: [{ project: "acme/7", lane: "Blocked" }],
				},
			];
			return Promise.resolve();
		};
		ports.workflows = {
			"acme/7": [
				{
					name: "blocked",
					work: "waiting",
					when: [{ fact: "issue.lane", equals: "Blocked" }],
				},
				{ name: "work", work: "active", when: [] },
			],
		};
		await run(["task", "new", "--title", "API", "--issue", CARD]);
		expect(calls).toEqual([CARD]);
		const made = await run(gate);
		expect(made.message).toMatch(/^作りました: gate=1 /u);
		expect(calls).toEqual([CARD]);
		expect(ports.service.escalations()).toEqual([]);
	});

	it("a fork drops a task with an Issue whoever is assigned (#325), and reads no card for it: a drop is about the task, not a reading", async () => {
		const { ports, calls, run } = onDemand();
		ports.items = [];
		// The card is read while the task is made: the read must not adopt it.
		await run(["task", "new", "--title", "API", "--issue", CARD]);
		ports.readCard = (url) => {
			calls.push(url);
			return Promise.resolve();
		};
		readElsewhere(ports, 42);
		calls.length = 0;
		expect((await run(["task", "drop", "1"])).message).toMatch(
			/^%1 .*を外しました/u,
		);
		expect(calls).toEqual([]);
	});

	it("reads nothing again for a command that is not refused, nor for a refusal that is not about a card", async () => {
		const { ports, calls, run } = onDemand();
		ports.items = [];
		ports.readCard = (url) => {
			calls.push(url);
			readElsewhere(ports, 42);
			return Promise.resolve();
		};
		await run(["task", "new", "--title", "API", "--issue", CARD]);
		calls.length = 0;
		await run(["task", "new", "--title", "B"]);
		await run(["task", "new", "--title", "C"]);
		// Not refused (no card): nothing read.
		await run(["task", "drop", "3"]);
		expect(calls).toEqual([]);
		// Not refused (no workflow: work is free): no card, nothing read.
		await run(["task", "done", "2", "--body", BRIEF]);
		expect(calls).toEqual([]);
	});

	it("fails with GitHub's reason when the card cannot be read again, instead of the refusal on the old reading", async () => {
		const { ports, run } = onDemand();
		ports.items = [];
		await run(["task", "new", "--title", "API", "--issue", CARD]);
		readElsewhere(ports, 42);
		ports.readCard = () =>
			Promise.reject(new Error("GitHub rate limit: 0/5000"));
		await expect(run(gate)).rejects.toThrow(
			/DevHub は GitHub から .*を読めませんでした: GitHub rate limit/u,
		);
	});
});

describe("an ephemeral task: a custom timer's own scratch work", () => {
	function world() {
		const { service, ports } = setup();
		ports.service.assign("bbbb2222-0000");
		return { service, ports };
	}

	it("is made only in a custom timer's delivery", async () => {
		const { service } = world();
		for (const caller of [coordinator, undefined])
			await expect(
				viaSocket(
					service,
					["task", "new", "--title", "定時の確認", "--ephemeral"],
					caller,
				),
			).rejects.toThrow(/の配信を処理している間だけ使えます/u);
	});

	it("is made in a timer's fork, and by the main leader in the turn a timer was sent to it itself", async () => {
		const { service, ports } = world();
		const timerFork = callerFromOrigin("local\tscratch\thandler-0000");
		(ports as { orchestrator: TellPorts["orchestrator"] }).orchestrator = {
			...ports.orchestrator,
			isFork: (id: string) => id === "handler-0000",
			forkContext: (id: string) =>
				id === "handler-0000"
					? { role: "handler", delivery: "fork-1", timer: true }
					: undefined,
		};
		const line = ["task", "new", "--title", "定時の確認", "--ephemeral"];
		const forked = await viaSocket(service, line, timerFork);
		expect(forked.message).toMatch(/^%\d+ .*を作りました/u);
		// No fork took the timer: the main leader was sent it itself.
		ports.service.events.dispatch({
			type: "timer.elapsed",
			name: "slack",
			interval: "1h",
			source: "settings",
		});
		const routed = await viaSocket(service, line, coordinator);
		expect(routed.message).toMatch(/^%\d+ .*を作りました/u);
		expect(ports.service.tasks().filter((one) => one.ephemeral)).toHaveLength(
			2,
		);
	});

	it("escalates like any task, and closes at once on task done; what was open on it is withdrawn with it", async () => {
		const { service, ports } = world();
		const task = ports.service.newTask({
			title: "定時の確認",
			ephemeral: true,
		});
		const raised = await viaSocket(
			service,
			[
				"escalation",
				"new",
				"--task",
				String(task.id),
				"--title",
				"確認結果を出してよいか",
				"--body",
				BRIEF,
			],
			undefined,
		);
		expect(raised.message).not.toMatch(/is ephemeral/u);
		ports.service.observe();
		const open = ports.service.escalations()[0]!;
		expect(open.draft).toBeUndefined();
		const done = await viaSocket(
			service,
			["task", "done", String(task.id), "--body", BRIEF],
			coordinator,
		);
		expect(done.message).toMatch(/^%\d+ .*を(すぐに)?閉じました/u);
		expect(ports.service.task(task.id)).toBeUndefined();
		// What was open on it goes with it.
		expect(ports.service.escalation(open.id)?.withdrawn?.note).toBe(
			TASK_CLOSED_NOTE,
		);
	});
});

describe("the leader's housekeeping: task drop, never a close without the workflow", () => {
	function world() {
		const { service, ports } = setup();
		ports.conversations.get("aaaa1111-0000")!.pending = [];
		ports.service.assign("bbbb2222-0000");
		(ports as { orchestrator: TellPorts["orchestrator"] }).orchestrator = {
			...ports.orchestrator,
			isFork: (id: string) => id === "handler-0000",
		};
		return { service, ports };
	}
	const fork = callerFromOrigin("local\tscratch\thandler-0000");

	it("drops as the main leader (its subagents share its origin) or a fork, cards or not (#325); nobody closes without the workflow", async () => {
		const { service, ports } = world();
		ports.service.newTask({ title: "重複 A" });
		ports.service.newTask({ title: "重複 B" });
		ports.service.newTask({
			title: "C",
			issue: "https://github.com/acme/app/issues/5",
		});
		// task done closes nothing: it raises the done escalation, for the
		// person's 完了 — the main leader's too (each the task's draft; a
		// second beside it is a draft too: no draft blocks a raise).
		for (const [caller, id] of [
			[fork, 1],
			[coordinator, 2],
		] as const)
			expect(
				(
					await viaSocket(
						service,
						["task", "done", String(id), "--body", BRIEF],
						caller,
					)
				).message,
			).toMatch(/^完了を報告しました: !\d+/u);
		expect(
			(
				await viaSocket(
					service,
					["task", "done", "1", "--body", BRIEF],
					coordinator,
				)
			).message,
		).toMatch(/^完了を報告しました: !\d+/u);
		expect(ports.service.task(1)?.done).toBeUndefined();
		expect(
			(await viaSocket(service, ["task", "drop", "1"], coordinator)).message,
		).toMatch(/^%1 .*を外しました/u);
		// A fork is the leader: a task with no card is its to drop (#193).
		expect(
			(await viaSocket(service, ["task", "drop", "2"], fork)).message,
		).toMatch(/^%2 .*を外しました/u);
		// Its Issue unread: its workflow is not known yet; task done is
		// raised all the same, the state said at the report's head.
		expect(
			(
				await viaSocket(
					service,
					["task", "done", "3", "--body", BRIEF],
					coordinator,
				)
			).message,
		).toContain("工程はまだ決まっていません");
		// A task with a card, whoever is assigned, is any leader's
		// housekeeping: a fork drops it as the main leader does (#325).
		ports.items = [
			{
				item: {
					repo: "acme/app",
					number: 5,
					title: "C",
					url: "https://github.com/acme/app/issues/5",
				},
				kind: "issue",
				state: "open",
				assignedToMe: true,
				projects: [],
			},
		];
		ports.service.observe();
		expect(
			(await viaSocket(service, ["task", "drop", "3"], fork)).message,
		).toMatch(/^%3 .*を外しました/u);
		expect(ports.service.tasks()).toEqual([]);
	});

	it("task cleanup — the one command that discards a held cleanup's leftovers — is the leader's or the person's (no agent), never a member's", async () => {
		const { service, ports } = world();
		const task = ports.service.newTask({ title: "移行" });
		const member = callerFromOrigin("local\tscratch\tdddd4444-0000");
		await expect(
			viaSocket(
				service,
				["task", "cleanup", String(task.id), "--discard"],
				member,
			),
		).rejects.toThrow(/task cleanup はリーダーかマスターが実行します/u);
		// The person's own terminal and the leader reach the orchestrator,
		// which refuses a task whose cleanup holds nothing.
		for (const caller of [undefined, coordinator, fork])
			await expect(
				viaSocket(
					service,
					["task", "cleanup", String(task.id), "--discard"],
					caller,
				),
			).rejects.toThrow(/後片付けは止まっていない/u);
	});

	it("the leader's task done on a task with stopped agents goes to --agent, else to its primary member; with neither it asks for --agent", async () => {
		const { service, ports } = world();
		const task = ports.service.newTask({ title: "移行" });
		ports.service.bindTask(
			task.id,
			["dddd4444-0000", "eeee5555-0000"],
			"secondary",
		);
		// No primary member: nothing is chosen for the caller, the contact
		// is asked for by name.
		await expect(
			viaSocket(
				service,
				["task", "done", String(task.id), "--body", BRIEF],
				coordinator,
			),
		).rejects.toThrow(/--agent を付けてください: .*タスクに主担当はいません/u);
		// The primary member is the contact when it is not named.
		ports.service.choosePrimary(task.id, "eeee5555-0000");
		const done = await viaSocket(
			service,
			["task", "done", String(task.id), "--body", BRIEF],
			coordinator,
		);
		expect(done.message).toMatch(/^完了を報告しました: !\d+/u);
		const first = ports.service
			.escalations()
			.filter((one) => one.taskId === task.id)
			.at(-1)!;
		expect(first.agentId).toBe("eeee5555-0000");
		ports.service.withdraw(first.id, undefined);
		const named = await viaSocket(
			service,
			[
				"task",
				"done",
				String(task.id),
				"--agent",
				"dddd4444-0000",
				"--body",
				BRIEF,
			],
			coordinator,
		);
		expect(named.message).toMatch(/^完了を報告しました: !\d+/u);
		expect(
			ports.service
				.escalations()
				.filter((one) => one.taskId === task.id)
				.at(-1)!.agentId,
		).toBe("dddd4444-0000");
	});
});

/** How a fake records the model a start passes: only `--model` chose one. */
function startModel(model: StartModel | undefined): string {
	if (model === undefined) return "";
	return ` model ${model.name}${model.chosen ? " (chosen)" : " (carried on)"}`;
}

describe("devhub --tell while DevHub quits", () => {
	afterEach(() => {
		resetLifecycleForTests();
		vi.restoreAllMocks();
	});

	it("refuses a change, saying why, and still answers a reading", async () => {
		const { service } = setup();
		vi.spyOn(console, "log").mockImplementation(() => undefined);
		// DevHub held in its shutdown's first step (`shell/lifecycle.ts`).
		void shutdown(
			{
				stopping: [{ name: "held", run: () => new Promise(() => undefined) }],
				stopped: [],
			},
			{
				deadlineMs: 60_000,
				setTimer: () => undefined,
				clearTimer: () => undefined,
			},
		);
		const parsed = parseTellArguments(["task", "new", "--title", "A"]);
		if (parsed.kind !== "tell") throw new Error(JSON.stringify(parsed));
		await expect(service.run(parsed.command, undefined)).rejects.toThrow(
			"DevHub は終了中なので、何も変えていません。起動してからもう一度実行してください。",
		);
		await expect(
			service.run({ verb: "workspace-list" }, undefined),
		).resolves.toBeDefined();
	});
});

describe("the group chat from the command line (docs/group-chat.md)", () => {
	const A = "aaaa1111-0000";
	const B = "dddd4444-0000";
	const asA = callerFromOrigin(`local\tw1\t${A}`);

	function grouped() {
		const { service, ports, conversation } = setup();
		ports.spaces[0] = workspace({
			agents: [
				agent({ status: "idle" }),
				agent({ id: B, name: "Codex 1", kind: "codex", status: "idle" }),
			],
		});
		const delivered: ((result: DeliveryResult) => void)[] = [];
		const groups = new GroupService(
			{
				agents: () =>
					[A, B].map((id) => ({
						id,
						name: id,
						workspaceId: "w1",
						status: "idle",
						presentation: "gui" as const,
						orchestrators: false,
						kind: id === A ? "claude" : "codex",
						contextKey: "s:0",
					})),
				workspaceName: () => "app",
				transcript: () => Promise.resolve(EMPTY_TRANSCRIPT),
				queue: (_agentId, _text, done) => {
					delivered.push(done);
					return `i${String(delivered.length)}`;
				},
				withdraw: () => {},
				failed: () => {},
				changed: () => {},
				budget: () => 2,
			},
			groupsInMemory(),
		);
		ports.group = {
			ask: (callerId, handles) => groups.ask(callerId, handles),
			sendRefusal: (callerId, targetId) =>
				groups.sendRefusal(callerId, targetId),
			show: (workspaceId) => groups.wire(workspaceId),
		};
		groups.join("w1", A);
		groups.join("w1", B);
		const [ha, hb] = groups.state("w1").members.map((one) => one.handle);
		return {
			service,
			ports,
			conversation,
			groups,
			delivered,
			ha: ha!,
			hb: hb!,
		};
	}

	it("parses group ask and group show", () => {
		expect(
			parseTellArguments(["group", "ask", "codex-b", "claude-a"]),
		).toMatchObject({
			kind: "tell",
			command: { verb: "group-ask", handles: ["codex-b", "claude-a"] },
		});
		expect(parseTellArguments(["group", "show"])).toMatchObject({
			kind: "tell",
			command: { verb: "group-show" },
		});
		expect(parseTellArguments(["group", "ask"])).toMatchObject({
			kind: "invalid",
			message: expect.stringMatching(/<handle> を付けてください/),
		});
	});

	it("answers group ask from the caller's identity, only during its own group turn", async () => {
		const { service, groups, delivered, ha, hb } = grouped();
		await expect(
			service.run({ verb: "group-ask", handles: [hb] }, asA),
		).rejects.toThrow(/グループの番の中でだけ/);
		await expect(
			service.run({ verb: "group-ask", handles: [hb] }, coordinator),
		).rejects.toThrow(/not a member of a group/);
		groups.send("w1", `@${ha} 設計を見て`);
		delivered[0]!({ kind: "written", written: 1 });
		const answer = await service.run({ verb: "group-ask", handles: [hb] }, asA);
		expect(answer.message).toContain(`queued: ${hb} speaks after your turn`);
		const shown = await service.run({ verb: "group-show" }, asA);
		expect(shown.message).toContain(`answering: ${ha} (`);
		// Its ask waits on its turn's end; the round's budget is spent now.
		expect(shown.message).toContain("この回の残り予算: 1");
		expect(shown.message).toContain("設計を見て");
	});

	it("refuses agent send between two members, naming group ask; any other agent send is as before", async () => {
		const { service, conversation } = grouped();
		await expect(
			service.run({ verb: "agent-send", agent: "Codex 1", text: "hi" }, asA),
		).rejects.toThrow(/group ask/);
		await service.run(
			{ verb: "agent-send", agent: "Claude 1", text: "from outside" },
			coordinator,
		);
		expect(conversation.submitted).toEqual(["from outside"]);
	});
});
