/**
 * Whether a profile can start a session now, and which profile a purpose of the
 * orchestrator starts on: the facts put together for the rules of
 * `model/purposeUsability.ts` and `model/orchestratorPurposes.ts`.
 */

import type { AgentProfileResolution } from "../../model/intents.js";
import { limitStopOf } from "../../model/agentReading.js";
import { limitOverAt } from "../../model/conversationReadings.js";
import { plaintextSecretsProblem } from "../../model/profileSecrets.js";
import {
	GIVE_ANOTHER_ID,
	reservedProfileProblem,
	type AgentProfileKind,
} from "../../model/agentProfile.js";
import type { AgentProfileId } from "../../model/ids.js";
import { reasonOf } from "../../model/failure.js";
import {
	type PassUsability,
	type PurposePass,
	purposeUsability,
} from "../../model/purposeUsability.js";
import { accountWindows, extraUsageRemains } from "../../model/usage.js";
import { planReading } from "../../model/usageClis.js";
import { orchestratorLaunchProfile } from "../../model/orchestratorLaunch.js";
import {
	PURPOSES,
	pickedWords,
	pickPurposeProfile,
	workingPurposes,
	type Purpose,
	type PurposePick,
	type PurposeProfile,
	skippedWords,
} from "../../model/orchestratorPurposes.js";
import type { AppModel } from "../../model/appModel.js";
import type { Config, SetAsideProfile } from "../../model/config.js";
import type { AgentProfiles } from "./agentProfiles.js";
import type { ProfileLeft } from "../../model/profileChoices.js";
import type { FactNotice } from "./noticeBoard.js";
import { openSettingsAction, type Notices } from "./notices.js";
import { reasonIn, type Reason } from "../../model/refusal.js";
import type { MemberStops } from "../orchestrator/memberStops.js";
import type { UsageLimits } from "./usageLimits.js";

export interface ProfileUsabilityPorts {
	readonly config: () => Config;
	readonly setAside: () => SetAsideProfile | undefined;
	readonly configuredProfile: AgentProfiles["configured"];
	readonly resolveHere: (
		profileId: AgentProfileId,
	) => Promise<
		| { readonly kind: "resolved" }
		| Pick<
				Extract<AgentProfileResolution, { kind: "failed" }>,
				"kind" | "reason"
		  >
	>;
	readonly model: () => AppModel;
	readonly notices: Notices;
	readonly usage: UsageLimits["clis"];
	/** None while the orchestrator does not run. */
	readonly usageWaits: MemberStops["usageWaits"];
	/** Whether Claude may go on with the API key where its subscription is out. */
	readonly apiUsable: () => boolean;
}

export class ProfileUsability {
	readonly #ports: ProfileUsabilityPorts;

	constructor(ports: ProfileUsabilityPorts) {
		this.#ports = ports;
	}

	publishUnusableProfiles(config: Config): void {
		const unusable: FactNotice[] = [];
		for (const profile of [
			...config.agent_profiles,
			orchestratorLaunchProfile(config.orchestrator, config.agent_profiles),
		]) {
			const problem = plaintextSecretsProblem(
				{ id: profile.id, displayName: profile.display_name },
				profile,
			);
			if (problem === undefined) continue;
			unusable.push({
				key: `profile-plaintext:${profile.id}`,
				kind: "profile-plaintext",
				summary: `プロファイル ${profile.display_name} は、API キーが設定に平文で書かれているため起動できません。`,
				detail:
					"キーを DevHub の保存先に移し、プロファイルのシークレットに指定してください。",
				technical: problem,
				actions: [openSettingsAction],
			});
		}
		const setAside = this.#ports.setAside();
		if (setAside !== undefined)
			unusable.push({
				key: "profile-reserved-id",
				summary: `プロファイル ${setAside.profile.display_name} は、DevHub が予約している ID のため使われていません。`,
				detail: `設定で${GIVE_ANOTHER_ID}`,
				technical: reservedProfileProblem(setAside),
				actions: [openSettingsAction],
			});
		this.#ports.notices.standing("profiles-unusable", unusable);
	}

	#usageOf(kind: AgentProfileKind) {
		return this.#ports.usage().find((one) => one.cli === kind);
	}

	profileUnusable(named: string, pass: PurposePass): PassUsability | undefined {
		const profile = this.#ports.configuredProfile(named);
		if (profile === undefined)
			return {
				kind: "unusable",
				unusable: {
					provider: undefined,
					reason: {
						message: `no profile ${named}`,
						shown: `プロファイル ${named} がない`,
					},
				},
			};
		const provider = profile.kind;
		const now = Date.now();
		const problem = this.#profileUsability.get(profile.id);
		const signedOut = this.#ports
			.model()
			.agents.find(
				(agent) =>
					agent.profile.kind === provider && agent.stop?.kind === "sign_in",
			);
		const cli = this.#usageOf(provider);
		const limitStops: number[] = [];
		for (const workspace of this.#ports.model().workspaces)
			for (const agent of workspace.agents) {
				// The stop itself, whether or not DevHub goes on with it by itself.
				const resetsAt = limitStopOf(agent.reading)?.resetsAt;
				if (resetsAt !== undefined && agent.profile.kind === provider)
					limitStops.push(limitOverAt(resetsAt));
			}
		for (const wait of this.#ports.usageWaits())
			if (wait.cli === provider) limitStops.push(limitOverAt(wait.until));
		return purposeUsability(
			{
				provider,
				...(problem === undefined ? {} : { problem }),
				cliNotFound: cli?.note === "cli_not_found",
				windows: accountWindows(cli?.windows),
				limitStops,
				...(signedOut === undefined ? {} : { signedOut: signedOut.name }),
				threshold: this.#ports.config().orchestrator.usage_limit_percent,
				now,
				extraUsageRemains:
					provider === "claude" && extraUsageRemains(cli?.extraUsage),
				viaApi: provider === "claude" && this.#ports.apiUsable(),
				apiBeforeExtraUsage: this.#ports.config().claude.api_before_extra_usage,
			},
			pass,
		);
	}

	profileLeft(profileId: AgentProfileId, kind: AgentProfileKind): ProfileLeft {
		const cli = this.#usageOf(kind);
		const read =
			cli === undefined || cli.note === "cli_not_found"
				? undefined
				: planReading(cli);
		const left: ProfileLeft["left"] =
			read?.kind === "windows"
				? { kind: read.kind, windows: accountWindows(read.windows) }
				: read;
		const usability = this.profileUnusable(profileId, "paid");
		return {
			...(left === undefined ? {} : { left }),
			...(usability?.kind === "unusable"
				? {
						limited: {
							reason: usability.unusable.reason,
							...(usability.unusable.until === undefined
								? {}
								: { until: usability.unusable.until }),
						},
					}
				: {}),
		};
	}

	/** Each profile's start problem (not installed, …), as last checked. */
	readonly #profileUsability = new Map<AgentProfileId, Reason>();

	/** Each purpose's profile as last picked, so a switch is logged once. */
	readonly #purposePicks = new Map<Purpose, string>();

	/**
	 * Every profile, not a purpose's alone: the leader may choose any for a
	 * member.
	 */
	async refreshProfileUsability(): Promise<void> {
		const ids = new Set([
			...Object.values(this.#ports.config().orchestrator.purposes).flatMap(
				(named) =>
					(named ?? []).flatMap(
						(one) => this.#ports.configuredProfile(one)?.id ?? [],
					),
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

	/** The one pick of a purpose, for a start and for the board. */
	#pick(purpose: Purpose): PurposePick {
		return pickPurposeProfile(
			workingPurposes(
				this.#ports.config().orchestrator.purposes,
				(id) => this.#ports.configuredProfile(id)?.bare === true,
			),
			purpose,
			(id, pass) => this.profileUnusable(id, pass),
		);
	}

	pickPurpose(purpose: Purpose): PurposePick {
		const pick = this.#pick(purpose);
		const now =
			pick.kind === "profile" ? pickedWords(pick, purpose) : pick.kind;
		if (this.#purposePicks.get(purpose) !== now) {
			const skipped = pick.kind === "exhausted" ? pick.skipped : [];
			console.info(
				`[devhub] orchestrator purpose ${purpose}: ${this.#purposePicks.get(purpose) ?? "-"} -> ${now}${skipped.length === 0 ? "" : ` (${skippedWords(skipped)})`}`,
			);
			this.#purposePicks.set(purpose, now);
		}
		return pick;
	}

	purposesActive(): readonly PurposeProfile[] {
		return PURPOSES.flatMap((purpose) => {
			const pick = this.#pick(purpose);
			if (pick.kind === "unset") return [];
			return [
				{
					purpose,
					profile:
						pick.kind === "profile"
							? pickedWords(pick, purpose)
							: "使えるものがない",
				},
			];
		});
	}
}
