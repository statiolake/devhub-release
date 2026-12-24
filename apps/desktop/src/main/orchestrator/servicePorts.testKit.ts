import { type AgentSaid, SaidAgents } from "../../model/agents.testKit.js";
import {
	OrchestratorService,
	type OrchestratorServicePorts,
} from "./orchestratorService.js";

/** A clock the test moves (`pass`), and the timers on it. */
export class FakeClock {
	readonly #timers = new Set<{
		readonly at: number;
		readonly run: () => void;
	}>();

	constructor(public now = 1_000_000) {}

	readonly setTimer = (ms: number, run: () => void): { cancel: () => void } => {
		const timer = { at: this.now + ms, run };
		this.#timers.add(timer);
		return { cancel: () => void this.#timers.delete(timer) };
	};

	/** `ms` go by: each timer due runs at its time, the ones it sets too. */
	pass(ms: number): void {
		const until = this.now + ms;
		for (;;) {
			const [next] = [...this.#timers]
				.filter((one) => one.at <= until)
				.sort((a, b) => a.at - b.at);
			if (next === undefined) break;
			this.#timers.delete(next);
			this.now = Math.max(this.now, next.at);
			next.run();
		}
		this.now = until;
	}

	/** The machine slept for `ms`: the timers that came due meanwhile run now, once. */
	sleep(ms: number): void {
		this.now += ms;
		this.pass(0);
	}
}

/**
 * The service on `clock`, with every port as in a DevHub where nothing is
 * wrong and nothing happens by itself, `given` in place of the ones the test
 * is about. A model asked answers that there is nothing to do (the screener:
 * that no profile can run it, so the leader screens); what a test must say
 * itself (a fork, a start, a wait command) fails, saying so.
 */
export function serviceWith(
	clock: FakeClock,
	given: Pick<OrchestratorServicePorts, "store" | "settings"> & {
		/** The open Agents, as the test says them now (`SaidAgents`). */
		readonly agents: () => readonly AgentSaid[];
		/** One of them, for a test that counts how often all are read. */
		readonly agent?: ((id: string) => AgentSaid | undefined) | undefined;
	} & {
		readonly [K in Exclude<
			keyof OrchestratorServicePorts,
			"agent" | "agents"
		>]?: OrchestratorServicePorts[K] | undefined;
	},
): OrchestratorService {
	const notHere = (what: string) => () =>
		Promise.reject(new Error(`this test gives no ${what}`));
	const nothing = () => undefined;
	const { store, settings } = given;
	const open = new SaidAgents();
	const agents = () => open.as(given.agents());
	const service = new OrchestratorService({
		store,
		workspaceLabel: (id) => id,
		workspaceToken: (id) => id,
		workspacePull: nothing,
		answering: () => new Set(),
		browserAsk: nothing,
		credentialQuestions: () => [],
		settings,
		summarize: () => Promise.resolve("NONE"),
		troubleReading: () => Promise.resolve(undefined),
		memoryReading: () => Promise.resolve("NONE"),
		wordsReading: () => Promise.resolve("NO"),
		troubleSame: () => Promise.resolve("NONE"),
		leaderTurn: () => Promise.resolve(undefined),
		changeWorkflowPlacement: notHere("changeWorkflowPlacement"),
		sessionsRead: () => true,
		online: () => true,
		startsAwaitingTrust: () => [],
		readCard: () => Promise.resolve(undefined),
		writeBlockedBy: () => Promise.resolve([]),
		blockedByProblem: nothing,
		deliver: () => ({}),
		keepPictures: () => {
			throw new Error("this test gives no keepPictures");
		},
		releaseFolders: nothing,
		publish: nothing,
		invariant: () => ({ items: undefined }),
		cardReadAt: nothing,
		personMessage: () => Promise.resolve(undefined),
		devhubVersion: nothing,
		activity: nothing,
		transcript: () => Promise.resolve(undefined),
		lastWords: () => "gone",
		acknowledged: nothing,
		runWaitCommand: () => {
			throw new Error("this test gives no runWaitCommand");
		},
		// On: a launch starts off (`LAUNCH_MODE`), and most tests are about
		// what an Orchestrator that runs does.
		mode: "full",
		modeChanged: nothing,
		workspaceAt: nothing,
		forks: {
			problem: () => "this test gives no forks",
			start: notHere("forks"),
			finished: notHere("forks"),
			close: nothing,
		},
		branchHeads: () => Promise.resolve({}),
		now: () => clock.now,
		setTimer: clock.setTimer,
		log: nothing,
		report: nothing,
		resolve: nothing,
		troubleRaised: nothing,
		runStart: notHere("runStart"),
		resumeMember: notHere("resumeMember"),
		relatedEscalations: () => Promise.resolve(undefined),
		purposesActive: () => [],
		interruptTurn: () => Promise.resolve(),
		attachmentCount: () => 0,
		screener: () => Promise.resolve(undefined),
		finishTaskWork: () => Promise.resolve([]),
		taskWorktrees: () => Promise.resolve([]),
		readLeftovers: () => Promise.resolve([]),
		limitResumeWords: () => "続けて",
		membersAre: nothing,
		closeAgent: () => Promise.resolve(),
		retryAgent: () => Promise.resolve(),
		declineCredentialQuestion: () => true,
		declineBrowserAsk: () => true,
		declineQuestion: () => Promise.resolve(true),
		answerPermission: () => Promise.resolve(true),
		...(Object.fromEntries(
			Object.entries(given).filter(([, port]) => port !== undefined),
		) as Partial<OrchestratorServicePorts>),
		agents,
		agent: (id) => {
			const said =
				given.agent === undefined
					? given.agents().find((one) => one.id === id)
					: given.agent(id);
			return said && open.one(said);
		},
		declining: (agentId, request) => {
			open.agent(agentId)?.declineQuestion(request);
		},
	});
	service.begin();
	return service;
}
