/**
 * What each Claude Agent runs on: which account of `[claude] accounts`, or
 * which API key once the plan is out. Asked at each start of its CLI
 * (`agentHosts.ts`), and decided again on every round's reading of it.
 *
 * Which account, whether the API and which key are each decided in one place
 * (`agent/claudeAccounts.ts`, `agent/claudeBilling.ts`, `agent/apiKeyPool.ts`;
 * `docs/multi-account.md`, `docs/claude-billing.md`). Here they are made over
 * one set of facts, in their order: an account with room comes before the API
 * key, and the next key before the plan.
 */

import { claudeConfigDir } from "../agent/conversation/claude/sessionFiles.js";
import { THIS_MACHINE } from "../../model/machineId.js";
import type { SessionId, AgentId } from "../../model/ids.js";
import { APP_ROOT } from "./appRoot.js";
import { existsSync, unlinkSync } from "node:fs";
import { rm } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { noticeOf, type Notices } from "./notices.js";
import { Refusal } from "../../model/refusal.js";
import { errorWireAt, withDetail, failureText } from "../../model/failure.js";
import {
	API_BILLING_RECORDS,
	ClaudeBilling,
	type ApiBillingRecord,
	type ApiPeriod,
	type BesideAgent,
	windowsAtSwitch,
	windowsBelowSwitch,
	type ClaudeRound,
} from "../agent/claudeBilling.js";
import {
	sdkBridgeScript,
	type SdkLaunch,
} from "../agent/conversation/claude/sdkBackend.js";
import {
	apiKeySource,
	unreadKey,
	type ApiKeySource,
	type KeyProbe,
} from "../agent/apiKeySource.js";
import { ApiAsides, apiAsidesOf } from "../agent/apiAsides.js";
import { apiAllowance, type ApiSpend } from "../agent/apiSpend.js";
import { ApiKeyPool } from "../agent/apiKeyPool.js";
import {
	ACCOUNT_RECORDS,
	ClaudeAccounts,
	type AccountRecord,
	type ClaudeAccount,
} from "../agent/claudeAccounts.js";
import { localSessionFiles } from "../agent/conversation/claude/sessionFiles.js";
import { placeSecret } from "../secrets/secretLaunch.js";
import { localRuntime } from "../runtime/registry.js";
import { extraUsageRemains, type UsageWindow } from "../../model/usage.js";
import type { ConfiguredAgentProfile } from "../../model/configTables/agentProfiles.js";
import type { Config } from "../../model/config.js";
import { secretRef } from "../../model/secretRef.js";
import type { UsedTokens } from "../../model/tokenIndex.js";
import type { ApiUse } from "../../model/tokenReport.js";
import type { UsageLimitsWire } from "../../ipc/usageLimits.js";
import {
	AgentRecords,
	type KeptIds,
} from "../agent/conversation/agentRecords.js";
import {
	SecretMissing,
	SecretRefused,
	type SecretResolver,
} from "../secrets/resolver.js";
import { JsonShapeRefused } from "../storage/jsonFile.js";
import { KeptFile } from "../storage/keptFile.js";
import type { UsageLimits } from "./usageLimits.js";
import type {
	ConversationHandle,
	RestartOptions,
} from "../agent/conversation/handle.js";
import { expandHome } from "../../model/homePath.js";
import { STATE_FILES } from "../storage/recordFiles.js";

export interface AgentBillingPorts {
	/** The settings as they are when asked. */
	readonly config: () => Config;
	readonly notices: Notices;
	/** The folder of the state file, where what each Agent is on is kept beside it. */
	readonly stateFolder: string;
	/** Which Agents' records are kept, by id (`keptIds`). */
	readonly agentIds: () => KeptIds;
	/** An Agent's name as its row says it, for a notice. */
	readonly agentDisplayName: (agentId: string) => string;
	/** An Agent's conversation, to start its CLI again. */
	readonly conversation: (
		agentId: AgentId,
	) => Promise<Pick<ConversationHandle, "restart">>;
	/** What is known of each key: never the key. */
	readonly keyProbe: Pick<
		KeyProbe,
		"state" | "readable" | "known" | "learned" | "settled"
	>;
	/** This month's spend on the API, as DevHub tracks it. */
	readonly apiSpend: Pick<
		ApiSpend,
		"current" | "read" | "exhausted" | "creditExhausted" | "invalidate"
	>;
	/** What each CLI's plan has left, as last read. */
	readonly usageLimits: Pick<UsageLimits, "wire" | "report">;
	/** The readout is to be drawn again. */
	readonly usageLimitsChanged: (limits: UsageLimitsWire) => void;
	readonly secretResolver: () => Pick<SecretResolver, "resolve">;
	/** A key was wanted and none is registered at `ref`: said, with the way to register it. */
	readonly secretMissing: (ref: string) => void;
	readonly launchEnvironment: () => Readonly<Record<string, string>>;
	/** This profile's user-data directory, where the SDK bridge leaves its word. */
	readonly userDataPath: string;
	/** What an Agent runs on changed: its row says it. */
	readonly changed: () => void;
}

/** What each Claude Agent runs on, an account or an API key, and its moves between them. */
/** The listed accounts (`[claude] accounts`), which run out together: a name no config dir has. */
const ACCOUNTS = "[claude] accounts";

export class AgentBilling {
	readonly #ports: AgentBillingPorts;
	/** Which backend each Claude Agent is on (`claudeBilling.ts`). */
	readonly apiFallback: ClaudeBilling;
	/** Which Claude account each Agent is on (`claudeAccounts.ts`). */
	readonly claudeAccounts: ClaudeAccounts;
	/** The API keys of `[claude] api_keys` (`apiKeyPool.ts`). */
	readonly apiKeys: ApiKeyPool;
	readonly #apiBilling: AgentRecords<ApiBillingRecord>;
	readonly #accountRecords: AgentRecords<AccountRecord>;
	readonly #asides: ApiAsides;
	/** What DevHub's Agents used on the API: the one thing its spend is summed from. */
	readonly apiUse: ApiUse = {
		billed: (machine, session, at) =>
			this.apiFallback.billedAt(machine, session, at),
		asides: () => this.#asides.requests(),
	};

	/** The Agent's CLI again on its session, on what it is given now. */
	readonly #restartAgent = async (
		agentId: string,
		options?: RestartOptions,
	) => {
		await (await this.#ports.conversation(agentId as AgentId)).restart(options);
	};

	/** One notice for the person, per switch. */
	readonly #switchNotice = (text: string) =>
		this.#ports.notices.report(
			noticeOf(withDetail(errorWireAt("api_billing_switched"), text)),
		);

	/** The API refused a request for want of credit: whether another key is left. With none it is out for every Agent. */
	readonly #creditRefused = (agentId: string, key: string | undefined) => {
		const left = this.apiKeys.refused(agentId, key);
		if (left === "none") this.#creditExhausted();
		return left;
	};

	readonly #creditExhausted = () => {
		if (this.#ports.apiSpend.exhausted) return;
		this.#ports.apiSpend.creditExhausted();
		console.log(
			"[devhub] [claude-billing] the API refused a request: the credit balance is too low",
		);
		this.#ports.usageLimitsChanged(this.#ports.usageLimits.wire());
	};

	constructor(ports: AgentBillingPorts) {
		this.#ports = ports;
		const apiBilling = AgentRecords.load(
			join(this.#ports.stateFolder, STATE_FILES.claudeBackend),
			API_BILLING_RECORDS,
			() => this.#ports.agentIds(),
		);
		this.#apiBilling = apiBilling.records;
		this.#ports.notices.fileSaid(apiBilling.refused);
		const accountRecords = this.#loadAccountRecords(
			join(this.#ports.stateFolder, STATE_FILES.claudeAccounts),
		);
		this.#accountRecords = accountRecords.records;
		this.#ports.notices.fileSaid(accountRecords.refused);
		const asides = new KeptFile<readonly UsedTokens[]>(
			join(this.#ports.stateFolder, STATE_FILES.apiAsides),
			{
				empty: [],
				decode: apiAsidesOf,
				text: JSON.stringify,
				lost: "横の質問の API の使用量は空から数えます",
			},
		);
		this.#ports.notices.fileSaid(asides.refused);
		this.#asides = new ApiAsides(asides);
		const periods = new KeptFile<readonly ApiPeriod[]>(
			join(this.#ports.stateFolder, STATE_FILES.apiPeriods),
			{
				empty: [],
				decode: (value) => {
					if (!Array.isArray(value))
						throw new JsonShapeRefused("API の期間のリストではありません");
					return value as readonly ApiPeriod[];
				},
				text: JSON.stringify,
				lost: "API の期間は空から始めます",
			},
		);
		this.#ports.notices.fileSaid(periods.refused);
		this.claudeAccounts = new ClaudeAccounts({
			accounts: () => this.#resolvedClaudeAccounts(),
			weeklyPercent: () =>
				this.#ports.config().claude.api_switch_weekly_percent,
			records: accountRecords.records,
			files: localSessionFiles,
			restart: this.#restartAgent,
			now: () => Date.now(),
			log: (line) => console.log(`[devhub] ${line}`),
			notice: this.#switchNotice,
			changed: () => this.#ports.changed(),
		});
		this.apiKeys = new ApiKeyPool({
			claude: () => this.#ports.config().claude,
			readable: (source) => this.#ports.keyProbe.readable(source),
			now: () => Date.now(),
			log: (line) => console.log(`[devhub] ${line}`),
		});
		this.apiFallback = new ClaudeBilling({
			settings: () => ({
				enabled: this.#ports.config().claude.api_switch,
				source: this.apiKeys.source(),
				apiBeforeExtraUsage: this.#ports.config().claude.api_before_extra_usage,
				fiveHour: this.#ports.config().claude.api_switch_five_hour,
			}),
			keyState: (source) => this.#ports.keyProbe.state(source),
			records: apiBilling.records,
			periods,
			restart: this.#restartAgent,
			subscriptionOf: (profile) => this.#subscriptionOf(profile),
			subscriptionBack: (since, subscription) =>
				this.#claudeSubscriptionBack(since, subscription),
			// The hard monthly limit on DevHub's tracked spend: 0, reached, or
			// no credit left, no API.
			apiAllowance: () => this.#apiAllowance(),
			creditRefused: this.#creditRefused,
			// Read of the account the readout is of alone.
			extraUsageRemains: (subscription) =>
				(subscription === ACCOUNTS ||
					subscription === this.#readoutConfigDir()) &&
				extraUsageRemains(
					this.#ports.usageLimits
						.wire()
						.clis.find((one) => one.cli === "claude")?.extraUsage,
				),
			now: () => Date.now(),
			log: (line) => console.log(`[devhub] ${line}`),
			notice: this.#switchNotice,
			unregistered: (ref) => {
				this.#ports.secretMissing(ref);
			},
			unread: (text) => {
				this.#ports.notices.report(
					noticeOf(withDetail(errorWireAt("api_billing_switched"), text), {
						retry: this.#retryKey,
					}),
				);
			},
			changed: () => this.#ports.changed(),
		});
	}

	/** The account a Claude Agent of this Mac runs on now (`AgentWiringOptions.claudeAccount`). */
	claudeAccount(agentId: AgentId, profile: string): string | undefined {
		return this.claudeAccounts.manages({ machine: THIS_MACHINE, profile })
			? this.claudeAccounts.accountOf(agentId, profile)
			: undefined;
	}

	/** The variables of the account it is on now (`AgentWiringOptions.claudeAccountEnv`). */
	claudeAccountEnv(
		agentId: AgentId,
		profile: string,
	): Readonly<Record<string, string>> | undefined {
		return this.claudeAccounts.currentEnv({
			agentId,
			machine: THIS_MACHINE,
			profile,
		});
	}

	/** What its CLI starts with: the account it is on (`AgentWiringOptions.claudeLaunchEnv`). */
	claudeLaunchEnv(
		agentId: AgentId,
		profile: string,
		session: SessionId | undefined,
	): Readonly<Record<string, string>> | undefined {
		return this.claudeAccounts.launchEnv(
			{
				agentId,
				machine: THIS_MACHINE,
				profile,
				name: this.#ports.agentDisplayName(agentId),
			},
			session,
		);
	}

	/** Whether a new Agent starts on the API key (`AgentWiringOptions.startsOnApi`). */
	startsOnApi(agentId: AgentId, profile: string): boolean {
		this.#noteClaudeWindows();
		// An account with room comes before the API key.
		if (
			this.#subscriptionOf(profile) === ACCOUNTS &&
			!this.claudeAccounts.allOut()
		)
			return false;
		if (this.apiFallback.choice(profile) !== "api") return false;
		this.apiFallback.startOnApi(agentId, profile);
		return true;
	}

	/** The API key's launch of an Agent on it now, asked for at each start of its CLI (`AgentWiringOptions.claudeBackend`). */
	async claudeBackend(agentId: AgentId): Promise<SdkLaunch | undefined> {
		// What is known of each key, and the month's spend, are waited for: at
		// DevHub's start they are nothing yet.
		if (this.apiFallback.mayBeGivenKey(agentId))
			await Promise.all([this.#keysKnown(), this.#ports.apiSpend.read()]);
		if (!this.apiFallback.givesKey(agentId)) return undefined;
		const key = this.apiKeys.source();
		// Resolved now and handed over in a file the bridge reads and
		// deletes (`sdkBridgeMain.ts`): one that cannot be read starts
		// the CLI instead, and the probe is told what it came to.
		try {
			if (key === undefined) throw new Error("no key of the pool is left");
			const launch = await this.#handedOver(agentId, key, agentId);
			this.apiFallback.keyGiven(agentId, key.uri);
			return launch;
		} catch (error: unknown) {
			if (key !== undefined) this.#keyNotRead(key, error);
			this.apiFallback.keyNotGiven(agentId);
			console.log(
				`[devhub] [claude-billing] ${agentId} starts on the CLI: ${failureText(error)}`,
			);
			return undefined;
		}
	}

	/** The Agent's CLI has started as its last start was put together (`AgentWiringOptions.claudeStarted`). */
	claudeStarted(agentId: AgentId): void {
		this.apiFallback.cliStarted(agentId);
	}

	/** Why what the Agent runs on may not be asked for more now (`AgentWiringOptions.claudeMayWrite`). */
	mayWrite(agentId: AgentId, atRest: boolean): string | undefined {
		return this.apiFallback.mayWrite(agentId, atRest);
	}

	/** `key` in a file for one start of the bridge, under `slot`. Rejects when it cannot be read. */
	async #handedOver(
		agentId: AgentId,
		key: ApiKeySource,
		slot: string,
	): Promise<SdkLaunch & { readonly fallback: string }> {
		const value = await this.#ports
			.secretResolver()
			.resolve(key, `${this.#ports.agentDisplayName(agentId)} の API キー`);
		return {
			electron: process.execPath,
			script: sdkBridgeScript(APP_ROOT),
			keyFile: await placeSecret(
				localRuntime(),
				`${slot}.ANTHROPIC_API_KEY`,
				value,
			),
			fallback: this.#backendFallbackPath(slot),
		};
	}

	/** What is known of each key, once it is: at DevHub's start it is nothing yet. */
	async #keysKnown(): Promise<void> {
		await Promise.all(
			this.#ports
				.config()
				.claude.api_keys.map((key) =>
					this.#ports.keyProbe.known(secretRef(key)),
				),
		);
	}

	/** Whether the API may be used now, by the hard monthly limit. */
	#apiAllowance() {
		return apiAllowance(
			this.#ports.config().claude.api_monthly_limit_usd,
			this.#ports.apiSpend.current(),
		);
	}

	/**
	 * What a side question of a Claude Agent on this Mac is answered on
	 * (`AgentWiringOptions.claudeBeside`): what the Agent is on now. Nothing
	 * of the Agent moves, neither its account nor its record on the API,
	 * for its own turn may be running on them. So where the Agent's next start
	 * would go back to the subscription (the limit reached, a key that cannot
	 * be read), the question is refused instead, saying so.
	 */
	async claudeBeside(agentId: AgentId, profile: string): Promise<BesideAgent> {
		const env = this.claudeAccountEnv(agentId, profile);
		if (!this.apiFallback.onApi(agentId))
			return { env, sdk: undefined, ended: () => Promise.resolve() };
		await this.#ports.apiSpend.read();
		const allowance = this.#apiAllowance();
		if (!allowance.allowed) {
			const { blocked, why } = allowance;
			const later =
				why === "unread" || why === "unreadable"
					? "少ししてから、もう一度聞いてください。"
					: `${
							why === "reached"
								? "マスターが設定の「月間の API 上限」を上げるか、"
								: ""
						}エージェントの番が終わってサブスクリプションに戻ってから、もう一度聞いてください。`;
			const next = `このエージェントは今 API で動いているので、横の質問にも答えません。${later}`;
			throw new Refusal(
				`${blocked.message}。${next}`,
				`${blocked.shown}。${next}`,
			);
		}
		await this.#keysKnown();
		const key = this.apiKeys.source();
		const unread = (why: string) =>
			new Refusal(
				`このエージェントは今 API で動いていますが、横の質問に渡す API キーを読めませんでした: ${why}。マスターが設定の「API キーを使う順」を確かめてから、もう一度聞いてください。`,
			);
		if (key === undefined) throw unread("使えるキーがありません");
		let sdk: SdkLaunch & { readonly fallback: string };
		try {
			sdk = await this.#handedOver(agentId, key, `${agentId}-aside`);
		} catch (error: unknown) {
			this.#keyNotRead(key, error);
			throw unread(
				failureText(
					error instanceof SecretRefused ? (error.cause ?? error) : error,
				),
			);
		}
		return {
			env,
			sdk,
			ended: async ({ used, creditRefused }) => {
				// Written by a bridge that could not read the key and ran the
				// CLI: the answer was the subscription's.
				const onSubscription = existsSync(sdk.fallback);
				for (const file of [sdk.fallback, sdk.keyFile])
					await rm(file, { force: true }).catch((error: unknown) => {
						console.warn(
							`[devhub] [claude-billing] ${file} was not removed: ${failureText(error)}`,
						);
					});
				if (onSubscription) return;
				// Known of the key as from a turn it stops, but nothing of the
				// Agent moves: its own turn, if one runs, has not been refused.
				if (creditRefused) this.#creditRefused(agentId, key.uri);
				if (used === undefined) {
					if (creditRefused) return;
					console.log(
						`[devhub] [claude-billing] a side question of ${agentId} ended on the API without saying what it used: not counted`,
					);
					return;
				}
				this.#asides.add({ ...used, at: Date.now() });
				this.#ports.apiSpend.invalidate();
				this.#ports.usageLimitsChanged(this.#ports.usageLimits.wire());
			},
		};
	}

	/** What a read of `key` that failed came to, told to what is known of it. */
	#keyNotRead(key: ApiKeySource, error: unknown): void {
		// The source's own reason is what the person reads: the rest of the
		// refusal says whose key it is and whom an Agent asks.
		this.#ports.keyProbe.learned(
			key,
			error instanceof SecretMissing
				? "missing"
				: unreadKey(
						failureText(
							error instanceof SecretRefused ? (error.cause ?? error) : error,
						),
					),
		);
	}

	/** The read the person asked for, while it is under way: 1Password asks them once. */
	#readingAgain: Promise<void> | undefined;

	/**
	 * The person's 「再試行」 on an API key that could not be read: the keys known
	 * to be so are read once more, in their order, until one can be; refused
	 * with why when none can. It moves no Agent: what follows a key that can be
	 * read is `ClaudeBilling`'s, by the settings, and the person's answer where
	 * they ask for one.
	 */
	readKeyAgain(): Promise<void> {
		this.#readingAgain ??= this.#readUnreadKeys().finally(() => {
			this.#readingAgain = undefined;
			this.#ports.changed();
		});
		return this.#readingAgain;
	}

	async #readUnreadKeys(): Promise<void> {
		const { keyProbe } = this.#ports;
		const unread = (key: ApiKeySource): string | undefined => {
			const state = keyProbe.state(key);
			return typeof state === "object" ? state.unread : undefined;
		};
		let refused: string | undefined;
		for (const key of this.#ports.config().claude.api_keys.map(secretRef)) {
			if (unread(key) === undefined) continue;
			try {
				await this.#ports.secretResolver().resolve(key, "Claude の API キー");
				keyProbe.learned(key, "registered");
				return;
			} catch (error: unknown) {
				this.#keyNotRead(key, error);
				// None there after all: said with the way to register it (`secretMissing`).
				refused ??= unread(key);
			}
		}
		if (refused !== undefined)
			throw new Refusal(`Claude の API キーを読めませんでした: ${refused}`);
	}

	/** The same from a notice: a read that fails again is said by one with the button. */
	readonly #retryKey = (): Promise<void> =>
		this.readKeyAgain().catch(
			this.#ports.notices.sayFailure("Claude の API キーの読み込み", {
				retry: this.#retryKey,
			}),
		);

	/** The key an Agent stopped at the 5-hour limit waited for is registered: it goes on with it. */
	async continueOnApi(agentId: string): Promise<void> {
		const source =
			this.apiKeys.source() ??
			apiKeySource(this.#ports.config().claude.api_keys);
		// The answer below asks whether the key can be read: known by then.
		if (source !== undefined) await this.#ports.keyProbe.settled(source);
		this.apiFallback.answer(agentId, "api");
		this.#ports.changed();
	}

	/** One Agent, read by a round: moved to another account, another key or back, when it is due (`AgentWiringOptions.observeBilling`). */
	observeBilling(round: ClaudeRound): void {
		const { agent } = round;
		this.#noteClaudeWindows();
		// Its bridge could not read the key and runs the CLI instead.
		const fallback = this.#backendFallbackPath(agent.id);
		if (existsSync(fallback)) {
			try {
				unlinkSync(fallback);
			} catch {
				// Gone already: it was seen.
			}
			const label = this.apiFallback.keyOf(agent.id);
			const key =
				label === undefined ? this.apiKeys.source() : secretRef(label);
			if (key !== undefined)
				this.#ports.keyProbe.learned(
					key,
					unreadKey(
						"API キーはありますが、それを渡したファイルを Claude が始まるときに読めませんでした。次に始まるときに、もう一度渡します。",
					),
				);
			this.apiFallback.keyRefused(agent.id);
		}
		// The accounts are the plan's: one on the API is none of theirs.
		if (
			!this.apiFallback.onApi(agent.id) &&
			!this.claudeAccounts.observe(round)
		)
			return;
		this.apiFallback.observe(round);
	}

	/** The Agents there are now: what is kept of one that has gone goes with it. */
	agentsChanged(): void {
		this.#apiBilling.prune();
		this.#accountRecords.prune();
		this.apiFallback.follow(this.#ports.agentIds());
	}

	/** `claude-accounts.json`. */
	#loadAccountRecords(path: string) {
		return AgentRecords.load(path, ACCOUNT_RECORDS, () =>
			this.#ports.agentIds(),
		);
	}

	/**
	 * `[claude] accounts`, resolved: each listed Claude profile with its
	 * config dir (`claudeConfigDir`), `~/` expanded on this Mac.
	 */
	#resolvedClaudeAccounts(): readonly ClaudeAccount[] {
		return this.#ports.config().claude.accounts.flatMap((id) => {
			const profile = this.#ports
				.config()
				.agent_profiles.find((one) => one.id === id);
			if (profile?.kind !== "claude") return [];
			return [
				{
					id,
					name: profile.display_name,
					configDir: this.#configDirOf(profile),
				},
			];
		});
	}

	/** A Claude profile's config dir on this Mac: whose sign-in, and so whose windows, its Agents run on. */
	#configDirOf(profile: ConfiguredAgentProfile): string {
		const home = homedir();
		return expandHome(
			claudeConfigDir(
				profile.env["CLAUDE_CONFIG_DIR"],
				this.#ports.launchEnvironment()["CLAUDE_CONFIG_DIR"],
				home,
			),
			home,
		);
	}

	/** The account the usage readout is of: that of the first Claude profile, which the reader reads (`usageReaders.ts`). */
	#readoutConfigDir(): string | undefined {
		const profile = this.#ports
			.config()
			.agent_profiles.find((one) => one.kind === "claude");
		return profile === undefined ? undefined : this.#configDirOf(profile);
	}

	/** The subscription `profile`'s Agents run on (`ClaudeBillingOptions.subscriptionOf`): the listed accounts are one together. */
	#subscriptionOf(id: string): string {
		if (this.claudeAccounts.manages({ machine: THIS_MACHINE, profile: id }))
			return ACCOUNTS;
		const profile = this.#ports
			.config()
			.agent_profiles.find((one) => one.id === id);
		return profile === undefined ? "" : this.#configDirOf(profile);
	}

	/**
	 * A Claude Agent of this Mac reported windows: they are its account's.
	 * Answers whether that is the account the usage readout is of.
	 */
	reported(
		agentId: AgentId,
		profile: string,
		windows: readonly UsageWindow[],
	): boolean {
		const account = this.claudeAccount(agentId, profile);
		if (account !== undefined) this.claudeAccounts.reported(account, windows);
		const on = this.#ports
			.config()
			.agent_profiles.find((one) => one.id === (account ?? profile));
		return (
			on !== undefined && this.#configDirOf(on) === this.#readoutConfigDir()
		);
	}

	/** The file the SDK bridge of `agentId` writes when it fell back to the CLI. */
	#backendFallbackPath(agentId: string): string {
		return join(this.#ports.userDataPath, "claude-backend-fallback", agentId);
	}

	/** Whether `subscription` reads as back: an account of the list read with room, or every window below 100%, seen after `since`. */
	#claudeSubscriptionBack(since: number, subscription: string): boolean {
		if (subscription === ACCOUNTS) return this.claudeAccounts.roomSince(since);
		// Read of the readout's account alone: another is back at its reset.
		if (subscription !== this.#readoutConfigDir()) return false;
		const claude = this.#ports.usageLimits
			.report()
			.clis.find((one) => one.cli === "claude");
		return windowsBelowSwitch(
			claude?.windows ?? [],
			this.#ports.config().claude.api_switch_weekly_percent,
			since,
		);
	}

	/**
	 * What is read at its switch point by a window now (the 5-hour window
	 * full, the weekly at `api_switch_weekly_percent`), of the readout's
	 * account and of the listed ones together: noted, for idle Agents and new
	 * sessions on it to go on the API key.
	 */
	#noteClaudeWindows(): void {
		const back = this.claudeAccounts.enabled
			? this.claudeAccounts.firstBack()
			: undefined;
		if (back !== undefined)
			this.apiFallback.noteExhausted(back.resetsAt, back.which, ACCOUNTS);
		const read = this.#readoutConfigDir();
		if (read === undefined) return;
		const claude = this.#ports.usageLimits
			.wire()
			.clis.find((one) => one.cli === "claude");
		for (const { resetsAt, which } of windowsAtSwitch(
			claude?.windows ?? [],
			this.#ports.config().claude.api_switch_weekly_percent,
			Date.now(),
		))
			this.apiFallback.noteExhausted(resetsAt, which, read);
	}
}
