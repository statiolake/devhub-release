/**
 * What is left of each CLI's plan and what the API key spends, as the
 * Sidebar's readout, Settings and `devhub --tell usage` say it: the windows
 * the Agents and the background readers report (`usageLimits.ts`,
 * `usageReaders.ts`), whether the key is there, and this month's spend on it.
 * Which of them an Agent runs on is `agentBilling.ts`'s.
 */

import { type Notices } from "./notices.js";
import {
	USAGE_LIMIT_CALLS,
	type UsageLimitsWire,
} from "../../ipc/usageLimits.js";
import type { KeyStateWire } from "../../ipc/appShell.js";
import type { LateServices } from "./lateServices.js";
import type { Config } from "../../model/config.js";
import { apiKeySource } from "../agent/claudeBilling.js";
import {
	KEY_PROBE_TTL_MS,
	KeyProbe,
	type KeyReadable,
} from "../agent/apiKeySource.js";
import { ApiSpend } from "../agent/apiSpend.js";
import { apiUsageLine } from "../agent/apiUsageLine.js";
import { UsageLimits, usageReadingListener } from "./usageLimits.js";
import { startUsageReaders, type UsageReaders } from "./usageReaders.js";
import { spawnLineProcess } from "../process/lineProcess.js";
import { localRuntime } from "../runtime/registry.js";
import { changed } from "../pageStates.js";
import { nobodyLooking, type PollCadence } from "./pollCadence.js";

export interface UsageReadoutPorts {
	readonly config: () => Config;
	/** What DevHub runs from its start on; what is asked while it starts has none yet. */
	readonly services: LateServices;
	readonly notices: Notices;
	/** Whether a secret is there to read, the secret never read. */
	readonly readable: KeyReadable;
	/** The PATH this Mac looks a command up in. */
	readonly searchPath: () => string;
	/** DevHub's version, as the readers name themselves to a CLI. */
	readonly clientVersion: () => string;
	/** What the person is doing with DevHub, and when that moves. */
	readonly presence: Pick<PollCadence, "presence" | "onChange">;
	/** Every page draws the readout again. */
	/** The Settings window says the key anew. */
	readonly redrawSettings: () => void;
}

export class UsageReadout {
	readonly #ports: UsageReadoutPorts;
	/** The Sidebar's usage-limits readout. See `usageLimits.ts`. */
	readonly limits = new UsageLimits();
	/**
	 * This month's API spend as DevHub tracks it (`apiSpend.ts`): the requests
	 * of the sessions its Agents ran on API (the periods in `api-periods.json`)
	 * and the side questions they answered on it, at list price. Each sum starts the next reading of the transcripts.
	 */
	readonly spend = new ApiSpend({
		limit: () => this.#ports.config().claude.api_monthly_limit_usd,
		spend: (from, now) => {
			const { tokenUsage, billing } = this.#ports.services;
			return tokenUsage.apiBilledCost(from, now, billing.apiUse);
		},
		read: () => this.#ports.services.tokenUsage.spendRead(),
	});
	/** What is known of each of Claude's API keys: cheap, cached briefly, never the key. */
	readonly keys = new KeyProbe(
		(source) => this.#ports.readable(source),
		Date.now,
		() => this.#keyAnswered(),
	);
	/**
	 * Ask the probe every `KEY_PROBE_TTL_MS` while the API switch is on, so a
	 * key added or removed by hand (the Keychain, the file) redraws the API part
	 * within the probe's window, without `secrets set`.
	 */
	#keyTimer: ReturnType<typeof setInterval> | undefined;
	/** The background readers of each CLI's plan limits, once started. */
	#readers: UsageReaders | undefined;

	constructor(ports: UsageReadoutPorts) {
		this.#ports = ports;
	}

	/** The readout with Claude's API part (`apiUsageLine.ts`), while `api_switch` is on. */
	#withApi(limits: UsageLimitsWire): UsageLimitsWire {
		const claude = this.#ports.config().claude;
		if (!claude.api_switch) return limits;
		const credit = this.spend.current();
		const api = apiUsageLine({
			apiSwitch: claude.api_switch,
			key: this.keyState(),
			apiKey: apiKeySource(claude.api_keys),
			limitUsd: claude.api_monthly_limit_usd,
			credit,
		});
		if (api === undefined) return limits;
		const has = limits.clis.some((one) => one.cli === "claude");
		return {
			...limits,
			clis: has
				? limits.clis.map((one) =>
						one.cli === "claude" ? { ...one, api } : one,
					)
				: [...limits.clis, { cli: "claude", api }],
		};
	}

	/**
	 * What is known of the first API key `[claude]` names, never the key, for
	 * Settings, the readout and `devhub --tell usage`; undefined: none is
	 * named, or nothing is known yet.
	 */
	keyState(): KeyStateWire | undefined {
		const source = apiKeySource(this.#ports.config().claude.api_keys);
		return source === undefined ? undefined : this.keys.state(source);
	}

	/** The readout moved: the Sidebar, and the orchestrator's mode. */
	changed(limits: UsageLimitsWire): void {
		changed(USAGE_LIMIT_CALLS.onUsageLimits);
		// Full switches to saving over `saving_threshold`, and back.
		this.#ports.services.orchestrator.modes.observeUsage(limits);
	}

	/** The Usage readout's API part, and Settings, redraw: a key came or went. */
	#keyAnswered(): void {
		queueMicrotask(() => {
			this.changed(this.limits.wire());
			this.#ports.redrawSettings();
		});
	}

	#watchKey(): void {
		this.#keyTimer ??= setInterval(() => {
			if (!this.#ports.config().claude.api_switch) return;
			this.keyState();
		}, KEY_PROBE_TTL_MS);
		this.#keyTimer.unref?.();
	}

	/**
	 * Start reading each CLI's plan limits in the background, once the window
	 * is up: one process per CLI with a profile, the first profile of its kind
	 * (`usageReaders.ts`). A failure is said once on the root surface. A
	 * settings file that would not parse has no profiles, and is already said.
	 */
	start(): void {
		this.#watchKey();
		const config = this.#ports.config();
		const { presence } = this.#ports;
		const quiet = () => nobodyLooking(presence.presence);
		this.#readers = startUsageReaders({
			profiles: config.agent_profiles,
			runtime: localRuntime(),
			searchPath: this.#ports.searchPath(),
			clientVersion: this.#ports.clientVersion(),
			spawn: spawnLineProcess,
			quiet,
			agentReadAt: (cli) => this.limits.agentReadAt(cli),
			...usageReadingListener(this.limits, (limits) => this.changed(limits)),
			report: (failure) => {
				this.#ports.notices.sayFailure("CLI の使用量上限の読み取り")(failure);
			},
		});
		// Each listed Claude account read on its own (`[claude] accounts`):
		// what decides when an Agent moves to the next. Not drawn in the
		// Sidebar, which keeps reading the first profile as before.
		const accounts = this.#ports.services.billing.claudeAccounts;
		if (accounts.enabled) {
			const readers = config.claude.accounts.flatMap((id) => {
				const profile = config.agent_profiles.find((one) => one.id === id);
				if (profile === undefined) return [];
				return [
					startUsageReaders({
						profiles: [profile],
						runtime: localRuntime(),
						searchPath: this.#ports.searchPath(),
						clientVersion: this.#ports.clientVersion(),
						spawn: spawnLineProcess,
						quiet,
						deliver: (_cli, reading) => {
							if (reading.kind === "windows")
								accounts.reading(id, reading.windows);
						},
						note: () => undefined,
						problem: () => undefined,
						report: () => undefined,
						log: (line) => {
							console.log(
								line.replace(
									"usage reader claude",
									`usage reader claude (${id})`,
								),
							);
						},
					}),
				];
			});
			const main = this.#readers;
			this.#readers = {
				stop: () => {
					main.stop();
					for (const reader of readers) reader.stop();
				},
				wake: () => {
					main.wake();
					for (const reader of readers) reader.wake();
				},
			};
		}
		// Somebody may be looking again: a wait stretched while
		// nobody was ends (`usageReaders.ts`, "Nobody looking").
		presence.onChange(() => {
			if (!quiet()) this.#readers?.wake();
		});
	}

	/** The readout as the pages draw it. */
	wire(): UsageLimitsWire {
		return this.#withApi(this.limits.wire());
	}

	/**
	 * A secret changed: the key probe looks again now, "no credit left" is
	 * re-checked (a new key may be another organization's), and the readout and
	 * Settings follow.
	 */
	secretsChanged(): void {
		this.keys.invalidate();
		this.spend.recheck();
		this.#keyAnswered();
	}

	/** DevHub quits: nothing is read any more. */
	stop(): void {
		this.#readers?.stop();
		if (this.#keyTimer !== undefined) clearInterval(this.#keyTimer);
	}
}
