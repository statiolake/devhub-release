/**
 * Who used how many tokens, as the Token Manager window and `devhub --tell
 * usage --by …` say it: the index is `main/tokenUsage/`'s, and what it knows
 * of this DevHub (its Agents, Workspaces, tasks and plan windows) is here.
 */

import { THIS_MACHINE } from "../../model/machineId.js";
import { basename } from "node:path";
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
import type { TokenReportContext } from "../tokenUsage/tokenUsageService.js";
import type { SessionOwner } from "../../model/tokenReport.js";
import type { TokenQueryWire, TokenReportWire } from "../../ipc/tokenUsage.js";

import type { Notices } from "./notices.js";

export interface TokenReportsPorts {
	/** This profile's user-data directory: where the index is kept. */
	readonly userDataPath: string;
	readonly config: () => Config;
	/** The model as it is when asked. */
	readonly model: () => AppModel;
	/** What DevHub runs from its start on: a report asked before is refused in words. */
	readonly services: LateServices;
	/** The plans' windows, and what the API key spent. */
	readonly usage: Pick<UsageReadout, "limits" | "spend">;
	/** Each open Workspace's name, by its id. */
	readonly labels: () => ReadonlyMap<string, string>;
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
		const labels = () => this.#ports.labels();
		const roleOf = (agentId: string, managed: boolean): SessionOwner["role"] =>
			agentId === this.#ports.services.orchestrator.orchestratorAgentId
				? "orchestrator"
				: managed
					? "worker"
					: "unmanaged";
		return startTokenUsage({
			fileSaid: (said) => {
				this.#ports.notices.fileSaid(said);
			},
			userDataPath: this.#ports.userDataPath,
			profiles: () => this.#ports.config().agent_profiles,
			machines: () =>
				openMachines(this.#ports.model()).map(([id, runtime]) => ({
					id,
					runtime,
				})),
			agents: () => {
				const named = labels();
				return this.#ports.model().workspaces.flatMap((workspace) =>
					workspace.agents.flatMap((agent) => {
						const cli = agent.profile.kind;
						if (cli !== "claude" && cli !== "codex") return [];
						return [
							{
								id: agent.id,
								cli,
								owner: {
									agentId: agent.id,
									name: agent.name,
									profile: agent.profile.displayName,
									machine: workspace.machine,
									workspaceId: workspace.id,
									workspaceLabel:
										named.get(workspace.id) ?? basename(workspace.root),
									role: roleOf(agent.id, agent.managed),
								} satisfies SessionOwner,
							},
						];
					}),
				);
			},
			sessionOf: (agentId) => this.#ports.sessionNow(parseAgentId(agentId)),
			context: () => this.#context(),
		});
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

	/** What a token report needs of the app besides the index. */
	#context(): TokenReportContext {
		// The open tasks: DevHub keeps no other.
		const tasks = this.#ports.services.tasks.tasks();
		const orchestratorId =
			this.#ports.services.orchestrator.orchestratorAgentId;
		const named = this.#ports.labels();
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
							use: this.#ports.services.billing.apiUse,
						},
					}
				: {}),
			tasks: tasks.map((task) => ({
				id: task.id,
				title: task.title,
				...(task.done === undefined ? {} : { done: true }),
				agents: task.agents,
			})),
			workspaces: this.#ports.model().workspaces.map((workspace) => ({
				id: workspace.id,
				label: named.get(workspace.id) ?? basename(workspace.root),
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
							(entry.machine ?? THIS_MACHINE) === machine
						)
							return {
								agentId: entry.agentId,
								name: entry.name,
								machine,
								role:
									entry.agentId === orchestratorId ? "orchestrator" : "worker",
							};
				if (cli !== "claude" && cli !== "codex") return undefined;
				const record = this.#ports.recordOf(cli, session);
				if (record?.name === undefined) return undefined;
				return {
					name: record.name,
					machine,
					role: record.managed === true ? "worker" : "unmanaged",
				};
			},
		};
	}
}
