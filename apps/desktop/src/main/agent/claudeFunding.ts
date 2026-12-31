/**
 * What pays for a Claude Agent, in its order: the accounts of `[claude]
 * accounts` while one has room, then what `ClaudeBilling` decides between the
 * API key and the plan's extra usage. And which subscription a profile's Agents
 * are on, by whose windows that is decided (`docs/claude-billing.md`, "What is
 * detectable").
 */

import { type SeenCliLimits } from "../../model/usageClis.js";
import type { AgentProfileId } from "../../model/ids.js";
import { extraUsageRemains, type UsageWindow } from "../../model/usage.js";
import type { ClaudeAccounts, AgentOnProfile } from "./claudeAccounts.js";
import {
	ClaudeBilling,
	type ClaudeBillingOptions,
	type ClaudeRound,
	windowsAtSwitch,
	windowsBelowSwitch,
} from "./claudeBilling.js";
import { CLAUDE_ACCOUNTS } from "../../model/agentProfile.js";

/** The listed accounts together, by a name no config dir has. */
const ACCOUNTS = CLAUDE_ACCOUNTS;

export interface ClaudeFundingOptions {
	readonly accounts: ClaudeAccounts;
	/** The config dir of a Claude profile, by its id, as an account is named: whose sign-in it is. Undefined: no such profile. */
	readonly configDirOf: (account: string) => string | undefined;
	/** The config dir of the sign-in the usage readout is of; undefined: there is none. */
	readonly readoutConfigDir: () => string | undefined;
	/** What that readout last said; undefined: nothing yet. */
	readonly readout: () =>
		| Pick<SeenCliLimits, "windows" | "extraUsage">
		| undefined;
	/** `[claude] api_switch_weekly_percent`. */
	readonly weeklyPercent: () => number;
	readonly billing: Omit<
		ClaudeBillingOptions,
		"subscriptionOf" | "subscriptionBack" | "extraUsageRemains"
	>;
}

export class ClaudeFunding {
	readonly #options: ClaudeFundingOptions;
	/** Which backend each Agent is on, once the accounts have no room. */
	readonly billing: ClaudeBilling;

	constructor(options: ClaudeFundingOptions) {
		this.#options = options;
		this.billing = new ClaudeBilling({
			...options.billing,
			subscriptionOf: (profileId) => this.#subscriptionOf(profileId),
			subscriptionBack: (since, subscription) =>
				this.#back(since, subscription),
			// Read of the account the readout is of alone.
			extraUsageRemains: (subscription) =>
				(subscription === ACCOUNTS ||
					subscription === options.readoutConfigDir()) &&
				extraUsageRemains(options.readout()?.extraUsage),
		});
	}

	#subscriptionOf(profileId: AgentProfileId): string {
		return this.#options.accounts.managesHere(profileId)
			? ACCOUNTS
			: (this.#options.configDirOf(profileId) ?? "");
	}

	#back(since: number, subscription: string): boolean {
		const { accounts, readoutConfigDir, readout, weeklyPercent } =
			this.#options;
		if (subscription === ACCOUNTS) return accounts.roomSince(since);
		// Another than the readout's is back at its reset.
		if (subscription !== readoutConfigDir()) return false;
		return windowsBelowSwitch(readout()?.windows ?? [], weeklyPercent(), since);
	}

	/** The windows at their switch point now, told to `billing`: for idle Agents and new sessions to go on the API key. */
	#noteWindows(): void {
		const { accounts, readoutConfigDir, readout, weeklyPercent } =
			this.#options;
		const back = accounts.enabled ? accounts.firstBack() : undefined;
		if (back !== undefined)
			this.billing.noteExhausted(back.resetsAt, back.which, ACCOUNTS);
		const read = readoutConfigDir();
		if (read === undefined) return;
		for (const { resetsAt, which } of windowsAtSwitch(
			readout()?.windows ?? [],
			weeklyPercent(),
			this.#options.billing.now(),
		))
			this.billing.noteExhausted(resetsAt, which, read);
	}

	/** Whether a new Agent of `profile` starts on the API key; `billing` is told that it does. */
	startsOnApi(agent: AgentOnProfile): boolean {
		this.#noteWindows();
		if (
			this.#subscriptionOf(agent.profileId) === ACCOUNTS &&
			!this.#options.accounts.allOut()
		)
			return false;
		if (this.billing.choice(agent.profileId) !== "api") return false;
		this.billing.startOnApi(agent);
		return true;
	}

	/** One Agent, read by a round: moved to another account, another key or back, when it is due. */
	observe(round: ClaudeRound): void {
		this.#noteWindows();
		// The accounts are the plan's: one on the API is none of theirs.
		if (
			!this.billing.onApi(round.agent.id) &&
			!this.#options.accounts.observe(round)
		)
			return;
		this.billing.observe(round);
	}

	/**
	 * An Agent of `profile` on this Mac reported windows: they are of the
	 * account it is on. Answers whether that is the one the readout is of.
	 */
	reported(agent: AgentOnProfile, windows: readonly UsageWindow[]): boolean {
		const { accounts, configDirOf, readoutConfigDir } = this.#options;
		const managed = accounts.managesHere(agent.profileId);
		const on = managed ? accounts.accountOf(agent) : agent.profileId;
		if (managed) accounts.reported(on, windows);
		const dir = configDirOf(on);
		return dir !== undefined && dir === readoutConfigDir();
	}
}
