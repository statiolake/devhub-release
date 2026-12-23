/**
 * Whether a profile can start a session now, from what DevHub already knows
 * of its CLI, and which profile a purpose of the orchestrator starts on
 * (`[orchestrator.purposes]`).
 *
 * The rules are `model/purposeUsability.ts`'s (what makes a profile unusable)
 * and `model/orchestratorPurposes.ts`'s (the order a purpose is tried in).
 * Here the facts are put together: the CLI found or not, the plan's windows,
 * the Agents stopped at a limit or for want of a sign-in; and a profile the
 * settings themselves make unusable is said for as long as they do.
 */

import { plaintextSecretsProblem } from "../../model/profileSecrets.js";
import { reservedProfileProblem } from "../../model/agentProfile.js";
import type { AgentId } from "../../model/ids.js";
import { reasonOf } from "../../model/failure.js";
import {
	type PaidRoute,
	type PurposePass,
	purposeUsability,
} from "../../model/purposeUsability.js";
import { accountWindows } from "../../model/usage.js";
import { extraUsageRemains } from "../../model/usage.js";
import { orchestratorLaunchProfile } from "../../model/orchestratorLaunch.js";
import {
	PURPOSES,
	pickPurposeProfile,
	workingPurposes,
	type OrchestratorPurposes,
	type Purpose,
	type PurposePick,
	type Unusable,
} from "../../model/orchestratorPurposes.js";
import type { AppModel } from "../../model/appModel.js";
import type { Config, SetAsideProfile } from "../../model/config.js";
import type { ConfiguredAgentProfile } from "../../model/configTables/agentProfiles.js";
import type { CliLimits } from "../../model/usageClis.js";
import type { ProfileLeft } from "../../model/profileChoices.js";
import type { FactNotice } from "./noticeBoard.js";
import { openSettingsAction, type Notices } from "./notices.js";
import { reasonIn, type Reason } from "../../model/refusal.js";

export interface ProfileUsabilityPorts {
	/** The settings as they are when asked. */
	readonly config: () => Config;
	/** The file's profile under the orchestrator's own id, which DevHub runs without. */
	readonly setAside: () => SetAsideProfile | undefined;
	/** A profile by id, as a launch reads it: the orchestrator's own among them. */
	readonly configuredProfile: (
		profileId: string,
	) => ConfiguredAgentProfile | undefined;
	/** The profile resolved on this machine: its CLI found, or why it cannot start. */
	readonly resolveHere: (
		profileId: string,
	) => Promise<
		| { readonly kind: "resolved" }
		| { readonly kind: "failed"; readonly reason: Reason }
	>;
	/** The model as it is when asked. */
	readonly model: () => AppModel;
	readonly notices: Notices;
	/** What each CLI's plan has left, as last read. */
	readonly usage: () => readonly CliLimits[];
	/** When a GUI Agent standing at a usage limit is gone on with (`ConversationFacts.limitResumeAt`). */
	readonly limitResumeAt: (agentId: AgentId) => number | undefined;
	/** The orchestrator's members stopped at a limit, by CLI and reset; none while it does not run. */
	readonly usageWaits: () => readonly {
		readonly cli: string;
		readonly until: number;
	}[];
	/** Whether Claude may go on with the API key where its subscription is out. */
	readonly apiUsable: () => boolean;
}

/** Whether a profile can start a session now, and which one a purpose starts on. */
export class ProfileUsability {
	readonly #ports: ProfileUsabilityPorts;

	constructor(ports: ProfileUsabilityPorts) {
		this.#ports = ports;
	}

	/**
	 * A notice for each profile the settings give a key as plain text, which
	 * DevHub will not start (`plaintextSecretsProblem`) — the orchestrator's
	 * own (`[orchestrator] env`) among them — standing for as long
	 * as the settings say so: the file loads, the other profiles and settings
	 * work, and this one says why it does not.
	 */
	publishUnusableProfiles(config: Config): void {
		const unusable: FactNotice[] = [];
		for (const profile of [
			...config.agent_profiles,
			orchestratorLaunchProfile(config.orchestrator, config.agent_profiles),
		]) {
			const problem = plaintextSecretsProblem(
				{ id: profile.id, displayName: profile.display_name },
				{ env: Object.entries(profile.env), args: profile.args },
			);
			if (problem === undefined) continue;
			unusable.push({
				key: `profile-plaintext:${profile.id}`,
				summary: `プロファイル ${profile.display_name} は、API キーが設定に平文で書かれているため起動できません。`,
				detail:
					"キーを DevHub の保存先に移し、プロファイルのシークレットに指定してください。",
				technical: problem,
				actions: [openSettingsAction],
			});
		}
		// The file's profile under the orchestrator's own id, which DevHub
		// runs without (`withoutReservedProfile`).
		const setAside = this.#ports.setAside();
		if (setAside !== undefined)
			unusable.push({
				key: "profile-reserved-id",
				summary: `プロファイル ${setAside.profile.display_name} は、DevHub が予約している ID のため使われていません。`,
				detail: "設定で別の ID を付けてください。ほかの設定は有効です。",
				technical: reservedProfileProblem({
					displayName: setAside.profile.display_name,
					purposes: setAside.purposes,
					account: setAside.account,
				}),
				actions: [openSettingsAction],
			});
		this.#ports.notices.standing("profiles-unusable", unusable);
	}

	/**
	 * Why `profileId` cannot start a session now, by what DevHub already
	 * knows of its provider (its kind): its CLI not found or the profile not
	 * resolvable (`profileUsability`, refreshed at each handler start); a
	 * usage window at or over `[orchestrator] usage_limit_percent` (the
	 * Task Manager's readings: the background reader and the agents'
	 * `rate_limit_event` / `account/rateLimits/updated`), until its reset;
	 * an agent of it stopped at a usage limit, until the resume is due.
	 * In the `paid` pass, Claude's paid route past its plan (`purposeUsability`).
	 */
	profileUnusable(
		profileId: string,
		pass: PurposePass,
	): Unusable | { readonly route: PaidRoute } | undefined {
		const profile = this.#ports.configuredProfile(profileId);
		if (profile === undefined)
			return {
				provider: "?",
				reason: {
					message: `no profile ${profileId}`,
					shown: `プロファイル ${profileId} がない`,
				},
			};
		const provider = profile.kind;
		const now = Date.now();
		const problem = this.#profileUsability.get(profileId);
		// An open agent of it stopped for want of a sign-in (`signedOut`).
		const signedOut = this.#ports
			.model()
			.workspaces.flatMap((workspace) => workspace.agents)
			.find(
				(agent) =>
					agent.profile.kind === provider && agent.stop?.kind === "sign_in",
			);
		const cli = this.#ports.usage().find((one) => one.cli === provider);
		const limitStops: number[] = [];
		for (const workspace of this.#ports.model().workspaces)
			for (const agent of workspace.agents) {
				const at = this.#ports.limitResumeAt(agent.id);
				if (at !== undefined && agent.profile.kind === provider)
					limitStops.push(at);
			}
		// The orchestrator's members stopped at a limit, which go on when it
		// says so and not at a time of their own: stopped until their reset just the same.
		for (const wait of this.#ports.usageWaits())
			if (wait.cli === provider) limitStops.push(wait.until);
		return purposeUsability(
			{
				provider,
				...(problem === undefined ? {} : { problem }),
				cliNotFound: cli?.note === "cli_not_found",
				windows: accountWindows(cli?.windows ?? []),
				limitStops,
				...(signedOut === undefined ? {} : { signedOut: signedOut.name }),
				threshold: this.#ports.config().orchestrator.usage_limit_percent,
				now,
				// Claude Code goes on past a full window on extra usage, by itself.
				extraUsageRemains:
					provider === "claude" && extraUsageRemains(cli?.extraUsage),
				// Claude goes on with the API key where its subscription is out,
				// by billing's own test (`apiUsable`): `api_switch`, a key
				// readable and the monthly limit allowing it (a limit above $0,
				// DevHub's tracked spend below it, credit not exhausted).
				viaApi: provider === "claude" && this.#ports.apiUsable(),
				apiBeforeExtraUsage: this.#ports.config().claude.api_before_extra_usage,
			},
			pass,
		);
	}

	/**
	 * What `profileId`'s CLI has left of its plan, from the usage readout
	 * as last read (`usageLimits`: the same windows `profileUnusable`
	 * reads, the account's own alone), and why it cannot start a
	 * session now, as the purposes' pick says it: for `profile list`, so
	 * whoever chooses a profile reads both its strengths (`description`)
	 * and what it has left.
	 */
	profileLeft(profileId: string, kind: string): ProfileLeft {
		const cli = this.#ports.usage().find((one) => one.cli === kind);
		const left: ProfileLeft["left"] =
			cli === undefined || cli.note === "cli_not_found"
				? undefined
				: cli.note === "no_plan_limits"
					? { kind: "none" }
					: {
							kind: "windows",
							windows: accountWindows(cli.windows ?? []).map((one) => ({
								window: one.window,
								percent:
									one.usedPercent === undefined
										? null
										: Math.max(0, 100 - one.usedPercent),
								resetsAt: one.resetsAt ?? null,
							})),
						};
		const unusable = this.profileUnusable(profileId, "paid");
		return {
			...(left === undefined ? {} : { left }),
			...(unusable === undefined || "route" in unusable
				? {}
				: {
						limited: {
							reason: unusable.reason,
							...(unusable.until === undefined
								? {}
								: { until: unusable.until }),
						},
					}),
		};
	}

	/** Each profile's start problem (not installed, …), as last checked. */
	readonly #profileUsability = new Map<string, Reason>();

	/** Each purpose's profile as last picked, so a switch is logged once. */
	readonly #purposePicks = new Map<Purpose, string>();

	/**
	 * Check every profile can be resolved here (its CLI found): a purpose's,
	 * and every one the leader may choose for a member (`profile list`'s
	 * `not usable now`, which a member's start refuses).
	 */
	async refreshProfileUsability(): Promise<void> {
		const ids = new Set([
			...Object.values(this.#ports.config().orchestrator.purposes).flatMap(
				(one) => one ?? [],
			),
			...this.#ports.config().agent_profiles.map((one) => one.id),
		]);
		for (const id of ids) {
			const resolved = await this.#ports
				.resolveHere(id)
				.catch((error: unknown) => ({
					kind: "failed" as const,
					reason: reasonOf(error),
				}));
			if (resolved.kind === "failed")
				this.#profileUsability.set(
					id,
					reasonIn(
						resolved.reason,
						(why) => `not usable: ${why}`,
						(why) => why,
					),
				);
			else this.#profileUsability.delete(id);
		}
	}

	/**
	 * `purpose`'s first usable profile now (`pickPurposeProfile`), each switch
	 * logged and put on the board (`purposesActive`).
	 */
	pickPurpose(purpose: Purpose): PurposePick {
		const pick = pickPurposeProfile(
			this.#workingPurposes(),
			purpose,
			(id, pass) => this.profileUnusable(id, pass),
		);
		const now =
			pick.kind === "profile"
				? `${pick.profile}${pick.purpose === purpose ? "" : ` (${pick.purpose})`}${pick.route === undefined ? "" : pick.route === "api" ? " (API 経由)" : " (Extra usage)"}`
				: pick.kind;
		if (this.#purposePicks.get(purpose) !== now) {
			const skipped = pick.kind === "exhausted" ? pick.skipped : [];
			console.info(
				`[devhub] orchestrator purpose ${purpose}: ${this.#purposePicks.get(purpose) ?? "-"} -> ${now}${skipped.length === 0 ? "" : ` (${skipped.map((one) => `${one.profile}: ${one.unusable.reason.message}`).join("; ")})`}`,
			);
			this.#purposePicks.set(purpose, now);
		}
		return pick;
	}

	/**
	 * Each purpose's active profile now, for the board's Orchestrator row:
	 * every purpose whose chain names a profile, with the one a new session
	 * would start on (a fallback's or a paid route said), or `exhausted`.
	 */
	purposesActive(): readonly {
		readonly purpose: Purpose;
		readonly profile: string;
	}[] {
		return PURPOSES.flatMap((purpose) => {
			const pick = pickPurposeProfile(
				this.#ports.config().orchestrator.purposes,
				purpose,
				(id, pass) => this.profileUnusable(id, pass),
			);
			if (pick.kind === "unset") return [];
			const profile =
				pick.kind === "profile"
					? `${pick.profile}${pick.purpose === purpose ? "" : ` (${pick.purpose})`}${pick.route === undefined ? "" : pick.route === "api" ? " (API 経由)" : " (Extra usage)"}`
					: "使えるものがない";
			return [{ purpose, profile }];
		});
	}

	/**
	 * `[orchestrator.purposes]` as the gate checker picks from: no bare
	 * profile (`workingPurposes`). Only `quickText` reads the purposes as
	 * configured.
	 */
	#workingPurposes(): OrchestratorPurposes {
		return workingPurposes(
			this.#ports.config().orchestrator.purposes,
			(id) => this.#ports.configuredProfile(id)?.bare === true,
		);
	}
}
