/**
 * What the orchestrator's service is given of the rest of DevHub: the open
 * Agents, as its board, its tasks and its invariant each read them, and the
 * items on GitHub; told to it again whenever they move (`sync`).
 *
 * What it makes of them is `OrchestratorService`'s. Two things are done here
 * for its tasks: an Agent an open task holds is put under its management
 * (`adoptTaskAgents`), and a terminal is taken out of it
 * (`releaseTerminalAgents`).
 */

import { systemTimer } from "../orchestrator/heldTimers.js";
import { graphQlRate } from "../../model/githubBudget.js";
import { gitHubBudgets } from "./githubHttp.js";
import type { TaskAgentPlace } from "../../model/taskAgents.js";
import type { Notices } from "./notices.js";
import type { RepositoryStatusWire } from "../../ipc/repositoryStatus.js";
import {
	agentId as parseAgentId,
	type WorkspaceId,
	type AgentId,
} from "../../model/ids.js";
import type { Agent } from "../../model/agent.js";
import type { UserIntent } from "../../model/intents.js";
import type { LateServices } from "./lateServices.js";
import { type AppModel } from "../../model/appModel.js";
import type { Config } from "../../model/config.js";
import { failureText } from "../../model/failure.js";
import type { TaskStore } from "../orchestrator/taskStore.js";
import {
	adoption,
	openWorkRecords,
	terminalRelease,
} from "../../model/workAgents.js";
import { workspaceToken } from "../orchestrator/eventWords.js";
import { GitHubItemSource } from "../orchestrator/githubItems.js";
import type { KnownItem } from "../../model/github.js";
import type { SessionMetaKeeper } from "./sessionMetaKeeper.js";
import { followOf } from "../../model/taskPresence.js";
import type { PollCadence } from "./pollCadence.js";
import { credentialsMissing, readGitHubToken } from "./ghCli.js";
import { postGraphQl } from "./githubGraphQl.js";
import type { GitHubItemKeeper } from "./githubItemKeeper.js";
import { gitHubRest } from "./githubRest.js";
import { GitHubStatus } from "./githubStatus.js";

export interface OrchestratorFeedPorts {
	readonly services: LateServices;
	/** The model as it is when asked. */
	readonly model: () => AppModel;
	readonly config: () => Config;
	/** An intent of DevHub's own, applied to the model and carried out. */
	readonly apply: (intent: UserIntent) => void;
	readonly dispatch: (intent: UserIntent) => Promise<unknown>;
	readonly notices: Notices;
	/** The CLI session each Agent runs, and its model. */
	readonly sessionMeta: () => Pick<SessionMetaKeeper, "modelOf">;
	/** Where what GitHub says of an item is kept, whoever asked it. */
	readonly items: GitHubItemKeeper;
	/** What git and GitHub last said of each Workspace. */
	readonly repositories: () => RepositoryStatusWire;
	/** The environment `gh` is run in (`childEnvironmentMade`). */
	readonly environment: () => Promise<Readonly<Record<string, string>>>;
	/** The pace of every blind poll. */
	readonly pace: PollCadence;
	/** The model's orchestrator folder follows the settings (`OrchestratorHome.syncRoot`). */
	readonly syncRoot: () => void;
}

export class OrchestratorFeed {
	readonly #ports: OrchestratorFeedPorts;
	#syncDue = false;
	#syncing = false;
	/**
	 * The items the invariant is read off — every open Issue or pull request
	 * assigned to the viewer, and the ones agents are linked to — polled
	 * while an orchestrator runs. Shares the Workspace watcher's token and
	 * client.
	 */
	readonly githubItems: GitHubItemSource;
	/** How GitHub stands, for whoever reads it (`onGitHubStatus`). */
	readonly githubStatus: GitHubStatus;

	constructor(ports: OrchestratorFeedPorts) {
		this.#ports = ports;
		this.githubItems = new GitHubItemSource({
			items: ports.items,
			settings: () => this.#ports.config().orchestrator.github,
			// Read by URL when the search does not give them: the open tasks'
			// Issues and pull requests — a merged or closed one marks the task as
			// maybe stale, and a 待機 task waiting on one hears of it.
			linked: () => this.#ports.services.orchestrator.cardReads.taskItemLinks(),
			token: async () => {
				const credentials = await readGitHubToken(
					await this.#ports.environment(),
				);
				return credentials.kind === "token"
					? { token: credentials.token }
					: { problem: credentialsMissing(credentials).reason.shown };
			},
			post: postGraphQl,
			rate: () => graphQlRate(gitHubBudgets().graphql),
			// REST first: what moved is found by conditional requests (free while
			// nothing moves), sharing the Workspace watcher's client and budget.
			rest: gitHubRest,
			// What the invariant reads may have moved.
			polled: () => this.#ports.services.orchestrator.githubPolled(),
			// Nothing was read to bring together with GitHub's (`githubPolled`):
			// what the invariant says of the items is read again, no more.
			learned: () => this.#ports.services.orchestrator.observe(),
			changed: () => {
				this.githubStatus.publish();
				this.#ports.services.orchestrator.board.publish();
			},
			setTimer: systemTimer,
			pace: this.#ports.pace,
			now: Date.now,
			random: Math.random,
			log: (line) => console.log(line),
		});
		this.githubStatus = new GitHubStatus(this.githubItems);
	}

	/** Every Agent open now: whom a task's record may name (`recordTakes`). */
	openAgentIds(): ReadonlySet<AgentId> {
		return new Set(this.#ports.model().agents.map((agent) => agent.id));
	}

	/** The open Agents the orchestrator follows (`followOf`): whom a task's record keeps up with. */
	workAgents(): readonly Agent[] {
		const orchestrator = this.#ports.services.orchestrator.orchestratorAgentId;
		return this.#ports
			.model()
			.agents.filter((agent) => followOf(agent, orchestrator) === "followed");
	}

	/** Where open Agent `agent` runs, as a task's record of it keeps it. */
	placeOf(agent: Agent): TaskAgentPlace {
		const { machine, root } = this.#ports.model().workspace(agent.workspaceId)!;
		const branch = this.#repository(agent.workspaceId)?.branch;
		const model = this.#ports.sessionMeta().modelOf(agent);
		return {
			...(model === undefined ? {} : { model }),
			machine,
			folder: root,
			...(branch === undefined ? {} : { branch }),
		};
	}

	/** What git and GitHub last said of Workspace `id`. */
	#repository(id: WorkspaceId) {
		return this.#ports
			.repositories()
			.workspaces.find((one) => one.workspaceId === id);
	}

	/** Workspace `id`'s pull request, as the Sidebar has it. */
	workspacePull(id: WorkspaceId): KnownItem | undefined {
		return this.#repository(id)?.pullRequest;
	}

	/** Workspace `id` as `ws=` names it. */
	workspaceToken(id: WorkspaceId): string {
		const model = this.#ports.model();
		return id === model.scratchWorkspaceId
			? "scratch"
			: workspaceToken(model.workspaceLabel(id), id);
	}

	/**
	 * The open Agents that are a task's work and not managed, put under the
	 * orchestrator's management (`adoption`), on launch and every save: a GUI
	 * agent an open task's record takes. A terminal never is
	 * (`turnReadable`): its task stands still until a GUI agent takes it,
	 * as the board shows it (`Suppression`: unreadable, ターミナルのエージェント).
	 */
	adoptTaskAgents(store: TaskStore): void {
		const adopt = adoption(
			this.#ports.model().agents,
			openWorkRecords(store.tasks()),
			this.#ports.services.orchestrator.orchestratorAgentId,
		);
		// A failure stands on the agent's row while the agent is still a
		// task's work and not managed (`BoardWire.adoptionFailed`):
		// level, not edge.
		this.#ports.services.orchestrator.board.adoptionTried(
			new Set(adopt.map((agent) => agent.id)),
		);
		for (const agent of adopt) {
			console.log(
				`[devhub] ${agent.name} (${agent.id}) is an open task's work but was not managed: put under the orchestrator's management`,
			);
			void this.#ports
				.dispatch({
					type: "set_agent_managed",
					agentId: agent.id,
					managed: true,
				})
				.then(
					() => this.#ports.services.orchestrator.board.adoptionDone(agent.id),
					(error: unknown) => {
						// Tried again every save: said once a failure, in the log and
						// in `orchestrator events`; on its row while it lasts.
						const why = failureText(error);
						const fresh =
							this.#ports.services.orchestrator.board.adoptionFailed(
								agent.id,
								why,
							);
						if (!fresh) return;
						const line = `[devhub] ${agent.name} (${agent.id}) could not be put under the orchestrator's management: ${why}`;
						console.warn(line);
						this.#ports.services.orchestrator.modes.noteLine(
							"agent_adopt_failed",
							line,
							{
								agentId: agent.id,
								name: agent.name,
							},
						);
					},
				);
		}
	}

	/**
	 * Terminal agents kept managed from before a terminal was refused the
	 * orchestrator (`turnReadable`): taken out of its management once, on
	 * launch, each said in the log and in `orchestrator events`. One a task
	 * holds stays as it is — its task waits, said on the board
	 * (`Suppression`: unreadable), until the person gives it to a GUI agent
	 * or unbinds it.
	 */
	releaseTerminalAgents(store: TaskStore): void {
		const { release, held } = terminalRelease(
			this.#ports.model().agents,
			openWorkRecords(store.tasks()),
		);
		for (const agent of held)
			console.log(
				`[devhub] ${agent.name} (${agent.id}) is a terminal bound to an open task: its task waits until a GUI agent takes it`,
			);
		for (const agent of release) {
			const line = `[devhub] ${agent.name} (${agent.id}) is a terminal kept under the orchestrator's management: taken out of it (DevHub cannot read what its turns did)`;
			console.log(line);
			this.#ports.services.orchestrator.modes.noteLine(
				"terminal_released",
				line,
				{
					agentId: agent.id,
					name: agent.name,
				},
			);
			void this.#ports
				.dispatch({
					type: "set_agent_managed",
					agentId: agent.id,
					managed: false,
				})
				.catch(
					this.#ports.notices.sayFailure(
						`ターミナルの ${agent.name} を Orchestrator の管理から外す処理`,
					),
				);
		}
	}

	/**
	 * `sync` once per turn of the event loop, however many
	 * projections the turn sent: a burst of them (agents' statuses moving
	 * together) is one projection to the orchestrator, read at its end.
	 */
	syncSoon(): void {
		if (this.#syncDue) return;
		this.#syncDue = true;
		setImmediate(() => {
			this.#syncDue = false;
			this.sync();
		});
	}

	/**
	 * The model's Orchestrator row follows the store: the agent it names, while
	 * that agent is there. An orchestrator that has gone (stopped, exited) is
	 * released, so the row offers to start one again.
	 */
	sync(): void {
		const service = this.#ports.services.orchestrator;
		this.#ports.syncRoot();
		const model = this.#ports.model();
		const stored = service.orchestratorAgentId;
		const wanted = stored === undefined ? undefined : parseAgentId(stored);
		if (model.orchestratorAgentId !== wanted && !this.#syncing) {
			// After the projection that showed the difference has gone out:
			// this runs inside one, and a dispatch from here would re-enter it.
			this.#syncing = true;
			queueMicrotask(() => {
				this.#syncing = false;
				const now = service.orchestratorAgentId;
				const agentId = now === undefined ? undefined : parseAgentId(now);
				if (this.#ports.model().orchestratorAgentId === agentId) return;
				if (now === undefined && stored !== undefined)
					service.leaderTurns.release();
				this.#ports.apply({
					type: "orchestrator_assigned",
					...(agentId === undefined ? {} : { agentId }),
				});
			});
		}
		service.observe();
		this.#observeLiveEvents();
	}

	/** GitHub polling follows the orchestrator, read off every projection. */
	#observeLiveEvents(): void {
		this.followGitHub();
	}

	/**
	 * GitHub polling follows the orchestrator: active while one runs, in
	 * every mode (off pauses what DevHub does, not what it reads), idle
	 * (forgotten) without one.
	 */
	followGitHub(): void {
		this.githubItems.follow(
			this.#ports.services.orchestrator.orchestratorAgentId !== undefined,
		);
	}

	/** Nothing is asked of GitHub, and nothing told of it, any more. */
	stop(): void {
		this.githubItems.stop();
		this.githubStatus.stop();
	}
}
