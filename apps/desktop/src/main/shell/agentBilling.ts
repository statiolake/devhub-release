/**
 * What each Claude Agent runs on: which account of `[claude] accounts`, or
 * which API key once the plan is out. Asked at each start of its CLI
 * (`agentHosts.ts`), and decided again on every round's reading of it.
 *
 * Which account, whether the API and which key are each decided in one place
 * (`agent/claudeAccounts.ts`, `agent/claudeBilling.ts`, `agent/apiKeyPool.ts`),
 * and their order in `agent/claudeFunding.ts` (`docs/multi-account.md`,
 * `docs/claude-billing.md`). Here they are given the settings, the files and
 * the machines.
 */

import { API_KEY_VARIABLE } from "../../model/apiKey.js";
import { CLAUDE_KEY } from "../../model/secretUse.js";
import { readProfile } from "./usageReaders.js";
import { withoutStop } from "../../model/cutText.js";
import { CLAUDE } from "../../model/configTables/claude.js";
import type { Runs } from "../agent/conversation/conversation.js";
import {
	launchProfile,
	settingsProfile,
} from "../../model/configuredProfiles.js";
import {
	claudeConfigDir,
	localSessionFiles,
} from "../agent/conversation/claude/sessionFiles.js";
import { THIS_MACHINE, type AgentOnMachine } from "../../model/machineId.js";
import type { SessionId, AgentId } from "../../model/ids.js";
import { homedir } from "node:os";
import { join } from "node:path";
import { type Notices, noticeAbout } from "./notices.js";
import {
	bothRead,
	type Reason,
	reasonIn,
	Refusal,
} from "../../model/refusal.js";
import { unreadReason } from "../failureReason.js";
import { failureText } from "../../model/failure.js";
import {
	API_BILLING_RECORDS,
	API_PERIODS,
	type ClaudeBilling,
	type ApiBillingRecord,
	type ApiPeriod,
	type BesideAgent,
	type ClaudeRound,
	accountsHere,
} from "../agent/claudeBilling.js";
import { type ApiKeyStart } from "../agent/conversation/claude/apiKeyStart.js";
import {
	apiKeySource,
	unreadKey,
	type KeyProbe,
} from "../agent/apiKeySource.js";
import { ClaudeFunding } from "../agent/claudeFunding.js";
import { apiAllowance, type ApiSpend } from "../agent/apiSpend.js";
import { ApiKeyPool } from "../agent/apiKeyPool.js";
import {
	ACCOUNT_RECORDS,
	ClaudeAccounts,
	type AccountRecord,
	type ClaudeAccount,
	type AgentOnProfile,
	type AccountStart,
} from "../agent/claudeAccounts.js";
import { dropSecrets, placeSecret } from "../secrets/secretLaunch.js";
import type { UsageWindow } from "../../model/usage.js";
import type { ConfiguredAgentProfile } from "../../model/configTables/agentProfiles.js";
import type { Config } from "../../model/config.js";
import { type SecretRef, secretRef } from "../../model/secretRef.js";
import type { UsedTokens } from "../../model/tokenRequest.js";
import {
	AgentRecords,
	type KeptIds,
} from "../agent/conversation/agentRecords.js";
import {
	SecretMissing,
	SecretRefused,
	type SecretResolver,
} from "../secrets/resolver.js";
import { KeptFile } from "../storage/keptFile.js";
import type { UsageLimits } from "./usageLimits.js";
import type {
	ConversationHandle,
	RestartOptions,
} from "../agent/conversation/handle.js";
import { expandHome } from "../../model/homePath.js";
import { STATE_FILES } from "../storage/recordFiles.js";
import type { childEnvironment } from "./loginEnvironment.js";
import type { runtimeById } from "../runtime/registry.js";
import type { AppModel } from "../../model/appModel.js";
import type { UsageReadout } from "./usageReadout.js";
import type { SecretDesk } from "../secrets/secretDesk.js";
import { ASIDES_NAME, ASK_IT_AGAIN } from "../../model/aside.js";

/** Why a side question had no key to be asked with, and `who` mends it. */
function asideKeyUnread(why: string, who: string): string {
	return `このエージェントは今 API で動いていますが、${ASIDES_NAME}に渡す API キーを読めませんでした: ${withoutStop(why)}。${who}設定の「${CLAUDE.keys.api_keys.row.label}」を確かめてから、${ASK_IT_AGAIN}`;
}

export interface AgentBillingPorts {
	/** The settings as they are when asked. */
	readonly config: () => Config;
	readonly notices: Notices;
	/** The folder of the state file, where what each Agent is on is kept beside it. */
	readonly stateFolder: string;
	/** Which Agents' records are kept, by id (`keptIds`). */
	readonly agentIds: () => KeptIds;
	/** An Agent's name as its row says it, for a notice. */
	readonly agentDisplayName: AppModel["agentCalled"];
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
		"current" | "read" | "exhausted" | "creditExhausted"
	>;
	/** A side question of an Agent's was answered beside its CLI: what that used, and whether the API key paid. */
	readonly asideUsed: (
		agentId: AgentId,
		used: Omit<UsedTokens, "at">,
		api: boolean,
	) => void;
	/** What each CLI's plan has left, as last read. */
	readonly usageLimits: Pick<UsageLimits, "wire" | "of">;
	/** The readout is to be drawn again. */
	readonly usageLimitsChanged: UsageReadout["changed"];
	readonly secretResolver: () => Pick<SecretResolver, "resolve">;
	/** A key was wanted and none is registered at `ref`: said, with the way to register it. */
	readonly secretMissing: SecretDesk["missing"];
	readonly launchEnvironment: typeof childEnvironment;
	/** The machine an Agent runs on, where its key is placed for each start. */
	readonly machineRuntime: typeof runtimeById;
	/** What an Agent runs on changed: its row says it. */
	readonly changed: () => void;
}

/** What each Claude Agent runs on, an account or an API key, and its moves between them. */
export class AgentBilling {
	readonly #ports: AgentBillingPorts;
	/** Their order, and whose subscription each is on (`claudeFunding.ts`). */
	readonly #funding: ClaudeFunding;
	/** Which backend each Claude Agent is on (`claudeBilling.ts`). */
	readonly apiFallback: ClaudeBilling;
	/** Which Claude account each Agent is on (`claudeAccounts.ts`). */
	readonly claudeAccounts: ClaudeAccounts;
	/** The API keys of `[claude] api_keys` (`apiKeyPool.ts`). */
	readonly apiKeys: ApiKeyPool;
	readonly #apiBilling: AgentRecords<ApiBillingRecord>;
	readonly #accountRecords: AgentRecords<AccountRecord>;
	/** The Agent's CLI again on its session, on what it is given now. */
	readonly #restartAgent = async (
		agentId: AgentId,
		options?: RestartOptions,
	) => {
		await (await this.#ports.conversation(agentId)).restart(options);
	};

	/** One notice for the person, per switch. */
	readonly #switchNotice = (text: string) =>
		this.#ports.notices.report(noticeAbout("api_billing_switched", text));

	/** The API refused a request for want of credit: whether another key is left. With none it is out for every Agent. */
	readonly #creditRefused = (agentId: AgentId, key: string | undefined) => {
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
		const periods = new KeptFile<readonly ApiPeriod[]>(
			join(this.#ports.stateFolder, STATE_FILES.apiPeriods),
			API_PERIODS,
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
		this.#funding = new ClaudeFunding({
			accounts: this.claudeAccounts,
			configDirOf: (id) => {
				const profile = launchProfile(this.#ports.config(), id);
				return profile === undefined ? undefined : this.#configDirOf(profile);
			},
			readoutConfigDir: () => this.#readoutConfigDir(),
			readout: () => this.#ports.usageLimits.of("claude"),
			weeklyPercent: () =>
				this.#ports.config().claude.api_switch_weekly_percent,
			billing: {
				settings: () => {
					const { claude } = this.#ports.config();
					return {
						...claude,
						enabled: claude.api_switch,
						source: this.apiKeys.source(),
					};
				},
				keyState: (source) => this.#ports.keyProbe.state(source),
				records: apiBilling.records,
				periods,
				restart: this.#restartAgent,
				// The hard monthly limit on DevHub's tracked spend: 0, reached, or
				// no credit left, no API.
				apiAllowance: () => this.#apiAllowance(),
				creditRefused: this.#creditRefused,
				now: () => Date.now(),
				log: (line) => console.log(`[devhub] ${line}`),
				notice: this.#switchNotice,
				unregistered: (ref) => {
					this.#ports.secretMissing(ref);
				},
				unread: (text) => {
					this.#ports.notices.report(
						noticeAbout("api_billing_switched", text, {
							retry: this.#retryKey,
						}),
					);
				},
				changed: () => this.#ports.changed(),
			},
		});
		this.apiFallback = this.#funding.billing;
	}

	/** The account a Claude Agent of this Mac runs on now (`AgentWiringOptions.claudeAccount`). */
	claudeAccount(agent: AgentOnProfile): string | undefined {
		return this.claudeAccounts.managesHere(agent.profile)
			? this.claudeAccounts.accountOf(agent)
			: undefined;
	}

	/** The variables of the account it is on now (`AgentWiringOptions.claudeAccountEnv`). */
	claudeAccountEnv(
		agent: AgentOnProfile,
	): Readonly<Record<string, string>> | undefined {
		return this.claudeAccounts.currentEnv({
			...agent,
			machine: THIS_MACHINE,
		});
	}

	/** What its CLI starts with: the account it is on (`AgentWiringOptions.claudeLaunchEnv`). */
	claudeLaunchEnv(
		agent: AgentOnProfile,
		session: SessionId | undefined,
	): Readonly<Record<string, string>> | undefined {
		return this.claudeAccounts.launchEnv(
			{
				...agent,
				machine: THIS_MACHINE,
				name: this.#ports.agentDisplayName(agent.agentId),
			},
			session,
		);
	}

	/** Whether a new Agent starts on the API key (`AgentWiringOptions.startsOnApi`). */
	startsOnApi(agent: AgentOnProfile): boolean {
		return this.#funding.startsOnApi(agent);
	}

	/** The API key of an Agent on it now, placed on its machine for each start of its CLI (`AgentWiringOptions.claudeBackend`). */
	async claudeBackend(at: AgentOnMachine): Promise<ApiKeyStart | undefined> {
		// What is known of each key, and the month's spend, are waited for: at
		// DevHub's start they are nothing yet.
		if (this.apiFallback.mayBeGivenKey(at.agentId))
			await Promise.all([this.#keysKnown(), this.#ports.apiSpend.read()]);
		if (!this.apiFallback.givesKey(at.agentId)) return undefined;
		const key = this.apiKeys.source();
		// Resolved now and handed over in a file the start reads and deletes
		// (`apiKeyStart.ts`): one that cannot be resolved starts the CLI on
		// the subscription, and the probe is told what it came to.
		try {
			if (key === undefined) throw new Error("no key of the pool is left");
			const start = await this.#handedOver(at, key, at.agentId);
			this.apiFallback.keyGiven(at.agentId, key.uri);
			return start;
		} catch (error: unknown) {
			if (key !== undefined) this.#keyNotRead(key, error);
			this.apiFallback.keyNotGiven(at.agentId);
			console.log(
				`[devhub] [claude-billing] ${at.agentId} starts on the subscription: ${failureText(error)}`,
			);
			return undefined;
		}
	}

	/** The Agent's CLI has started as its last start was put together (`AgentWiringOptions.claudeStarted`). */
	claudeStarted(agentId: AgentId): void {
		this.apiFallback.cliStarted(agentId);
	}

	/** Why what the Agent runs on may not be asked for more now (`AgentWiringOptions.claudeMayWrite`). */
	mayWrite(agentId: AgentId, runs: Runs): string | undefined {
		return this.apiFallback.mayWrite(agentId, runs);
	}

	/** `key` in a file on `machine` for one start of a CLI, under `slot`. Rejects when it cannot be read or placed. */
	async #handedOver(
		at: AgentOnMachine,
		key: SecretRef,
		slot: string,
	): Promise<ApiKeyStart> {
		const value = await this.#ports
			.secretResolver()
			.resolve(key, `${this.#ports.agentDisplayName(at.agentId)} の API キー`);
		return {
			keyFile: await placeSecret(
				this.#ports.machineRuntime(at.machine),
				`${slot}.${API_KEY_VARIABLE}`,
				value,
			),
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
	async claudeBeside(agent: AccountStart): Promise<BesideAgent> {
		const env = accountsHere("claude", agent.machine)
			? this.claudeAccountEnv(agent)
			: undefined;
		if (!this.apiFallback.onApi(agent.agentId))
			return {
				env,
				apiKey: undefined,
				ended: async ({ used }) => {
					if (used !== undefined)
						this.#ports.asideUsed(agent.agentId, used, false);
				},
			};
		await this.#ports.apiSpend.read();
		const allowance = this.#apiAllowance();
		if (!allowance.allowed) {
			const { blocked, why } = allowance;
			const later = (limit: string) =>
				why === "unread" || why === "unreadable"
					? `少ししてから、${ASK_IT_AGAIN}`
					: `${
							why === "reached" ? limit : ""
						}エージェントの番が終わってサブスクリプションに戻ってから、${ASK_IT_AGAIN}`;
			const next = `このエージェントは今 API で動いているので、${ASIDES_NAME}にも答えません。`;
			const raised = `設定の「${CLAUDE.keys.api_monthly_limit_usd.row.label}」を上げるか、`;
			throw new Refusal(
				`${blocked.message}。${next}${later(`マスターが${raised}`)}`,
				`${blocked.shown}。${next}${later(raised)}`,
			);
		}
		await this.#keysKnown();
		const key = this.apiKeys.source();
		const unread = (why: Reason) => {
			const { message, shown } = reasonIn(
				why,
				(said) => asideKeyUnread(said, "マスターが"),
				(said) => asideKeyUnread(said, ""),
			);
			return new Refusal(message, shown);
		};
		if (key === undefined) throw unread(bothRead("使えるキーがありません"));
		let apiKey: ApiKeyStart;
		try {
			apiKey = await this.#handedOver(agent, key, `${agent.agentId}-aside`);
		} catch (error: unknown) {
			this.#keyNotRead(key, error);
			const cause = causeOf(error);
			throw unread({
				message: failureText(cause),
				shown: unreadReason(cause, "the key of a side question"),
			});
		}
		return {
			env,
			apiKey,
			ended: async ({ used, creditRefused }) => {
				// Read and deleted by its start; one that never started leaves it.
				await dropSecrets(this.#ports.machineRuntime(agent.machine), [
					apiKey.keyFile,
				]);
				// Known of the key as from a turn it stops, but nothing of the
				// Agent moves: its own turn, if one runs, has not been refused.
				if (creditRefused) this.#creditRefused(agent.agentId, key.uri);
				if (used === undefined) {
					if (creditRefused) return;
					console.log(
						`[devhub] [claude-billing] a side question of ${agent.agentId} ended on the API without saying what it used: not counted`,
					);
					return;
				}
				this.#ports.asideUsed(agent.agentId, used, true);
			},
		};
	}

	/** What a read of `key` that failed came to, told to what is known of it. */
	#keyNotRead(key: SecretRef, error: unknown): void {
		// The source's own reason is what the person reads: the rest of the
		// refusal says whose key it is and whom an Agent asks.
		this.#ports.keyProbe.learned(
			key,
			error instanceof SecretMissing
				? "missing"
				: unreadKey(failureText(causeOf(error))),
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
		const unread = (key: SecretRef): string | undefined => {
			const state = keyProbe.state(key);
			return typeof state === "object" ? state.unread : undefined;
		};
		let refused: string | undefined;
		for (const key of this.#ports.config().claude.api_keys.map(secretRef)) {
			if (unread(key) === undefined) continue;
			try {
				await this.#ports.secretResolver().resolve(key, CLAUDE_KEY);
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
			this.#ports.notices.sayFailure(`${CLAUDE_KEY}の読み込み`, {
				retry: this.#retryKey,
			}),
		);

	/** The key an Agent stopped at the 5-hour limit waited for is registered: it goes on with it. */
	async continueOnApi(agentId: AgentId): Promise<void> {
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
		this.#funding.observe(round);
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
			const profile = settingsProfile(this.#ports.config(), id);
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
			claudeConfigDir(profile.env, this.#ports.launchEnvironment(), home),
			home,
		);
	}

	/** The account the usage readout is of: that of the profile its reader reads (`readProfile`). */
	#readoutConfigDir(): string | undefined {
		const profile = readProfile("claude", this.#ports.config().agent_profiles);
		return profile === undefined ? undefined : this.#configDirOf(profile);
	}

	/**
	 * A Claude Agent of this Mac reported windows: they are its account's.
	 * Answers whether that is the account the usage readout is of.
	 */
	reported(agent: AgentOnProfile, windows: readonly UsageWindow[]): boolean {
		return this.#funding.reported(agent, windows);
	}
}

/** What a key was not read for: what the refusal of it was made from, where there is that. */
function causeOf(error: unknown): unknown {
	return error instanceof SecretRefused ? (error.cause ?? error) : error;
}
