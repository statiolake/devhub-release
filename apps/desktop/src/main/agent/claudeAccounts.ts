/**
 * Several Claude subscriptions, used one after another (`[claude] accounts`,
 * `docs/multi-account.md`).
 *
 * Each account is an agent profile of kind `claude` with its own
 * `CLAUDE_CONFIG_DIR`: its own sign-in, its own windows, its own copy of the
 * sessions. A GUI Agent on this Mac runs on one account at a time. When that
 * account is **out** — a window read at its switch point, or a turn of an
 * Agent on it stopped at the limit — the Agent goes on on the first account
 * of the list that is not, **between turns**:
 *
 * - its session file (and the folder beside it with its subagents and tool
 *   results) is copied into the next account's `projects/`, the old copy kept;
 * - its host's CLI is restarted with that account's `CLAUDE_CONFIG_DIR`, on
 *   the same session (`--resume`), as the API switch already restarts it;
 * - after a limit stop it is told to go on (`resume_after_limit_message`).
 *
 * A running turn is never moved. Once moved, an Agent stays on its account
 * until that one is out too: going back early would only throw away the
 * prompt cache. Only when **every** account is out does the existing
 * `[claude] api_switch` (`claudeBilling.ts`) take over, then the wait for the
 * reset.
 *
 * An Agent whose own profile is not in the list is not touched, and neither
 * is an Agent on another machine (its accounts' config dirs are there, not
 * here).
 */

import type { AgentStatus } from "../../model/domain.js";
import {
	RecordRefused,
	type AgentRecordStore,
	type AgentRecordsKind,
} from "./conversation/agentRecords.js";
import {
	windowsAtSwitch,
	windowsBelowSwitch,
	type BillingWindow,
	RECOVERY_MARGIN_MS,
} from "./claudeBilling.js";

/** The account an Agent was moved to, kept across a restart of DevHub (`claude-accounts.json`). */
export interface AccountRecord {
	/** The profile id of the account it runs on now. */
	readonly account: string;
	/** When it was moved there, epoch ms. */
	readonly since: number;
}

export const ACCOUNT_RECORDS: AgentRecordsKind<AccountRecord> = {
	key: "account",
	lost: "別のアカウントにいる Claude エージェントが分からなくなったため、どれも空きのある最初のアカウントで始めます",
	decode: (value, agentId) => {
		const record = value as Partial<Record<keyof AccountRecord, unknown>>;
		if (
			typeof value !== "object" ||
			value === null ||
			typeof record.account !== "string" ||
			typeof record.since !== "number"
		)
			throw new RecordRefused(
				`the Claude account of ${agentId} is not a profile and a time`,
			);
		return { account: record.account, since: record.since };
	},
};

/** One listed account, as main resolves its profile. */
export interface ClaudeAccount {
	/** The profile id. */
	readonly id: string;
	/** Its name, for a notice. */
	readonly name: string;
	/** Its `CLAUDE_CONFIG_DIR`, absolute, on this Mac. */
	readonly configDir: string;
}

/** One Claude GUI Agent, read by a round. */
export interface AccountAgent {
	readonly agentId: string;
	readonly name: string;
	readonly status: AgentStatus;
	/** `local` for this Mac. */
	readonly machine: string;
	/** The profile it was started with. */
	readonly profile: string;
	readonly limitStop: { readonly resetsAt: number | undefined } | undefined;
}

/** Why an account is out, and until when. */
interface Out {
	/** The reset that brings it back; undefined: the next reading says. */
	readonly until: number | undefined;
	/** When it was found out, for `windowsBelowSwitch`. */
	readonly since: number;
	readonly why: string;
}

/** The files a session is, in a config dir (the session's `.jsonl`, and its folder beside it). */
export interface SessionFiles {
	/** The newest copy of `session` in `configDir`'s `projects/`: its project folder's name, and its time. */
	find(
		configDir: string,
		session: string,
	): { readonly project: string; readonly modified: number } | undefined;
	/** Copy `session` of `project` from one config dir to the other, replacing what is there. */
	copy(from: string, to: string, project: string, session: string): void;
}

export interface ClaudeAccountsOptions {
	/** `[claude] accounts`, resolved, in their order; empty: off. */
	readonly accounts: () => readonly ClaudeAccount[];
	/** `[claude] api_switch_weekly_percent`. */
	readonly weeklyPercent: () => number;
	readonly records: AgentRecordStore<AccountRecord>;
	readonly files: SessionFiles;
	/** Restart the Agent's host on its session; the CLI starts with `launchEnv`'s answer. */
	readonly restart: (agentId: string) => Promise<void>;
	/** Tell the Agent to go on, after a limit stop. */
	readonly goOn: (agentId: string) => Promise<void>;
	readonly now: () => number;
	readonly log: (line: string) => void;
	/** One notice for the person, per switch. */
	readonly notice: (text: string) => void;
	/** The account an Agent is on changed: the rows redraw. */
	readonly changed: () => void;
}

export class ClaudeAccounts {
	readonly #options: ClaudeAccountsOptions;
	readonly #out = new Map<string, Out>();
	/** The latest windows each account's reader read, with when. */
	readonly #windows = new Map<string, readonly BillingWindow[]>();
	/** Agents being moved now: one move at a time each. */
	readonly #switching = new Set<string>();

	constructor(options: ClaudeAccountsOptions) {
		this.#options = options;
	}

	/** Whether the list is on: two accounts or more. */
	get enabled(): boolean {
		return this.#options.accounts().length >= 2;
	}

	/** An account's reader read `windows` (its own `get_usage`). */
	reading(account: string, windows: readonly BillingWindow[]): void {
		const now = this.#options.now();
		const seen = windows.map((window) => ({ ...window, seenAt: now }));
		this.#windows.set(account, seen);
		const full = windowsAtSwitch(seen, this.#options.weeklyPercent(), now);
		if (full.length > 0) {
			const until = Math.max(...full.map((one) => one.resetsAt));
			const which = full.some((one) => one.which === "weekly")
				? "週間枠"
				: "5 時間枠";
			this.#markOut(account, until, `${which}の上限に達しました`);
			return;
		}
		const out = this.#out.get(account);
		if (
			out !== undefined &&
			windowsBelowSwitch(seen, this.#options.weeklyPercent(), out.since)
		)
			this.#back(account, "使用量が再び上限を下回りました");
	}

	#markOut(account: string, until: number | undefined, why: string): void {
		const was = this.#out.get(account);
		if (was !== undefined && was.until === until) return;
		this.#out.set(account, {
			until,
			since: was?.since ?? this.#options.now(),
			why,
		});
		const reset =
			until === undefined ? "" : ` until ${new Date(until).toISOString()}`;
		this.#options.log(`[accounts] ${account} is out: ${why}${reset}`);
	}

	#back(account: string, why: string): void {
		if (!this.#out.delete(account)) return;
		this.#options.log(`[accounts] ${account} is back: ${why}`);
	}

	/** Whether `account` is out now; a reset that has passed brings it back. */
	isOut(account: string): boolean {
		const out = this.#out.get(account);
		if (out === undefined) return false;
		if (
			out.until !== undefined &&
			this.#options.now() >= out.until + RECOVERY_MARGIN_MS
		) {
			this.#back(account, "リセット時刻を過ぎました");
			return false;
		}
		return true;
	}

	/** Every listed account is out: the API key or the wait is what is left. */
	allOut(): boolean {
		const accounts = this.#options.accounts();
		return accounts.length > 0 && accounts.every((one) => this.isOut(one.id));
	}

	/** The earliest reset among the accounts that are out, when known. */
	earliestReset(): number | undefined {
		const resets = [...this.#out.values()].flatMap((out) =>
			out.until === undefined ? [] : [out.until],
		);
		return resets.length === 0 ? undefined : Math.min(...resets);
	}

	/** Whether this Agent is one the accounts move: on this Mac, started on a listed profile. */
	manages(agent: Pick<AccountAgent, "machine" | "profile">): boolean {
		return (
			this.enabled &&
			agent.machine === "local" &&
			this.#options.accounts().some((one) => one.id === agent.profile)
		);
	}

	/**
	 * The Agent runs from a profile chosen for it now (a switch of profile):
	 * the account it was moved to before is forgotten, so it starts on that
	 * profile's own account (`launchEnv` moves it on only if that one is out).
	 */
	forget(agentId: string): void {
		if (this.#options.records.get(agentId) === undefined) return;
		this.#options.records.set(agentId, undefined);
		this.#options.changed();
	}

	/** The account an Agent runs on now: the one it was moved to, else its own profile. */
	accountOf(agentId: string, profile: string): string {
		const record = this.#options.records.get(agentId);
		const listed = this.#options.accounts();
		if (record !== undefined && listed.some((one) => one.id === record.account))
			return record.account;
		return profile;
	}

	/** The account's name, when the Agent is on one other than its own profile (for its row). */
	movedTo(agentId: string, profile: string): string | undefined {
		if (!this.enabled) return undefined;
		const account = this.accountOf(agentId, profile);
		if (account === profile) return undefined;
		return this.#options.accounts().find((one) => one.id === account)?.name;
	}

	/** The first listed account that is not out, `current` first if it is not. */
	#pick(current: string): ClaudeAccount | undefined {
		const accounts = this.#options.accounts();
		const own = accounts.find((one) => one.id === current);
		if (own !== undefined && !this.isOut(own.id)) return own;
		return accounts.find((one) => !this.isOut(one.id));
	}

	/**
	 * What the CLI of a managed Agent starts with, at each start of its host
	 * (launch, restart, rewind, wake): the account's `CLAUDE_CONFIG_DIR`, with
	 * the session copied there first when the newest copy is elsewhere. A new
	 * Agent, or one whose account is out, starts on the first account with
	 * room; with none, it stays where it is (the API switch's turn).
	 * Undefined: not managed, its profile's own environment as always.
	 */
	launchEnv(
		agent: Pick<AccountAgent, "agentId" | "machine" | "profile" | "name">,
		session: string | undefined,
	): Readonly<Record<string, string>> | undefined {
		if (!this.manages(agent)) return undefined;
		const options = this.#options;
		const current = this.accountOf(agent.agentId, agent.profile);
		const target =
			this.#pick(current) ??
			options.accounts().find((one) => one.id === current);
		if (target === undefined) return undefined;
		if (session !== undefined) this.#bring(session, target);
		if (
			target.id !== current ||
			options.records.get(agent.agentId) === undefined
		) {
			if (target.id === agent.profile)
				options.records.set(agent.agentId, undefined);
			else
				options.records.set(agent.agentId, {
					account: target.id,
					since: options.now(),
				});
			if (target.id !== current) {
				const from = options.accounts().find((one) => one.id === current);
				const why = this.#out.get(current)?.why;
				const until = this.#out.get(current)?.until;
				const reset =
					until === undefined
						? ""
						: `（${new Date(until).toLocaleTimeString()} にリセット）`;
				options.log(
					`[accounts] ${agent.agentId} (${agent.name}) moved from ${current} to ${target.id}${why === undefined ? "" : `: ${current} ${why}`}`,
				);
				options.notice(
					`${agent.name} は Claude アカウント「${target.name}」で続行します: 「${from?.name ?? current}」は${why ?? "上限に達しました"}${reset}。`,
				);
				options.changed();
			}
		}
		return { CLAUDE_CONFIG_DIR: target.configDir };
	}

	/**
	 * What a bare profile's one-shot run (`orchestrator/oneShot.ts`) of
	 * `profile` starts with: the `CLAUDE_CONFIG_DIR` of the profile's own
	 * account while it has room, else of the first that has. Nothing is
	 * recorded: a one-shot run is no Agent, and the next starts afresh.
	 * Undefined: not a listed profile, its own environment as always.
	 */
	oneShotEnv(profile: string): Readonly<Record<string, string>> | undefined {
		if (!this.manages({ machine: "local", profile })) return undefined;
		const target =
			this.#pick(profile) ??
			this.#options.accounts().find((one) => one.id === profile);
		return target === undefined
			? undefined
			: { CLAUDE_CONFIG_DIR: target.configDir };
	}

	/** Copy the session into `target` when its newest copy is in another account. */
	#bring(session: string, target: ClaudeAccount): void {
		const { files } = this.#options;
		let newest:
			| {
					readonly account: ClaudeAccount;
					readonly project: string;
					readonly modified: number;
			  }
			| undefined;
		for (const account of this.#options.accounts()) {
			const found = files.find(account.configDir, session);
			if (
				found !== undefined &&
				(newest === undefined || found.modified > newest.modified)
			)
				newest = { account, ...found };
		}
		if (newest === undefined || newest.account.id === target.id) return;
		const there = files.find(target.configDir, session);
		if (there !== undefined && there.modified >= newest.modified) return;
		files.copy(
			newest.account.configDir,
			target.configDir,
			newest.project,
			session,
		);
		this.#options.log(
			`[accounts] session ${session} copied from ${newest.account.id} to ${target.id}`,
		);
	}

	/**
	 * One managed Agent, read by a round. A stop at the limit puts its account
	 * out; an idle or stopped Agent whose account is out is moved, when another
	 * has room. Answers whether the API switch should look at it: only when
	 * this did nothing for it and every account is out (or it is not managed).
	 */
	observe(agent: AccountAgent): boolean {
		if (!this.manages(agent)) return true;
		const now = this.#options.now();
		const account = this.accountOf(agent.agentId, agent.profile);
		const stop = agent.limitStop;
		const standing =
			stop !== undefined &&
			(stop.resetsAt === undefined || now < stop.resetsAt + RECOVERY_MARGIN_MS);
		if (standing)
			this.#markOut(account, stop.resetsAt, "使用量の上限で停止しました");
		if (this.#switching.has(agent.agentId)) return false;
		if (!this.isOut(account)) return false;
		if (this.#pick(account) === undefined) return true;
		if (agent.status !== "idle" && !standing) return false;
		this.#move(agent, standing);
		return false;
	}

	#move(agent: AccountAgent, stopped: boolean): void {
		const options = this.#options;
		this.#switching.add(agent.agentId);
		void (async () => {
			try {
				await options.restart(agent.agentId);
				if (stopped) await options.goOn(agent.agentId);
			} catch (error: unknown) {
				options.log(
					`[accounts] ${agent.agentId} (${agent.name}) could not be moved: ${error instanceof Error ? error.message : String(error)}`,
				);
			} finally {
				this.#switching.delete(agent.agentId);
			}
		})();
	}
}
