/**
 * Who used how many tokens, as the Token Manager window and `devhub --tell
 * usage --by …` say it: the requests are `main/tokenUsage/`'s, and what it knows
 * of this DevHub (its Agents, Workspaces, tasks and plan windows) is here.
 */

import { randomUUID } from "node:crypto";
import {
	agentId as parseAgentId,
	type AgentId,
	type SessionId,
} from "../../model/ids.js";
import type { LateServices } from "./lateServices.js";
import type { AppModel } from "../../model/appModel.js";
import type { Config } from "../../model/config.js";
import {
	accountWindows,
	FIVE_HOUR_MINUTES,
	WEEK_MINUTES,
} from "../../model/usage.js";
import type { SessionMetaFile } from "../agent/conversation/sessionMetaFile.js";
import { openMachines } from "./openMachines.js";
import type { UsageReadout } from "./usageReadout.js";
import {
	startTokenUsage,
	type TokenUsage,
} from "../tokenUsage/tokenUsageWiring.js";
import type {
	HeardUse,
	TokenReportContext,
} from "../tokenUsage/tokenUsageService.js";
import type { LiveRequest, UsedTokens } from "../../model/tokenRequest.js";
import { ownerRole, type SessionOwner } from "../../model/tokenReport.js";
import { machineRanOn } from "../../model/taskAgents.js";
import { isTokenCli } from "../../model/tokenTranscripts.js";
import type { TokenQueryWire, TokenReportWire } from "../../ipc/tokenUsage.js";

import type { Notices } from "./notices.js";

export interface TokenReportsPorts {
	/** This profile's user-data directory: where the requests are kept. */
	readonly userDataPath: string;
	/** The folder of the state file. */
	readonly stateFolder: () => string;
	readonly config: () => Config;
	/** The model as it is when asked. */
	readonly model: () => AppModel;
	/** What DevHub runs from its start on: a report asked before is refused in words. */
	readonly services: LateServices;
	/** The plans' windows, and what the API key spent. */
	readonly usage: Pick<UsageReadout, "limits" | "spend">;
	/** The CLI session an Agent runs; undefined: not yet. */
	readonly sessionNow: (agentId: AgentId) => Promise<SessionId | undefined>;
	readonly notices: Pick<Notices, "fileSaid">;
	/** What DevHub wrote down of the Agent that ran a session. */
	readonly recordOf: SessionMetaFile["of"];
}

export class TokenReports {
	readonly #ports: TokenReportsPorts;

	constructor(ports: TokenReportsPorts) {
		this.#ports = ports;
	}

	/** Start reading who used how many tokens, and give what a report is asked of (`Services.tokenUsage`). */
	start(): TokenUsage {
		return startTokenUsage({
			fileSaid: (said) => {
				this.#ports.notices.fileSaid(said);
			},
			userDataPath: this.#ports.userDataPath,
			stateFolder: this.#ports.stateFolder(),
			billed: (machine, session, at) =>
				this.#ports.services.billing.apiFallback.billedAt(machine, session, at),
			profiles: () => this.#ports.config().agent_profiles,
			machines: () =>
				openMachines(this.#ports.model()).map(([id, runtime]) => ({
					id,
					runtime,
				})),
			agents: () =>
				this.#ports
					.model()
					.workspaces.flatMap(({ agents }) =>
						agents.flatMap(({ id }) => this.#counted(id) ?? []),
					),
			sessionOf: (agentId) => this.#ports.sessionNow(parseAgentId(agentId)),
			context: () => this.#context(),
		});
	}

	/** An Agent whose CLI's tokens are counted, and who it is; undefined: it is none, or closed. */
	#counted(agentId: AgentId) {
		const model = this.#ports.model();
		const workspace = model.workspaces.find(({ agents }) =>
			agents.some(({ id }) => id === agentId),
		);
		const agent = workspace?.agents.find(({ id }) => id === agentId);
		if (workspace === undefined || agent === undefined) return undefined;
		const cli = agent.profile.kind;
		if (!isTokenCli(cli)) return undefined;
		const owner: SessionOwner = {
			agentId: agent.id,
			name: agent.name,
			profile: agent.profile.displayName,
			machine: workspace.machine,
			workspaceId: workspace.id,
			workspaceLabel: model.workspaceLabel(workspace.id),
			role: ownerRole(
				agent,
				this.#ports.services.orchestrator.orchestratorAgentId,
			),
		};
		return { id: agent.id, cli, owner };
	}

	/**
	 * An Agent's CLI was answered: each request is kept at once, wherever it
	 * runs. What is heard of an Agent closed meanwhile is left to its
	 * transcript.
	 */
	heard(agentId: AgentId, requests: readonly LiveRequest[]): void {
		const agent = this.#counted(agentId);
		if (agent === undefined) return;
		const { cli, owner } = agent;
		const { billing } = this.#ports.services;
		this.#keep(
			requests.map((request) => ({
				cli,
				owner,
				request,
				api:
					cli === "claude" && billing.apiFallback.billedTo(agentId, request.at),
			})),
		);
	}

	/** A side question was answered beside an Agent's CLI (`AgentBillingPorts.asideUsed`): in no transcript. */
	async asideUsed(
		agentId: AgentId,
		used: Omit<UsedTokens, "at">,
		api: boolean,
	): Promise<void> {
		const agent = this.#counted(agentId);
		const session = await this.#ports
			.sessionNow(agentId)
			.catch(() => undefined);
		if (agent === undefined || session === undefined) return;
		const { cli, owner } = agent;
		const request = {
			...used,
			key: `aside:${randomUUID()}`,
			at: Date.now(),
			session,
		};
		this.#keep([{ cli, owner, request, api }]);
	}

	#keep(uses: readonly HeardUse[]): void {
		this.#ports.services.tokenUsage.heard(uses);
		if (uses.some(({ api }) => api)) this.#ports.usage.spend.used();
	}

	/**
	 * Who used how many tokens (`main/tokenUsage/`): the Token Manager
	 * window, and `devhub --tell usage --by …`.
	 */
	async report(
		query: TokenQueryWire,
		options?: { readonly remote?: "due" | "now"; readonly deadlineMs?: number },
	): Promise<TokenReportWire> {
		return this.#ports.services.tokenUsage.report(query, options);
	}

	/** What a token report needs of the app besides the requests. */
	#context(): TokenReportContext {
		// The open tasks: DevHub keeps no other.
		const tasks = this.#ports.services.tasks.tasks();
		const orchestratorId =
			this.#ports.services.orchestrator.orchestratorAgentId;
		const model = this.#ports.model();
		const claude = this.#ports.usage.limits
			.report()
			.clis.find((one) => one.cli === "claude");
		// A plan without a five-hour limit (Ultra) has no reset for it.
		const resetOf = (minutes: number) =>
			accountWindows(claude?.windows ?? []).find(
				(window) => window.durationMinutes === minutes,
			)?.resetsAt;
		const fiveHour = resetOf(FIVE_HOUR_MINUTES);
		const week = resetOf(WEEK_MINUTES);
		const claudeSettings = this.#ports.config().claude;
		const showsApi =
			claudeSettings.api_switch || claudeSettings.api_monthly_limit_usd > 0;
		return {
			...(claude?.extraUsage === undefined
				? {}
				: { extraUsage: claude.extraUsage }),
			...(showsApi
				? {
						api: {
							credit: this.#ports.usage.spend.current(),
						},
					}
				: {}),
			tasks: tasks.map((task) => ({
				id: task.id,
				title: task.title,
				...(task.done === undefined ? {} : { done: true }),
				agents: task.agents,
			})),
			workspaces: model.workspaces.map((workspace) => ({
				id: workspace.id,
				label: model.workspaceLabel(workspace.id),
				machine: workspace.machine,
				root: workspace.root,
			})),
			windows: {
				...(fiveHour === undefined ? {} : { fiveHourResetsAt: fiveHour }),
				...(week === undefined ? {} : { weekResetsAt: week }),
			},
			// A session no Agent was seen running: a task's binding recorded
			// it, or DevHub wrote its Agent's metadata down.
			ownerOf: (machine, cli, session) => {
				for (const task of tasks)
					for (const entry of task.agents)
						if (
							entry.sessions.includes(session) &&
							machineRanOn(entry) === machine
						)
							return {
								agentId: entry.agentId,
								name: entry.name,
								machine,
								role: ownerRole(
									{ id: entry.agentId, managed: true },
									orchestratorId,
								),
							};
				if (!isTokenCli(cli)) return undefined;
				const record = this.#ports.recordOf(cli, session);
				if (record?.name === undefined) return undefined;
				return {
					name: record.name,
					machine,
					role: ownerRole({ managed: record.managed === true }, orchestratorId),
				};
			},
		};
	}
}
