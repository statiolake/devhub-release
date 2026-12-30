/**
 * What is left of each CLI's plan and what the API key spends, as the Sidebar's
 * readout, Settings and `devhub --tell usage` say it. Which of them an Agent
 * runs on is `agentBilling.ts`'s.
 */

import type { KeyState } from "../../model/apiKey.js";
import { failureText } from "../../model/failure.js";
import { settingsProfile } from "../../model/configuredProfiles.js";
import { type Notices } from "./notices.js";
import {
	USAGE_LIMIT_CALLS,
	type UsageLimitsWire,
} from "../../ipc/usageLimits.js";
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
	readonly services: LateServices;
	readonly notices: Notices;
	readonly readable: KeyReadable;
	readonly searchPath: () => string;
	readonly clientVersion: () => string;
	readonly presence: Pick<PollCadence, "presence" | "onChange">;
	readonly redrawSettings: () => void;
}

export class UsageReadout {
	readonly #ports: UsageReadoutPorts;
	readonly limits = new UsageLimits();
	readonly spend = new ApiSpend({
		limit: () => this.#ports.config().claude.api_monthly_limit_usd,
		spend: (from, now) => {
			return this.#ports.services.tokenUsage.apiBilledCost(from, now);
		},
		refresh: () => this.#ports.services.tokenUsage.refresh(),
		moved: () => this.changed(this.limits.wire()),
		read: () => this.#ports.services.tokenUsage.spendRead(),
	});
	readonly keys = new KeyProbe(
		(source) => this.#ports.readable(source),
		Date.now,
		() => this.#keyAnswered(),
	);
	/**
	 * Asked while the API switch is on (`docs/claude-billing.md`, "After a key is
	 * registered").
	 */
	#keyTimer: ReturnType<typeof setInterval> | undefined;
	#readers: UsageReaders | undefined;

	constructor(ports: UsageReadoutPorts) {
		this.#ports = ports;
	}

	/** With Claude's API part, while `api_switch` is on. */
	#withApi(limits: UsageLimitsWire): UsageLimitsWire {
		const claude = this.#ports.config().claude;
		if (!claude.api_switch) return limits;
		const credit = this.spend.current();
		const api = apiUsageLine({
			enabled: claude.api_switch,
			key: this.keyState(),
			source: apiKeySource(claude.api_keys),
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
	 * What is known of the first API key `[claude]` names, never the key.
	 * `undefined`: none is named, or nothing is known yet.
	 */
	keyState(): KeyState | undefined {
		const source = apiKeySource(this.#ports.config().claude.api_keys);
		return source === undefined ? undefined : this.keys.state(source);
	}

	changed(limits: UsageLimitsWire): void {
		changed(USAGE_LIMIT_CALLS.onUsageLimits);
		this.#ports.services.orchestrator.modes.observeUsage(limits.clis);
	}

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

	start(): void {
		this.#watchKey();
		const config = this.#ports.config();
		const { presence } = this.#ports;
		const quiet = () => nobodyLooking(presence.presence);
		const run = {
			runtime: localRuntime(),
			searchPath: this.#ports.searchPath(),
			clientVersion: this.#ports.clientVersion(),
			spawn: spawnLineProcess,
			quiet,
		};
		this.#readers = startUsageReaders({
			...run,
			profiles: config.agent_profiles,
			agentReadAt: (cli) => this.limits.agentReadAt(cli),
			...usageReadingListener(this.limits, (limits) => this.changed(limits)),
			report: (failure) => {
				this.#ports.notices.sayFailure("CLI の使用量上限の読み取り")(failure);
			},
		});
		// Each account of `[claude] accounts` is read on its own, for when an Agent
		// moves to the next (`docs/multi-account.md`). The Sidebar does not draw
		// them.
		const accounts = this.#ports.services.billing.claudeAccounts;
		if (accounts.enabled) {
			const readers = config.claude.accounts.flatMap((id) => {
				const profile = settingsProfile(config, id);
				if (profile === undefined) return [];
				return [
					startUsageReaders({
						...run,
						profiles: [profile],
						deliver: (_cli, reading) => {
							if (reading.kind === "windows")
								accounts.reading(id, reading.windows);
						},
						note: () => undefined,
						problem: () => undefined,
						// On the log only: the account is not drawn either.
						report: (failure) => {
							console.warn(
								`[devhub] the plan limits of Claude account ${id} were not read: ${failureText(failure)}`,
							);
						},
						account: id,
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
		presence.onChange(() => {
			if (!quiet()) this.#readers?.wake();
		});
	}

	wire(): UsageLimitsWire {
		return this.#withApi(this.limits.wire());
	}

	/**
	 * "No credit left" is checked again too: a new key may be another
	 * organization's.
	 */
	secretsChanged(): void {
		this.keys.invalidate();
		this.spend.recheck();
		this.#keyAnswered();
	}

	stop(): void {
		this.#readers?.stop();
		if (this.#keyTimer !== undefined) clearInterval(this.#keyTimer);
	}
}
