/**
 * What the token reports (`main/tokenUsage/`) know of this DevHub: its Agents,
 * Workspaces, tasks and plan windows.
 */

import type { TokenQuery, TokenReport } from "../../model/tokenUsage.js";
import { randomUUID } from "node:crypto";
import { type AgentId } from "../../model/ids.js";
import type { LateServices } from "./lateServices.js";
import type { AppModel } from "../../model/appModel.js";
import type { Config } from "../../model/config.js";
import {
	accountWindows,
	planWindowOf,
	type PlanWindow,
} from "../../model/usage.js";
import type { SessionMetaFile } from "../agent/conversation/sessionMetaFile.js";
import { failureText } from "../../model/failure.js";
import { openMachines } from "./openMachines.js";
import type { UsageReadout } from "./usageReadout.js";
import {
	startTokenUsage,
	type TokenUsage,
	type ReportOptions,
} from "../tokenUsage/tokenUsageWiring.js";
import type {
	HeardUse,
	TokenReportContext,
} from "../tokenUsage/tokenUsageService.js";
import type { LiveRequest, UsedTokens } from "../../model/tokenRequest.js";
import { openOwner, recordedOwner } from "../tokenUsage/sessionOwners.js";
import { isTokenCli } from "../../model/tokenTranscripts.js";

import type { Notices } from "./notices.js";
import type { OpenSessions } from "./openSessions.js";

export interface TokenReportsPorts {
	readonly userDataPath: string;
	readonly stateFolder: () => string;
	readonly config: () => Config;
	readonly model: () => AppModel;
	readonly services: LateServices;
	readonly usage: Pick<UsageReadout, "limits" | "spend">;
	readonly sessionNow: OpenSessions["now"];
	readonly notices: Pick<Notices, "fileSaid">;
	readonly recordOf: SessionMetaFile["of"];
}

export class TokenReports {
	readonly #ports: TokenReportsPorts;

	constructor(ports: TokenReportsPorts) {
		this.#ports = ports;
	}

	start(): TokenUsage {
		return startTokenUsage({
			fileSaid: (said) => {
				this.#ports.notices.fileSaid(said);
			},
			userDataPath: this.#ports.userDataPath,
			stateFolder: this.#ports.stateFolder(),
			billed: (machine, sessionId, at) =>
				this.#ports.services.billing.apiFallback.billedAt(
					machine,
					sessionId,
					at,
				),
			profiles: () => this.#ports.config().agent_profiles,
			machines: () =>
				openMachines(this.#ports.model()).map((runtime) => ({
					id: runtime.id,
					runtime,
				})),
			agents: () =>
				this.#ports.model().agents.flatMap(({ id }) => this.#counted(id) ?? []),
			sessionOf: (agentId) => this.#ports.sessionNow(agentId),
			context: () => this.#context(),
		});
	}

	/**
	 * Undefined for one whose CLI's tokens are not counted, and for one that is
	 * closed.
	 */
	#counted(agentId: AgentId) {
		const model = this.#ports.model();
		const place = model.agentPlace(agentId);
		if (place === undefined) return undefined;
		const { agent, workspace } = place;
		const cli = agent.profile.kind;
		if (!isTokenCli(cli)) return undefined;
		const owner = openOwner(
			model,
			workspace,
			agent,
			this.#ports.services.orchestrator.orchestratorAgentId,
		);
		return { id: agent.id, cli, owner };
	}

	/**
	 * Kept at once, wherever the Agent runs. What is heard of an Agent closed
	 * meanwhile is left to its transcript.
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

	/** A side question is in no transcript. */
	async asideUsed(
		agentId: AgentId,
		used: Omit<UsedTokens, "at">,
		api: boolean,
	): Promise<void> {
		const agent = this.#counted(agentId);
		if (agent === undefined) return;
		const uncounted = (why: string) => {
			console.warn(
				`[devhub] a side question's tokens beside Agent ${agentId} are not counted: ${why}`,
			);
		};
		const sessionId = await this.#ports
			.sessionNow(agentId)
			.catch((error: unknown) => {
				uncounted(failureText(error));
				return null;
			});
		if (sessionId === undefined) uncounted("its session is not known");
		if (sessionId === undefined || sessionId === null) return;
		const { cli, owner } = agent;
		const request = {
			...used,
			key: `aside:${randomUUID()}`,
			at: Date.now(),
			sessionId,
		};
		this.#keep([{ cli, owner, request, api }]);
	}

	#keep(uses: readonly HeardUse[]): void {
		this.#ports.services.tokenUsage.heard(uses);
		if (uses.some(({ api }) => api)) this.#ports.usage.spend.used();
	}

	async report(
		query: TokenQuery,
		options?: ReportOptions,
	): Promise<TokenReport> {
		return this.#ports.services.tokenUsage.report(query, options);
	}

	#context(): TokenReportContext {
		// DevHub keeps no other than the open ones.
		const tasks = this.#ports.services.tasks.tasks();
		const orchestratorId =
			this.#ports.services.orchestrator.orchestratorAgentId;
		const model = this.#ports.model();
		const claude = this.#ports.usage.limits.of("claude");
		// A plan without a five-hour limit (Ultra) has no reset for it.
		const resetOf = (which: PlanWindow) =>
			accountWindows(claude?.windows ?? []).find(
				(window) => planWindowOf(window) === which,
			)?.resetsAt;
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
			tasks,
			workspaces: model.workspaces.map((workspace) => ({
				id: workspace.id,
				label: model.workspaceLabel(workspace.id),
				machine: workspace.machine,
				root: workspace.root,
			})),
			resets: {
				"five-hour": resetOf("five-hour"),
				weekly: resetOf("weekly"),
			},
			ownerOf: (key) =>
				recordedOwner(
					{
						tasks,
						recordOf: this.#ports.recordOf,
						orchestrator: orchestratorId,
					},
					key,
				),
		};
	}
}
