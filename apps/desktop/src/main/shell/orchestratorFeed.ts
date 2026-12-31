/**
 * What the orchestrator's service is given of the rest of DevHub, and told
 * again whenever it moves (`sync`): the open Agents, as its board, its tasks
 * and its invariant each read them, and the items on GitHub.
 */

import { openAgentIds } from "./openIds.js";
import { onceSoon } from "./onceSoon.js";
import {
	type WorkspaceRepositories,
	repositoryOf,
} from "../../model/workspaceRepository.js";
import { SYSTEM_CLOCK } from "../../model/clock.js";
import { graphQlRate } from "../../model/githubBudget.js";
import { gitHubBudgets } from "./githubHttp.js";
import type { TaskAgentPlace } from "../../model/taskAgents.js";
import type { Notices } from "./notices.js";
import { type WorkspaceId, type AgentId } from "../../model/ids.js";
import type { Agent } from "../../model/agent.js";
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
import { readGitHubToken } from "./ghCli.js";
import { postGraphQl } from "./githubGraphQl.js";
import type { GitHubItemKeeper } from "./githubItemKeeper.js";
import { gitHubRest } from "./githubRest.js";
import { GitHubStatus } from "./githubStatus.js";
import type { Operations } from "./operations.js";
import type { OrchestratorHome } from "./orchestratorHome.js";
import type { childEnvironmentMade } from "./loginEnvironment.js";

export interface OrchestratorFeedPorts {
	readonly services: LateServices;
	readonly model: () => AppModel;
	readonly config: () => Config;
	readonly apply: Operations["apply"];
	readonly dispatch: Operations["dispatch"];
	readonly notices: Notices;
	readonly sessionMeta: () => Pick<SessionMetaKeeper, "runsOver">;
	readonly items: GitHubItemKeeper;
	readonly repositories: () => WorkspaceRepositories;
	readonly environment: typeof childEnvironmentMade;
	readonly pace: PollCadence;
	readonly orchestratorRoot: OrchestratorHome["root"];
}

export class OrchestratorFeed {
	readonly #ports: OrchestratorFeedPorts;
	#syncing = false;
	/**
	 * The items the invariant is read off, polled while an orchestrator runs:
	 * every open Issue or pull request assigned to the viewer, and the ones agents
	 * are linked to.
	 */
	readonly githubItems: GitHubItemSource;
	readonly githubStatus: GitHubStatus;

	constructor(ports: OrchestratorFeedPorts) {
		this.#ports = ports;
		this.githubItems = new GitHubItemSource({
			items: ports.items,
			settings: () => this.#ports.config().orchestrator.github,
			// Read by URL when the search does not give them: a merged or closed one
			// marks its task as maybe stale, and a 待機 task waiting on one hears of it.
			linked: () => this.#ports.services.orchestrator.cardReads.taskItems(),
			token: async () => readGitHubToken(await this.#ports.environment()),
			post: postGraphQl,
			rate: () => graphQlRate(gitHubBudgets().graphql),
			// The Workspace watcher's client, and so its budget: what moved is found by
			// conditional requests, free while nothing moves.
			rest: gitHubRest,
			polled: () => this.#ports.services.orchestrator.githubPolled(),
			// Nothing was read to bring together with GitHub's (`githubPolled`): what
			// the invariant says of the items is read again, no more.
			learned: () => this.#ports.services.orchestrator.observe(),
			changed: () => {
				this.githubStatus.publish();
				this.#ports.services.orchestrator.board.publish();
			},
			after: SYSTEM_CLOCK.after,
			pace: this.#ports.pace,
			now: Date.now,
			random: Math.random,
			log: (line) => console.log(line),
		});
		this.githubStatus = new GitHubStatus(this.githubItems);
	}

	/** Whom a task's record may name (`recordTakes`). */
	openAgentIds(): ReadonlySet<AgentId> {
		return openAgentIds(this.#ports.model());
	}

	/**
	 * The open Agents the orchestrator follows: whom a task's record keeps up
	 * with.
	 */
	workAgents(): readonly Agent[] {
		const orchestratorId =
			this.#ports.services.orchestrator.orchestratorAgentId;
		return this.#ports
			.model()
			.agents.filter((agent) => followOf(agent, orchestratorId) === "followed");
	}

	/** As a task's record of it keeps it. */
	placeOf(agent: Agent): TaskAgentPlace {
		const { machine, root } = this.#ports.model().workspace(agent.workspaceId)!;
		const branch = this.#repository(agent.workspaceId)?.branch;
		return {
			...this.#ports.sessionMeta().runsOver(agent),
			machine,
			folder: root,
			...(branch === undefined ? {} : { branch }),
		};
	}

	#repository(id: WorkspaceId) {
		return repositoryOf(this.#ports.repositories(), id);
	}

	/** As the Sidebar has it. */
	workspacePull(id: WorkspaceId): KnownItem | undefined {
		return this.#repository(id)?.pullRequest;
	}

	/** As `ws=` names it. */
	workspaceToken(id: WorkspaceId): string {
		const model = this.#ports.model();
		return id === model.scratchWorkspaceId
			? "scratch"
			: workspaceToken(model.workspaceLabel(id), id);
	}

	/**
	 * The open Agents that are a task's work and not managed, put under the
	 * orchestrator's management (`adoption`), on launch and every save. A terminal
	 * never is (`turnReadable`): its task stands still until a GUI agent takes it.
	 */
	adoptTaskAgents(store: TaskStore): void {
		const adopt = adoption(
			this.#ports.model().agents,
			openWorkRecords(store.tasks()),
			this.#ports.services.orchestrator.orchestratorAgentId,
		);
		this.#ports.services.orchestrator.board.adoptionTried(
			new Set(adopt.map((agent) => agent.id)),
		);
		for (const agent of adopt) {
			console.log(
				`[devhub] ${agent.name} (${agent.id}) is an open task's work but was not managed: put under the orchestrator's management`,
			);
			void this.#ports
				.dispatch({
					kind: "set_agent_managed",
					agentId: agent.id,
					managed: true,
				})
				.then(
					() => this.#ports.services.orchestrator.board.adoptionDone(agent.id),
					(error: unknown) => {
						// Tried again every save: said once a failure.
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
	 * Takes terminals out of the orchestrator's management (`terminalRelease`),
	 * once, on launch. One a task holds stays as it is, its task waiting, until
	 * the person gives it to a GUI agent or unbinds it.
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
					kind: "set_agent_managed",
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
	 * A burst of projections (agents' statuses moving together) is one to the
	 * orchestrator, read at its end.
	 */
	readonly syncSoon = onceSoon(() => this.sync());

	/**
	 * The model's Orchestrator row follows the settings' folder (or the one a
	 * leader is being started in) and the store: the agent it names, while that
	 * agent is there. One that has gone (stopped, exited) is released, so the
	 * row offers to start one again.
	 */
	sync(): void {
		const service = this.#ports.services.orchestrator;
		const stored = service.orchestratorAgentId;
		if (!this.#follows() && !this.#syncing) {
			// After the projection that showed the difference has gone out: this runs
			// inside one, and a dispatch from here would re-enter it.
			this.#syncing = true;
			queueMicrotask(() => {
				this.#syncing = false;
				const now = service.orchestratorAgentId;
				if (this.#follows()) return;
				if (now === undefined && stored !== undefined)
					service.leaderTurns.release();
				this.#ports.apply({
					kind: "orchestrator_placed",
					place: {
						root: this.#ports.orchestratorRoot(),
						...(now === undefined ? {} : { agentId: now }),
					},
				});
			});
		}
		service.observe();
		this.followGitHub();
	}

	#follows(): boolean {
		const model = this.#ports.model();
		return (
			model.orchestratorRoot === this.#ports.orchestratorRoot() &&
			model.orchestratorAgentId ===
				this.#ports.services.orchestrator.orchestratorAgentId
		);
	}

	/**
	 * Polled while an orchestrator runs, in every mode: off pauses what DevHub
	 * does, not what it reads.
	 */
	followGitHub(): void {
		this.githubItems.follow(
			this.#ports.services.orchestrator.orchestratorAgentId !== undefined,
		);
	}

	stop(): void {
		this.githubItems.stop();
		this.githubStatus.stop();
	}
}
