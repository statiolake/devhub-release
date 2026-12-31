/**
 * DevHub's side of `devhub --tell`, faked (`FakePorts`): Workspaces, Agents and
 * their conversations a test can read and change, over the real Orchestrator's
 * service; and the ways a command line reaches `TellService`. Shared by the tests
 * of the service and of each verb (`verbs/`).
 */

import { RUNS_ON } from "../../../model/conversation.js";
import type { MemberResume } from "../../orchestrator/memberWords.js";
import type { SubmitOutcome } from "../../agent/conversation/handle.js";
import { anExecResult } from "../../runtime/runtime.testKit.js";
import { HandClock } from "../../../model/clock.testKit.js";
import { aGroupWire } from "../../../ipc/group.testKit.js";
import {
	aPendingRequest,
	aQuestion,
	aRequestChoice,
	aUserEntry,
	anAssistantEntry,
	aTurnEndEntry,
} from "../../../model/conversation.testKit.js";
import { isTestSupport } from "../../../model/testSupport.testKit.js";
import type { TokenQuery, TokenReport } from "../../../model/tokenUsage.js";
import type { WorkspaceRepository } from "../../../model/workspaceRepository.js";
import type { PastSession } from "../../../model/pastSession.js";
import {
	type GitHubStanding,
	GITHUB_IDLE,
} from "../../../model/githubHealth.js";
import type {
	ChildAnswer,
	ChildAgentRequest,
} from "../../shell/childAgents.js";
import {
	type AgentId,
	agentProfileId,
	sessionId,
	type TaskId,
	type WorkspaceId,
} from "../../../model/ids.js";
import { workspaceRoot } from "../../../model/location.js";
import type { Agent } from "../../../model/agent.js";
import type { AgentProfileKind } from "../../../model/agentProfile.js";
import { anAgentId, aWorkspaceId } from "../../../model/ids.testKit.js";
import {
	type CloseAnswers,
	type ClosedWorkspace,
	type StoppedAgent,
	leaveToClose,
} from "../../shell/answeredCloses.js";
import { knownItem } from "../../../model/github.testKit.js";
import {
	type KnownItem,
	gitHubItemUrl,
	parseGitHubItemUrl,
} from "../../../model/github.js";
import { type AgentSaid, SaidAgents } from "../../../model/agents.testKit.js";
import type { AgentMovesPort } from "../../agent/agentMoves.js";
import { serviceWith } from "../../orchestrator/servicePorts.testKit.js";
import type { AsideOutcome } from "../../../model/aside.js";
import {
	newLoop,
	type LoopRequest,
	type LoopSetter,
	type ShownLoop,
} from "../../../model/agentLoop.js";
import { type CheckoutAnswer, readCheckout } from "../../shell/gitReadings.js";
import { ResumeFolders } from "../../orchestrator/resumeFolders.js";
import type { SettingsProblem } from "../../../model/settingsProblems.js";
import type { DeclaredRules } from "../../extensionHosts/workspaceSettings.js";
import { readdirSync, readFileSync } from "node:fs";
import type { SessionContext } from "../../orchestrator/sessionContext.js";
import { parseControlRequest } from "../protocol.js";
import { tellFromWords } from "./request.js";
import type {
	EntryId,
	PendingRequest,
	RequestAnswer,
	RequestId,
	TranscriptEntry,
} from "../../../model/conversation.js";
import type { Usage } from "../../../model/usage.js";
import { tellCaller, type TellCaller } from "./caller.js";
import { parsePaneOrigin } from "../../../model/paneOrigin.js";
import {
	type TellPorts,
	type IssueAction,
	type TellWorkspace,
	type WorkspaceOpener,
} from "./ports.js";
import { type IssueAssignRequest } from "../../shell/issueAssignments.js";
import { type TellConversation } from "./conversation.js";
import {
	type TellSwitchedProfile,
	type TellProfile,
} from "../../shell/agentProfiles.js";
import { TellService } from "./service.js";
import type { BeyondHost } from "./beyondHost.js";
import { Refusal } from "../../../model/refusal.js";
import type { TellCommand } from "./command.js";
import type { StartCommand } from "./call.js";
import type { PaneCaller } from "../../pane/paneCall.js";
import { TaskStore } from "../../orchestrator/taskStore.js";
import {
	chosenOver,
	type RunsOn,
	runsOnOf,
	type StartRunsOn,
} from "../../../model/agentModel.js";
import type { UsageReport } from "../../shell/usageLimits.js";
import { fixtureReport } from "./tokens.testKit.js";
import type { OrchestratorService } from "../../orchestrator/orchestratorService.js";
import type { OwnFailure } from "../../orchestrator/ownFailures.js";
import { DEFAULT_ORCHESTRATOR } from "../../../model/config.testKit.js";
import type { OrchestratorConfig } from "../../../model/configTables/orchestrator.js";
import type { AttachmentFile } from "../../orchestrator/attachments.js";
import type {
	AgentGoal,
	GoalControls,
	GoalRequest,
} from "../../../model/goal.js";
import { fakeOf, unasked } from "../../../model/fake.testKit.js";
import {
	landingTab,
	tabOrder,
	type SidebarRow,
} from "../../../model/sidebarOrder.js";
import type { ExecRequest, Runtime } from "../../runtime/runtime.js";
import { CHECKOUT_ARGUMENTS } from "../../shell/folderInGit.js";
import { type GitCommand, gitIn } from "../../shell/git.js";
import {
	type MachineFolder,
	type MachineId,
	THIS_MACHINE,
} from "../../../model/machineId.js";

/** A body that stands on its own as far as the command line checks. */
export const BRIEF =
	"## 決めてほしいこと\n?\n\n## マスターに聞く理由\n本番のデータが変わり、取り消せない\n\n## 実行結果\nテストがすべて通った\n\n```svg\n<svg></svg>\n```";

function spaceName(
	spaces: readonly { readonly id: string; readonly name: string }[],
	id: string,
): string {
	return spaces.find((one) => one.id === id)?.name ?? id;
}

/** The caller's Agent, a person's own at work, as a test says otherwise. */
export function agent(said: Partial<AgentSaid> = {}): AgentSaid {
	const kind = said.presentation === "tui" ? "custom" : "claude";
	return {
		id: anAgentId("aaaa1111-0000-4000-8000-000000000000"),
		name: "Claude 1",
		workspaceId: aWorkspaceId("f0000000-0000-4000-8000-000000000001"),
		profileId: "claude",
		kind,
		status: "working",
		managed: false,
		...said,
	};
}

/** Whether `row` of the Sidebar is this Workspace's: its own, or an Agent's of it. */
function holds(space: SaidWorkspace, row: SidebarRow): boolean {
	return row.kind === "workspace"
		? row.workspaceId === space.id
		: space.agents.some((one) => one.id === row.agentId);
}

/**
 * The git of a Workspace's machine, answering of the folder its row stands
 * for: a worktree's, a clone's with or without an `origin`, or no
 * repository's.
 */
function gitOf(space: SaidWorkspace): GitCommand {
	const { root, worktreeOf, repositoryUrl, branch } = space;
	const common = `${worktreeOf ?? root}/.git`;
	const said = (code: number, stdout: string, stderr = "") =>
		Promise.resolve(anExecResult({ code, stdout, stderr }));
	return {
		git: "git",
		trust: { trusted: () => Promise.resolve(true), held: () => undefined },
		runtime: fakeOf<Runtime>("Runtime", {
			id: "local",
			environment: () => Promise.resolve({}),
			exec: ({ argv }: ExecRequest) => {
				if (repositoryUrl === undefined && branch === undefined)
					return said(
						128,
						"",
						"fatal: not a git repository (or any of the parent directories): .git\n",
					);
				const args = argv.slice(1);
				if (args.join(" ") === CHECKOUT_ARGUMENTS.join(" "))
					return said(
						0,
						`\n${worktreeOf === undefined ? common : `${common}/worktrees/${root.slice(root.lastIndexOf("/") + 1)}`}\n${common}\nfalse\n`,
					);
				if (args.join(" ") === "remote")
					return said(0, repositoryUrl === undefined ? "" : "origin\n");
				throw new Error(`this git is not asked ${args.join(" ")}`);
			},
		}),
	};
}

export type SaidWorkspace = Omit<
	TellWorkspace,
	"agents" | "managed" | "repository" | "repositoryAge"
> &
	Partial<Pick<TellWorkspace, "managed" | "repositoryAge">> & {
		readonly agents: readonly AgentSaid[];
		/** Its checkout, of which the clone is the main one. */
		readonly branch?: string | undefined;
		readonly worktreeOf?: string | undefined;
		readonly repositoryUrl?: string | undefined;
		/** What is known of it past those. */
		readonly github?: Partial<WorkspaceRepository>;
	};

function repositoryOf(space: SaidWorkspace): WorkspaceRepository {
	const { id, root, branch, worktreeOf, repositoryUrl, github } = space;
	return {
		workspaceId: id,
		...(branch === undefined ? {} : { branch }),
		...(branch === undefined && repositoryUrl === undefined
			? {}
			: { mainWorktree: worktreeOf ?? root, worktree: root }),
		...(repositoryUrl === undefined ? {} : { repositoryUrl }),
		...github,
	};
}

export function workspace(
	overrides: Partial<SaidWorkspace> = {},
): SaidWorkspace {
	return {
		id: aWorkspaceId("f0000000-0000-4000-8000-000000000001"),
		name: "app",
		root: workspaceRoot("/src/app"),
		machine: THIS_MACHINE,
		scratch: false,
		selected: true,
		branch: "12-fix",
		agents: [agent()],
		...overrides,
	};
}

export const question: PendingRequest = aPendingRequest({
	id: "req-1" as RequestId,
	subject: {
		kind: "question",
		questions: [
			aQuestion({
				id: "Which database?",
				header: "Database",
				text: "Which database?",
				options: [
					{ label: "Postgres", description: "", preview: undefined },
					{ label: "SQLite", description: "small", preview: undefined },
				],
				allowsOther: true,
			}),
		],
	},
});

export const permission: PendingRequest = aPendingRequest({
	id: "req-2" as RequestId,
	subject: {
		kind: "tool",
		tool: "Bash",
		title: "Bash: rm -rf build",
		input: {},
		reason: undefined,
	},
	choices: [aRequestChoice({ id: "allow", label: "Allow", tone: "allow" })],
});

export class FakeConversation implements TellConversation {
	submitted: string[] = [];
	answered: { request: string; answer: RequestAnswer }[] = [];
	interrupted = 0;
	pending: PendingRequest[] = [question, permission];
	state = "running";
	log: TranscriptEntry[] = [
		aUserEntry({
			id: "e1" as EntryId,
			text: "do it",
			origin: "person",
			rewindable: true,
		}),
		anAssistantEntry({
			id: "e2" as EntryId,
			blocks: [{ kind: "text", markdown: "On it." }],
		}),
		aTurnEndEntry({ id: "e3" as EntryId, outcome: "completed" }),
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
		return Promise.resolve<SubmitOutcome>(
			this.state === "idle" ? "written" : "waits",
		);
	}
	interrupt() {
		this.interrupted += 1;
		return Promise.resolve();
	}
	answer(request: string, answer: RequestAnswer) {
		this.answered.push({ request, answer });
		return Promise.resolve();
	}
	asides: { question: string; by: string }[] = [];
	outcome: AsideOutcome = { kind: "answered", answer: "config.toml" };
	aside(question: string, by: string) {
		this.asides.push({ question, by });
		return Promise.resolve(this.outcome);
	}
	controls: GoalControls | undefined = {
		by: "cli",
		pause: true,
		budget: true,
	};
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
	standing: ShownLoop | undefined = undefined;
	loopNow() {
		return this.standing;
	}
	loops: { request: LoopRequest; by: LoopSetter }[] = [];
	loop(request: LoopRequest, by: LoopSetter) {
		this.loops.push({ request, by });
		if (request.kind === "set")
			this.standing = {
				...newLoop(
					request,
					by,
					sessionId("s1"),
					{ maxRuns: 100, maxDays: 7 },
					Date.now(),
				),
				due: false,
				limit: undefined,
			};
		if (request.kind === "stop") this.standing = undefined;
		return Promise.resolve();
	}
}

/** What answers `devhub --tell`, file by file: its path from here, its text. */
export function tellSources(): ReadonlyMap<string, string> {
	const here = new URL("./", import.meta.url);
	return new Map(
		readdirSync(here, { recursive: true, encoding: "utf8" })
			.filter((name) => name.endsWith(".ts") && !isTestSupport(name))
			.map((name) => [name, readFileSync(new URL(name, here), "utf8")]),
	);
}

export class FakePorts implements TellPorts {
	calls: string[] = [];
	moves: AgentMovesPort = { mark: () => 0, after: () => Promise.resolve() };
	/** No groups unless a test gives some (the group tests use the real service). */
	group: TellPorts["group"] = {
		ask: () => {
			throw new Error("you are not a member of a group");
		},
		sendRefusal: () => undefined,
		wire: (workspaceId) =>
			aGroupWire({ workspaceId, left: 2, budget: 2, unread: false }),
	};
	/** The children asked for (`agent child`), and what each answers. */
	childrenAsked: ChildAgentRequest[] = [];
	childAnswer: Promise<ChildAnswer> = Promise.resolve({
		name: "child",
		outcome: { kind: "answered", text: "done" },
	});
	/** The children whose answer goes to their parent as a message. */
	childrenTold: string[] = [];
	children: TellPorts["children"] = {
		start: (request) => {
			this.childrenAsked.push(request);
			return Promise.resolve({
				id: anAgentId("dddd4444-0000-4000-8000-000000000000"),
				name: request.name ?? "child",
				answer: this.childAnswer,
			});
		},
		tellParent: (parentId) => {
			this.childrenTold.push(parentId);
		},
	};
	runsOver: TellPorts["runsOver"] = () => ({});
	/** What each agent made was said to be for (`DEVHUB_CONTEXT`), in order. */
	contexts: (SessionContext | undefined)[] = [];
	queued: [string, string][] = [];
	conversations = new Map<string, FakeConversation>();
	#spaces: SaidWorkspace[] = [
		workspace(),
		workspace({
			id: aWorkspaceId("f0000000-0000-4000-8000-00000000005c"),
			name: "Scratch",
			root: workspaceRoot("/scratch/today"),
			scratch: true,
			selected: false,
			branch: undefined,
			agents: [
				agent({
					id: anAgentId("bbbb2222-0000-4000-8000-000000000000"),
					name: "Coordinator",
					workspaceId: aWorkspaceId("f0000000-0000-4000-8000-00000000005c"),
				}),
				agent({
					id: anAgentId("cccc3333-0000-4000-8000-000000000000"),
					name: "Shell",
					workspaceId: aWorkspaceId("f0000000-0000-4000-8000-00000000005c"),
					presentation: "tui",
					status: "idle",
				}),
			],
		}),
	];
	get spaces(): SaidWorkspace[] {
		return this.#spaces;
	}
	set spaces(spaces: SaidWorkspace[]) {
		this.#spaces = spaces;
		this.changed();
	}
	/** Every change of the open Workspaces and their Agents, as it is made. */
	protected changed(): void {}
	/** The clock the board reads; tests move it with `advance`. */
	clock = new HandClock(0);
	/** What the orchestrator was sent, as `[agentId, text]`. */
	delivered: [string, string][] = [];
	github: GitHubStanding = GITHUB_IDLE;
	/** What the invariant reads: the items GitHub gave, undefined until read. */
	items: KnownItem[] | undefined = undefined;
	/** The cards read on demand (`onDemandItems`). */
	cards: KnownItem[] = [];
	/** The on-demand read of one card (`readCards`); here: an open one. */
	readCard: (url: string) => Promise<unknown> = () => Promise.resolve();
	/** Off: a read leaves the card unread (a test of what is done unread). */
	readsOpen = true;
	/** What a read of `url` leaves when the test's own read left nothing: an open card. */
	private readOpen(url: string): void {
		const found = parseGitHubItemUrl(url);
		if (found !== undefined)
			this.cards.push(
				knownItem(url, {
					title: `#${String(found.number)}`,
					assignedToMe: false,
					assignees: [],
				}),
			);
	}
	/** `[orchestrator.github] workflows` (with acme/7 registered); absent: none. */
	workflows: OrchestratorConfig["github"]["workflows"] = undefined;
	/** The `[orchestrator] events` filter, when a test sets one. */
	events: readonly string[] | undefined = undefined;
	/** The service's store: setup that closes a task without the evaluator. */
	readonly store = TaskStore.inMemory();
	/** DevHub's own failures on the アプリ内通知, by key (`report` / `resolve`). */
	readonly notices = new Map<string, OwnFailure>();
	readonly service = serviceWith(this.clock, {
		report: (key, failure) => {
			this.notices.set(key, failure);
		},
		resolve: (key) => {
			this.notices.delete(key);
		},
		invariant: () => ({
			items: this.items,
			cards: this.cards,
		}),
		store: this.store,
		workspaceAt: ({ machine, root }) =>
			this.spaces.find((one) => one.machine === machine && one.root === root)
				?.id,
		agents: () =>
			this.spaces.flatMap((space) =>
				space.agents.map((one) => ({ ...one, workspaceId: space.id })),
			),
		workspaceLabel: (id) => spaceName(this.spaces, id),
		workspaceToken: (id) => spaceName(this.spaces, id),
		readCard: async (item) => {
			const url = gitHubItemUrl(item);
			await this.readCard(url);
			const known = [...this.cards, ...(this.items ?? [])].some(
				(one) => gitHubItemUrl(one) === url,
			);
			if (!known && this.readsOpen) this.readOpen(url);
		},
		settings: () => ({
			...DEFAULT_ORCHESTRATOR,
			fork_deliveries: false,
			...(this.events === undefined ? {} : { events: this.events }),
			github: {
				...DEFAULT_ORCHESTRATOR.github,
				...(this.workflows === undefined
					? {}
					: { projects: ["acme/7"], workflows: this.workflows }),
			},
		}),
		deliver: (agentId, { text }) => {
			this.delivered.push([agentId, text]);
			return { kind: "written", written: 0 };
		},
		publish: () => undefined,
		// Tests start on; a launch starts off (`mode.ts`).
		mode: "full",
	});
	focusedOrchestrator = false;
	/** What each raise and ask attached, as the ports were handed it. */
	readonly attached: (readonly AttachmentFile[])[] = [];
	/** The starts `run_background` accepted, none carried out until `carryOut`. */
	readonly accepted: StartCommand[] = [];
	readonly orchestrator: OrchestratorService = this.service;
	readonly taskStore = this.store;
	readonly orchestratorRow: TellPorts["orchestratorRow"] = {
		github: () => this.github,
		configuredRoot: () => "/Users/me/orchestrator",
		start: (request) => {
			this.calls.push(`orchestrator-start ${request.root}`);
			this.service.startLeading(
				anAgentId("bbbb2222-0000-4000-8000-000000000000"),
				request.prompt,
			);
			return Promise.resolve(anAgentId("bbbb2222-0000-4000-8000-000000000000"));
		},
		focus: () => {
			this.focusedOrchestrator = true;
			return Promise.resolve();
		},
	};
	forks: TellPorts["forks"] = this.service.leaderTurns;
	readonly endedTaskAgents: TellPorts["endedTaskAgents"] = {
		sessionGone: (agentId, sessionId) => {
			this.store.sessionGone(agentId, sessionId);
		},
		folderGone: (agentId, folder, gone) => {
			this.store.folderGone(agentId, folder, gone);
		},
	};
	readonly escalationFolders: TellPorts["escalationFolders"] = {
		withFiles: (markdown, _id, _agents, attachments = []) => {
			this.attached.push(attachments);
			return markdown;
		},
	};
	constructor() {
		this.service.memberWords.runBackground = (_task, start) => {
			this.accepted.push(start);
		};
		this.conversations.set(
			"aaaa1111-0000-4000-8000-000000000000",
			new FakeConversation(),
		);
	}
	readonly #open = new SaidAgents();
	workspaces() {
		const open = this.#open.as(this.spaces.flatMap((space) => space.agents));
		let at = 0;
		return this.spaces.map((space) => ({
			id: space.id,
			name: space.name,
			root: space.root,
			machine: space.machine,
			scratch: space.scratch,
			...(space.orchestrator === undefined
				? {}
				: { orchestrator: space.orchestrator }),
			managed: space.managed ?? false,
			selected: space.selected,
			repository: repositoryOf(space),
			repositoryAge: space.repositoryAge ?? {},
			agents: open.slice(at, (at += space.agents.length)),
		}));
	}
	drawn({ status, unread }: Agent): ReturnType<TellPorts["drawn"]> {
		return { status, unread };
	}
	profileRunsOn(profileId: string): RunsOn {
		return runsOnOf(this.profiles().find((one) => one.id === profileId) ?? {});
	}
	/** Which agent runs which session. */
	running = new Map([
		["sess-1234", anAgentId("aaaa1111-0000-4000-8000-000000000000")],
	]);
	sessionAgent(session: string) {
		return Promise.resolve(this.running.get(session));
	}
	agentNow(name: string) {
		return this.orchestrator.tasks.agentNow(name);
	}
	profiles(): TellProfile[] {
		return [
			{
				id: agentProfileId("claude"),
				displayName: "Claude",
				kind: "claude",
				presentation: "gui",
			},
			{
				id: agentProfileId("codex"),
				displayName: "Codex",
				kind: "codex",
				presentation: "gui",
			},
			// A profile with no GUI: a custom command DevHub cannot read.
			{
				id: agentProfileId("cursor"),
				displayName: "Cursor",
				kind: "custom",
				presentation: "tui",
			},
		];
	}
	missing = new Map<string, string>([
		["cursor", "DevHub could not find cursor-agent on this Mac."],
	]);
	profileProblem(profileId: string, workspaceId: WorkspaceId | undefined) {
		this.calls.push(`profile-problem ${profileId} ${workspaceId ?? "-"}`);
		return Promise.resolve(this.missing.get(profileId));
	}
	actions: IssueAction[] = [
		{
			id: "issue_assignment",
			display_name: "Work on the Issue",
			template: "このIssueを読み、実装をしてください。\n{{ISSUE_URL}}\n",
		},
		{
			id: "review",
			display_name: "Review it",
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
	rules: DeclaredRules = { declared: [] };
	settingsRules() {
		return this.rules;
	}
	/** `settings check --workspace`: what each Workspace's tree could not give. */
	treeProblems = new Map<string, readonly SettingsProblem[]>();
	workspaceSettingsProblems(workspace: string) {
		return Promise.resolve(this.treeProblems.get(workspace) ?? []);
	}
	resetAgentName(agentId: AgentId) {
		this.calls.push(`reset-name ${agentId}`);
		return Promise.resolve();
	}
	manageAgent(agentId: AgentId) {
		this.calls.push(`managed ${agentId} true`);
		this.spaces = this.spaces.map((space) => ({
			...space,
			agents: space.agents.map((one) =>
				one.id === agentId ? { ...one, managed: true } : one,
			),
		}));
		return Promise.resolve();
	}

	setAgentMeta(agentId: AgentId, key: string, value: string | undefined) {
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
		machine: MachineId,
		worktree: string | undefined,
		opener: WorkspaceOpener,
		folderName?: string,
	) {
		this.calls.push(
			`open ${path} ${machine} ${worktree ?? "-"}${opener === "orchestrator" ? " managed" : " person's"}${folderName === undefined ? "" : ` in ${folderName}`}`,
		);
		return Promise.resolve(
			aWorkspaceId("f0000000-0000-4000-8000-000000000001"),
		);
	}
	/**
	 * What git's answer comes to where a test says so (a timeout, a host
	 * down); else read, as DevHub reads it, of a git that stands where the
	 * row says (`gitOf`).
	 */
	checkouts = new Map<string, CheckoutAnswer>();
	checkoutAsked: string[] = [];
	/** git's answer for a folder no Workspace has open, by its path. */
	folderCheckouts = new Map<string, CheckoutAnswer>();
	checkoutAt({ root }: MachineFolder): Promise<CheckoutAnswer> {
		this.checkoutAsked.push(root);
		return Promise.resolve(
			this.folderCheckouts.get(root) ?? { kind: "not", why: "no-repository" },
		);
	}
	checkoutOf(workspaceId: WorkspaceId): Promise<CheckoutAnswer> {
		this.checkoutAsked.push(workspaceId);
		const set = this.checkouts.get(workspaceId);
		if (set !== undefined) return Promise.resolve(set);
		const space = this.spaces.find((one) => one.id === workspaceId);
		return space === undefined
			? Promise.resolve({
					kind: "unknown",
					reason: `no workspace ${workspaceId} is open`,
				})
			: readCheckout(gitIn(gitOf(space), space.root));
	}
	/** What a look at a Workspace finds, by its id. */
	found: Record<string, Partial<SaidWorkspace>> = {};
	lookAtWorkspace(workspaceId: WorkspaceId) {
		this.spaces = this.spaces.map((space) =>
			space.id === workspaceId
				? { ...space, ...this.found[workspaceId] }
				: space,
		);
		return Promise.resolve();
	}
	manageWorkspace(workspaceId: WorkspaceId) {
		this.calls.push(`workspace-managed ${workspaceId} true`);
		this.spaces = this.spaces.map((space) =>
			space.id === workspaceId ? { ...space, managed: true } : space,
		);
		return Promise.resolve();
	}
	createAgent(
		workspaceId: WorkspaceId,
		profileId: string,
		runsOn: RunsOn,
		name?: string,
		context?: SessionContext,
	) {
		this.contexts.push(context);
		// How it is shown is its profile's kind's: logged as such.
		const presentation = this.profiles().find(
			(one) => one.id === profileId,
		)?.presentation;
		this.calls.push(
			`create ${workspaceId} ${profileId} ${presentation ?? "-"}${startRunsOn(chosenOver(runsOn))}${name === undefined ? "" : ` name ${name}`}`,
		);
		return Promise.resolve(anAgentId("new-agent"));
	}
	awaitingTrust: { readonly agent: Agent }[] = [];
	startsAwaitingTrust() {
		return this.awaitingTrust;
	}
	renameAgent(agentId: AgentId, name: string) {
		this.calls.push(`rename ${agentId} ${name}`);
		return Promise.resolve();
	}
	queueText({ agentId, text }: MemberResume) {
		this.queued.push([agentId, text]);
	}
	prepares: string[] = [];
	prepareIssue(request: IssueAssignRequest) {
		this.prepares.push(gitHubItemUrl(request.item));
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
			workspaceId: aWorkspaceId("f0000000-0000-4000-8000-000000000001"),
			agentId: request.editorOnly ? undefined : anAgentId("issue-agent"),
		});
	}
	conversation(agentId: AgentId) {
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
	usageReport: UsageReport = { clis: [] };
	usage(): UsageReport {
		this.calls.push("usage");
		return this.usageReport;
	}
	tokenQueries: TokenQuery[] = [];
	tokenReport: TokenReport = fixtureReport();
	tokens(query: TokenQuery): Promise<TokenReport> {
		this.tokenQueries.push(query);
		return Promise.resolve(this.tokenReport);
	}
	/** The `pane` / `term` lines forwarded, with who asked them. */
	paneRuns: {
		name: string;
		words: readonly string[];
		caller: PaneCaller;
	}[] = [];
	/** What an ssh host asked past itself; `beyondHostWord` is the answer. */
	readonly beyondHostAsked: BeyondHost[] = [];
	beyondHostWord: "yes" | "no" = "yes";
	readonly askBeyondHost = (asked: BeyondHost): Promise<void> => {
		this.beyondHostAsked.push(asked);
		return this.beyondHostWord === "yes"
			? Promise.resolve()
			: Promise.reject(new Refusal("the person said no"));
	};
	/** What the person says to a command on Agents not the caller's: the refusal, or nothing. */
	overRefused: Error | undefined;
	/** Each such question: who asks, of which Agents, in what words. */
	readonly overAsked: {
		by: PaneCaller["actor"];
		agents: string[];
		what: string;
	}[] = [];
	/** Each wait for a Workspace's panes: what for, and by whom. */
	readonly panesWaited: Parameters<TellPorts["panes"]["free"]>[] = [];
	/** Set: such a wait is given up, with this. */
	waitRefused: Refusal | undefined;
	readonly panes: TellPorts["panes"] = {
		free: (...asked) => {
			this.panesWaited.push(asked);
			return this.waitRefused === undefined
				? Promise.resolve()
				: Promise.reject(this.waitRefused);
		},
		permitOverAgents: (caller, agents, what) => {
			this.overAsked.push({
				by: caller.actor,
				agents: agents.map((one) => one.agentId),
				what: what("X"),
			});
			return this.overRefused === undefined
				? Promise.resolve()
				: Promise.reject(this.overRefused);
		},
		runWords: (name: string, words: readonly string[], caller: PaneCaller) => {
			this.paneRuns.push({ name, words, caller });
			return Promise.resolve({
				message: `${name} ran`,
				data: { name },
				output: false,
			});
		},
	};
	/** The rest a test gives where its verb reaches them, `Object.assign`ed. */
	readonly secrets: TellPorts["secrets"] = {
		store: unasked("TellPorts.secrets.store"),
		credentials: unasked("TellPorts.secrets.credentials"),
		ssh: unasked("TellPorts.secrets.ssh"),
		references: unasked("TellPorts.secrets.references"),
		migrate: unasked("TellPorts.secrets.migrate"),
		changed: () => undefined,
	};
	readonly extensions: TellPorts["extensions"] = unasked(
		"TellPorts.extensions",
	);
	readonly browser: TellPorts["browser"] = unasked("TellPorts.browser");
	readonly agentPictures: TellPorts["agentPictures"] = unasked(
		"TellPorts.agentPictures",
	);
	readonly machine: TellPorts["machine"] = unasked("TellPorts.machine");
	readonly keyTrace: TellPorts["keyTrace"] = unasked("TellPorts.keyTrace");
	readonly perfReport: TellPorts["perfReport"] = unasked(
		"TellPorts.perfReport",
	);
	readonly cpuProfile: TellPorts["cpuProfile"] = unasked(
		"TellPorts.cpuProfile",
	);
	/** What Stop answers, or the refusal it throws (the window's own words). */
	stopped: StoppedAgent | Error = { busy: false, retried: false };
	closeAgent(agentId: AgentId) {
		this.calls.push(`stop ${agentId}`);
		return this.stopped instanceof Error
			? Promise.reject(this.stopped)
			: Promise.resolve(this.stopped);
	}
	/** What Close Workspace answers; a close that went removes the row. */
	closed: ClosedWorkspace | Error = {
		kind: "closed",
		worktree: "none",
		busyTerminalProcesses: 0,
		discarded: [],
	};
	closedBy: CloseAnswers["by"] | undefined;
	async closeWorkspace(workspaceId: WorkspaceId, answers: CloseAnswers) {
		if (!(this.closed instanceof Error) && this.closed.kind === "closed")
			await leaveToClose(answers.by);
		const { folder, ends } = answers;
		this.closedBy = answers.by;
		this.calls.push(`close ${workspaceId} ${JSON.stringify({ folder, ends })}`);
		if (this.closed instanceof Error) return Promise.reject(this.closed);
		if (this.closed.kind === "closed") {
			const rows = tabOrder(this.spaces);
			const gone = this.spaces.find((one) => one.id === workspaceId);
			this.spaces = this.spaces.filter((one) => one !== gone);
			const landed =
				gone?.selected === true
					? landingTab(
							rows,
							{ kind: "workspace", workspaceId: gone.id },
							(row) => this.spaces.some((one) => holds(one, row)),
						)
					: undefined;
			if (landed !== undefined && landed.kind !== "orchestrator")
				this.spaces = this.spaces.map((one) =>
					holds(one, landed) ? { ...one, selected: true } : one,
				);
		}
		return Promise.resolve(this.closed);
	}
	restarted: { busy: boolean } | Error = { busy: false };
	restartAgent(agentId: AgentId) {
		this.calls.push(`restart ${agentId}`);
		return this.restarted instanceof Error
			? Promise.reject(this.restarted)
			: Promise.resolve(this.restarted);
	}
	/** What the switch of profile did besides the restart. */
	switched: TellSwitchedProfile = {
		conversation: "carried",
		runsOn: {},
		dropped: {},
	};
	switchProfile(agentId: AgentId, profileId: string) {
		this.calls.push(`switch ${agentId} ${profileId}`);
		return this.restarted instanceof Error
			? Promise.reject(this.restarted)
			: Promise.resolve({ ...this.restarted, ...this.switched });
	}
	/** The sessions `resumeSession` was asked to go on with, as listed. */
	resumed: PastSession[] = [];
	/** Each profile's earlier sessions, or why they could not be read. */
	past = new Map<string, readonly PastSession[] | Error>();
	pastSessions(workspaceId: WorkspaceId, profileId: string) {
		this.calls.push(`sessions ${workspaceId} ${profileId}`);
		const listed = this.past.get(profileId) ?? [];
		return listed instanceof Error
			? Promise.reject(listed)
			: Promise.resolve(listed);
	}
	resumeSession(
		workspaceId: WorkspaceId,
		profileId: string,
		session: PastSession,
		over?: StartRunsOn,
		context?: SessionContext,
	) {
		this.contexts.push(context);
		this.resumed.push(session);
		this.calls.push(
			`resume ${workspaceId} ${profileId} ${session.id}${startRunsOn(over)}`,
		);
		return Promise.resolve(anAgentId("resumed-agent"));
	}
	/** Listings of folders by `${scope} ${folder} ${profile}`. */
	pastIn = new Map<string, readonly PastSession[]>();
	pastSessionsIn(
		{ machine, root: folder }: MachineFolder,
		profileId: string,
		scope: "here" | "everywhere",
	) {
		this.calls.push(`sessions-in ${scope} ${machine}:${folder} ${profileId}`);
		return Promise.resolve(
			this.pastIn.get(`${scope} ${folder} ${profileId}`) ?? [],
		);
	}
	resumeSessionIn(
		{ machine, root: folder }: MachineFolder,
		profileId: string,
		session: PastSession,
		over?: StartRunsOn,
		context?: SessionContext,
	) {
		this.contexts.push(context);
		const worktree = session.worktree;
		this.calls.push(
			`resume-in ${machine}:${folder} ${profileId} ${session.id}${worktree === undefined ? "" : ` worktree ${worktree.path}${worktree.present ? "" : " (gone)"}`}${startRunsOn(over)}`,
		);
		// As the app does: the folder (or worktree) opens as an unselected
		// workspace in the Sidebar, with the new agent in it.
		const root = worktree?.path ?? folder;
		if (!this.spaces.some((one) => one.root === root))
			this.spaces = [
				...this.spaces,
				workspace({
					id: aWorkspaceId(`opened-${String(this.spaces.length)}`),
					name: root.slice(root.lastIndexOf("/") + 1),
					root: workspaceRoot(root),
					selected: false,
					agents: [agent({ id: anAgentId("resumed-agent"), name: "Claude 9" })],
				}),
			];
		return Promise.resolve(anAgentId("resumed-agent"));
	}
	/**
	 * Whether the CLI keeps a session, by id; unset, it does when a listing
	 * here has it.
	 */
	present = new Map<string, boolean>();
	#listedSession(session: string): PastSession | undefined {
		for (const listed of [...this.past.values(), ...this.pastIn.values()])
			if (!(listed instanceof Error)) {
				const found = listed.find((one) => one.id === session);
				if (found !== undefined) return found;
			}
		return undefined;
	}
	sessionPresent(
		{ machine, root: folder }: MachineFolder,
		profileId: string,
		session: string,
	) {
		this.calls.push(`present ${machine}:${folder} ${profileId} ${session}`);
		return Promise.resolve(
			this.present.get(session) ?? this.#listedSession(session) !== undefined,
		);
	}
	/** What a session switched to each profile goes on on. */
	switchedTo = new Map<string, StartRunsOn>();
	switchedOver(profileId: string) {
		return this.switchedTo.get(profileId) ?? {};
	}
	knownSession(_profileId: string, session: string) {
		const listed = this.#listedSession(session);
		return {
			...(listed?.meta === undefined ? {} : { meta: listed.meta }),
			...(listed?.managed === true ? { managed: true } : {}),
			...runsOnOf(listed ?? {}),
			...(listed?.liveAgentId === undefined
				? {}
				: { liveAgentId: listed.liveAgentId }),
		};
	}
	/** The real ones, over this test's Workspaces, profiles and disk. */
	folders = new ResumeFolders(this);
	/** What is on disk; anything else is absent. */
	paths = new Map<string, "directory" | "file">([
		["/src/app/src/main.ts", "file"],
		["/src/app/src", "directory"],
	]);
	/** How many times the filesystem was asked (`pathKind`). */
	pathsAsked = 0;
	pathKind(path: string): Promise<"directory" | "file" | "absent"> {
		this.pathsAsked += 1;
		return Promise.resolve(this.paths.get(path) ?? "absent");
	}
	/** Folders by another spelling (a symlink on the way): what each resolves to. */
	links = new Map<string, string>();
	/** Each `canonicalPath` asked, as `machine path`. */
	canonicalAsked: string[] = [];
	canonicalPath(path: string, machine: MachineId): Promise<string> {
		this.canonicalAsked.push(`${machine} ${path}`);
		return Promise.resolve(this.links.get(path) ?? path);
	}
	/** The worktrees DevHub removed, by folder: the clone each was of. */
	removed = new Map<string, string>();
	removedWorktree({ root: folder }: MachineFolder) {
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

export const coordinator = parsePaneOrigin(
	"local\tf0000000-0000-4000-8000-00000000005c\tbbbb2222-0000-4000-8000-000000000000",
);

export const waitsForAny = (service: TellService) =>
	viaSocket(service, ["agent", "wait", "--any", "--timeout", "1"], coordinator);

/**
 * GitHub read with Issues `numbers` of acme/app assigned to someone else
 * (`bob`): what the gate rule needs to let a gate wait on them.
 */
export function readElsewhere(
	ports: {
		items: KnownItem[] | undefined;
		service: { observe(): void };
	},
	...numbers: number[]
): void {
	ports.items = numbers.map((number) =>
		knownItem(`https://github.com/acme/app/issues/${String(number)}`, {
			title: `#${String(number)}`,
			assignedToMe: false,
			assignees: ["bob"],
		}),
	);
	ports.service.observe();
}

/** The Issue at `url` read as mine, in acme/7's 「Blocked」 lane, a waiting workflow state. */
export function readBlocked(
	ports: {
		items: KnownItem[] | undefined;
		workflows: OrchestratorConfig["github"]["workflows"];
		service: { observe(): void };
	},
	url: string,
): void {
	const number = Number(/(\d+)$/u.exec(url)![1]);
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
		knownItem(url, {
			title: `#${String(number)}`,
			assignedToMe: true,
			boards: [{ ref: "acme/7", lane: "Blocked" }],
		}),
	];
	ports.service.observe();
}

export function setup() {
	const ports = new FakePorts();
	let now = 0;
	// Something moves every half second.
	ports.moves = {
		mark: () => 0,
		after: (_mark, _ids, ms) => {
			now += Math.min(ms, 500);
			return Promise.resolve();
		},
	};
	const service = new TellService(ports, { now: () => now });
	return {
		ports,
		service,
		conversation: ports.conversations.get(
			"aaaa1111-0000-4000-8000-000000000000",
		)!,
		advance: (ms: number) => {
			now += ms;
		},
		now: () => now,
	};
}

/**
 * A command line, the way it reaches the app: the words as the `devhub`
 * command sends them in a `tell` control request, taken off the socket and
 * parsed there.
 */
export function viaSocket(
	service: TellService,
	given: readonly string[],
	caller: TellCaller | undefined,
) {
	const argv = given;
	const request = parseControlRequest(
		JSON.stringify({ kind: "tell", argv, cwd: "/", home: "/home/d" }),
	);
	if (request.kind !== "tell") throw new Error("not a tell request");
	const read = (files?: Readonly<Record<string, string>>) =>
		tellFromWords(request.argv, request.cwd, request.home, undefined, files);
	let words = read();
	// The files it names are read by the command, and sent.
	if (words.kind === "needs-files")
		words = read(
			Object.fromEntries(
				words.paths.map((path) => [path, readFileSync(path, "base64")]),
			),
		);
	if (words.kind !== "tell") throw new Error(JSON.stringify(words));
	return service.run(words.command, caller);
}

/**
 * The one start `run_background` accepted, carried out as DevHub does once
 * its limit allows: what came of it.
 */
export function carryOut(ports: FakePorts, service: TellService) {
	const [start, ...more] = ports.accepted.splice(0);
	if (start === undefined || more.length > 0)
		throw new Error(
			`${String(start === undefined ? 0 : more.length + 1)} starts were accepted, not one`,
		);
	return service.runStart(start);
}

/** A start for a task, typed (its words, or its command) and carried out. */
export async function carriedOut(
	ports: FakePorts,
	service: TellService,
	given: readonly string[] | TellCommand,
	caller: TellCaller | undefined,
) {
	await ("verb" in given
		? service.run(given, caller)
		: viaSocket(service, given, caller));
	return carryOut(ports, service);
}

export function said(text: string): TranscriptEntry {
	return anAssistantEntry({
		id: text as EntryId,
		blocks: [{ kind: "text", markdown: text }],
	});
}

export function told(text: string): TranscriptEntry {
	return aUserEntry({
		id: text as EntryId,
		text,
		origin: "person",
		rewindable: true,
	});
}

export function withWorkProfile(ports: FakePorts): void {
	const usual = ports.profiles.bind(ports);
	ports.profiles = () => [
		...usual(),
		{
			id: agentProfileId("claude-work"),
			displayName: "Claude (work)",
			kind: "claude",
			presentation: "gui",
		},
	];
}

export function withAgent(
	ports: FakePorts,
	id: string,
	change: Partial<AgentSaid>,
): void {
	ports.spaces = ports.spaces.map((space) => ({
		...space,
		agents: space.agents.map((one) =>
			one.id === id ? { ...one, ...change } : one,
		),
	}));
}

export const self = parsePaneOrigin(
	"local\tf0000000-0000-4000-8000-000000000001\taaaa1111-0000-4000-8000-000000000000",
);

export const PAST: Record<string, PastSession[]> = {
	claude: [
		{
			id: sessionId("c1aa-0001"),
			title: "Fix the login timeout",
			updatedAt: 8 * 3_600_000,
			cwd: "/src/app",
			branch: "12-fix",
			resumableHere: true,
		},
		{
			id: sessionId("c2bb-0002"),
			title: "",
			agentName: "API",
			updatedAt: 5 * 3_600_000,
			cwd: "/src/app-13-api",
			branch: "13-api",
			resumableHere: false,
			worktree: { path: "/src/app-13-api", branch: "13-api", present: false },
		},
		{
			id: sessionId("c3cc-0003"),
			title: "Elsewhere",
			updatedAt: undefined,
			cwd: "/tmp/other",
			branch: undefined,
			resumableHere: false,
		},
	],
	codex: [
		{
			id: sessionId("x1dd-0001"),
			title: "Refactor the store",
			updatedAt: 9 * 3_600_000,
			cwd: "/src/app",
			branch: undefined,
			resumableHere: true,
		},
	],
};

export const ASSIGNED_ISSUE = "https://github.com/o/r/issues/7";

/** `issue assign` with every choice named. */
export const FULL_ASSIGN = [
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

/** How a fake records what a start is to run on. */
export function startRunsOn(over: StartRunsOn = {}): string {
	return RUNS_ON.map((which) => {
		const one = over[which];
		return one === undefined
			? ""
			: ` ${which} ${one.name}${one.chosen ? " (chosen)" : " (carried on)"}`;
	}).join("");
}

export const outside = tellCaller({ origin: undefined, machine: THIS_MACHINE });

export const desktop = tellCaller(
	{ origin: undefined, machine: THIS_MACHINE },
	"claude-desktop",
);

export const ORCHESTRATOR = anAgentId("bbbb2222-0000-4000-8000-000000000000");

export function orchestrated() {
	const world = setup();
	world.conversation.pending = [];
	world.ports.service.leaderTurns.assign(ORCHESTRATOR);
	return world;
}

/**
 * The app as it is: the agent is in its workspace from its creation, and
 * the orchestrator reads the invariant on every change of what is open
 * (`OrchestratorFeed.sync`), each step of a start among them.
 */
export class LivePorts extends FakePorts {
	/** Born under management (a managed workspace, a restored session). */
	bornManaged = false;
	/** The CLI of the agents that appear. */
	bornKind: AgentProfileKind = "claude";
	readonly fired: string[] = [];
	protected override changed(): void {
		this.service.observe();
	}
	constructor() {
		super();
		// Every reading, as it is taken: an agent that needs action for
		// having no task, even once, is an onset.
		const observe = this.service.observe.bind(this.service);
		this.service.observe = () => {
			observe();
			for (const one of this.service.board.needsAction())
				if (one.kind === "agent_untasked" && !this.fired.includes(one.subject))
					this.fired.push(one.subject);
		};
	}
	#appear(id: AgentId, managed: boolean, name: string = id) {
		this.spaces = this.spaces.map((space) =>
			space.id === "f0000000-0000-4000-8000-000000000001"
				? {
						...space,
						agents: [
							...space.agents.filter((one) => one.id !== id),
							agent({
								id,
								name,
								status: "working",
								managed,
								kind: this.bornKind,
							}),
						],
					}
				: space,
		);
	}
	override async createAgent(
		workspaceId: WorkspaceId,
		profileId: string,
		runsOn: RunsOn,
		name?: string,
		context?: SessionContext,
	) {
		const id = await super.createAgent(
			workspaceId,
			profileId,
			runsOn,
			name,
			context,
		);
		this.#appear(anAgentId(id), this.bornManaged, name);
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
		folder: MachineFolder,
		profileId: string,
		session: PastSession,
		over?: StartRunsOn,
		context?: SessionContext,
	) {
		const id = await super.resumeSessionIn(
			folder,
			profileId,
			session,
			over,
			context,
		);
		// What its session was is given back at once (`SessionMetaKeeper`).
		this.#appear(anAgentId(id), session.managed === true);
		return id;
	}
}

export function liveWorld() {
	const ports = new LivePorts();
	ports.conversations.get("aaaa1111-0000-4000-8000-000000000000")!.pending = [];
	ports.service.leaderTurns.assign(
		anAgentId("bbbb2222-0000-4000-8000-000000000000"),
	);
	const service = new TellService(ports, {
		now: () => 0,
	});
	const task = ports.service.tasks.newTask({ title: "ログイン修正" });
	return { ports, service, task };
}

export const bound = (ports: LivePorts, taskId: TaskId) =>
	ports.store.task(taskId)!.agents.map((one) => one.agentId);

/** `tasks` by their titles, a leader with nothing asked of it, and a session of the leader's own. */
export function ledWorld(...tasks: readonly string[]) {
	const { service, ports } = setup();
	ports.conversations.get("aaaa1111-0000-4000-8000-000000000000")!.pending = [];
	ports.service.leaderTurns.assign(
		anAgentId("bbbb2222-0000-4000-8000-000000000000"),
	);
	ports.forks = {
		isFork: (id: string) => id === "fade0001-0000-4000-8000-000000000000",
	};
	for (const title of tasks) ports.service.tasks.newTask({ title });
	return { service, ports };
}
