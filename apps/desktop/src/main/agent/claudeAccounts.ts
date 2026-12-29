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
 * - its conversation is told that a limit it stopped at is not that
 *   account's, and goes on from the stop (`RestartOptions.limitLifted`).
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

import { agentTurnDone } from "../../model/agentStatus.js";
import { limitStopOf } from "../../model/agentReading.js";
import { agentIdWritten } from "../../model/ids.js";
import { isRecord } from "../../model/record.js";
import type { AgentId, SessionId, AgentProfileId } from "../../model/ids.js";
import { type MachineId, THIS_MACHINE } from "../../model/machineId.js";
import type { Agent } from "../../model/agent.js";
import { inClaudeConfigDir } from "./conversation/claude/sessionFiles.js";
import type { RestartOptions } from "./conversation/handle.js";
import { limitOver } from "../../model/conversationReadings.js";
import { resetsWords } from "../../model/clockTime.js";
import { failureText } from "../../model/failure.js";
import {
	planWindowName,
	type PlanWindow,
	type SeenUsageWindow,
	supersedes,
	type UsageWindow,
} from "../../model/usage.js";
import {
	RecordRefused,
	type AgentRecordStore,
	type AgentRecordsKind,
} from "./conversation/agentRecords.js";
import {
	accountsHere,
	type RanOut,
	windowsAtSwitch,
	windowsBelowSwitch,
	type ClaudeRound,
	untilWords,
} from "./claudeBilling.js";

/** The account an Agent was moved to, kept across a restart of DevHub (`claude-accounts.json`). */
export interface AccountRecord {
	/** The profile id of the account it runs on now. */
	readonly account: string;
	/** When it was moved there, epoch ms. */
	readonly since: number;
}

export const ACCOUNT_RECORDS: AgentRecordsKind<AccountRecord> = {
	id: agentIdWritten,
	key: "account",
	called: "エージェントのアカウントの記録",
	lost: "別のアカウントにいる Claude エージェントが分からなくなったため、どれも空きのある最初のアカウントで始めます",
	decode: (value, agentId) => {
		const record = value as Partial<Record<keyof AccountRecord, unknown>>;
		if (
			!isRecord(value) ||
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

/** The start of a Claude Agent's CLI, as far as its account goes. */
export interface AccountStart {
	readonly agentId: AgentId;
	readonly machine: MachineId;
	/** The profile it is started from. */
	readonly profile: AgentProfileId;
}

/** Why an account is out, and until when. */
interface Out {
	/** The reset that brings it back; undefined: the next reading says. */
	readonly until: number | undefined;
	/** The window it ran out of. */
	readonly which: PlanWindow;
	/** When it was found out, for `windowsBelowSwitch`. */
	readonly since: number;
	readonly reason: string;
}

/** Which window an account whose `full` ones these are is out of: the week over the 5-hour. */
function worst(full: readonly RanOut[]): PlanWindow {
	return full.some((one) => one.which === "weekly") ? "weekly" : "five-hour";
}

/** What Claude's sessions are read with (`conversation/claude/sessions.ts`): `ClaudeAccounts`. */
export type SessionFolders = Pick<ClaudeAccounts, "holding" | "sharedBy">;

/** The files a session is, in a config dir (the session's `.jsonl`, and its folder beside it). */
export interface SessionFiles {
	/** The project folders of `configDir`'s `projects/` that have `session`. */
	projects(configDir: string, session: SessionId): readonly string[];
	/** When the copy of `session` in `project` there last changed; undefined: none. */
	modified(
		configDir: string,
		project: string,
		session: SessionId,
	): number | undefined;
	/** Copy `session` of `project` from one config dir to the other, replacing what is there. */
	copy(from: string, to: string, project: string, session: SessionId): void;
}

export interface ClaudeAccountsOptions {
	/** `[claude] accounts`, resolved, in their order; empty: off. */
	readonly accounts: () => readonly ClaudeAccount[];
	/** `[claude] api_switch_weekly_percent`. */
	readonly weeklyPercent: () => number;
	readonly records: AgentRecordStore<AccountRecord>;
	readonly files: SessionFiles;
	/** Restart the Agent's host on its session; the CLI starts with `launchEnv`'s answer. */
	readonly restart: (
		agentId: AgentId,
		options: RestartOptions,
	) => Promise<void>;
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
	readonly #windows = new Map<string, readonly SeenUsageWindow[]>();
	/** Agents being moved now: one move at a time each. */
	readonly #switching = new Set<AgentId>();

	constructor(options: ClaudeAccountsOptions) {
		this.#options = options;
	}

	/** Whether the list is on: two accounts or more. */
	get enabled(): boolean {
		return this.#options.accounts().length >= 2;
	}

	/** An account's reader read `windows` (its own `get_usage`). */
	reading(account: string, windows: readonly UsageWindow[]): void {
		const now = this.#options.now();
		this.#read(
			account,
			windows.map((window) => ({ ...window, seenAt: now })),
		);
	}

	/**
	 * An Agent on `account` reported `windows`, some of the account's: each
	 * takes the place of an earlier reading of it, and the others stand. It may
	 * put the account out, never bring it back: a CLI says old windows again,
	 * and a journal read back is of then, so none is `seenAt` a time
	 * (`windowsBelowSwitch`); the reader's next reading is.
	 */
	reported(account: string, windows: readonly UsageWindow[]): void {
		const held = new Map<string, SeenUsageWindow>(
			(this.#windows.get(account) ?? []).map((one) => [one.window, one]),
		);
		for (const window of windows) {
			const current = held.get(window.window);
			if (current === undefined || supersedes(window, current))
				held.set(window.window, window);
		}
		this.#read(account, [...held.values()]);
	}

	#read(account: string, seen: readonly SeenUsageWindow[]): void {
		const now = this.#options.now();
		this.#windows.set(account, seen);
		const full = windowsAtSwitch(seen, this.#options.weeklyPercent(), now);
		if (full.length > 0) {
			const until = Math.max(...full.map((one) => one.resetsAt));
			const which = worst(full);
			this.#markOut(account, {
				until,
				which,
				reason: `${planWindowName(which)}の上限に達しました`,
			});
			return;
		}
		const out = this.#out.get(account);
		if (
			out !== undefined &&
			windowsBelowSwitch(seen, this.#options.weeklyPercent(), out.since)
		)
			this.#back(account, "使用量が再び上限を下回りました");
	}

	#markOut(account: string, out: Omit<Out, "since">): void {
		const { until, which, reason } = out;
		const was = this.#out.get(account);
		if (was !== undefined && was.until === until && was.which === which) return;
		this.#out.set(account, {
			...out,
			since: was?.since ?? this.#options.now(),
		});
		this.#options.log(
			`[accounts] ${account} is out: ${reason}${untilWords(until)}`,
		);
	}

	#back(account: string, why: string): void {
		if (!this.#out.delete(account)) return;
		this.#options.log(`[accounts] ${account} is back: ${why}`);
	}

	/** Whether `account` is out now; a reset that has passed brings it back. */
	isOut(account: string): boolean {
		const out = this.#out.get(account);
		if (out === undefined) return false;
		if (limitOver(out.until, this.#options.now())) {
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

	/**
	 * With every listed account out, the first reset that brings one back, and
	 * the window it is of: what the API key is asked about
	 * (`ClaudeBilling.noteExhausted`). Undefined: one has room, or none said
	 * when.
	 */
	firstBack(): RanOut | undefined {
		if (!this.allOut()) return undefined;
		const backs = this.#options.accounts().flatMap(({ id }) => {
			const out = this.#out.get(id);
			return out?.until === undefined
				? []
				: [{ resetsAt: out.until, which: out.which }];
		});
		return backs.sort((a, b) => a.resetsAt - b.resetsAt)[0];
	}

	/** Whether a listed account was read with room after `since`: none is known to have any before it is read. */
	roomSince(since: number): boolean {
		return this.#options
			.accounts()
			.some(
				({ id }) =>
					!this.isOut(id) &&
					windowsBelowSwitch(
						this.#windows.get(id) ?? [],
						this.#options.weeklyPercent(),
						since,
					),
			);
	}

	/** Whether this Agent is one the accounts move: on this Mac, started on a listed profile. */
	manages(start: Omit<AccountStart, "agentId">): boolean {
		return (
			this.enabled &&
			accountsHere("claude", start.machine) &&
			this.#options.accounts().some((one) => one.id === start.profile)
		);
	}

	/** `manages`, for what runs on this Mac alone. */
	managesHere(profile: AgentProfileId): boolean {
		return this.manages({ machine: THIS_MACHINE, profile });
	}

	/**
	 * The Agent runs from a profile chosen for it now (a switch of profile):
	 * the account it was moved to before is forgotten, so it starts on that
	 * profile's own account (`launchEnv` moves it on only if that one is out).
	 */
	forget(agentId: AgentId): void {
		if (this.#options.records.get(agentId) === undefined) return;
		this.#options.records.set(agentId, undefined);
		this.#options.changed();
	}

	/** The account an Agent runs on now: the one it was moved to, else its own profile. */
	accountOf(agentId: AgentId, profile: AgentProfileId): string {
		const record = this.#options.records.get(agentId);
		const listed = this.#options.accounts();
		if (record !== undefined && listed.some((one) => one.id === record.account))
			return record.account;
		return profile;
	}

	/** The account's name, when the Agent is on one other than its own profile (for its row). */
	movedTo(agentId: AgentId, profile: AgentProfileId): string | undefined {
		if (!this.enabled) return undefined;
		const account = this.accountOf(agentId, profile);
		if (account === profile) return undefined;
		return this.#account(account)?.name;
	}

	/** The first listed account that is not out, `current` first if it is not. */
	#pick(current: string): ClaudeAccount | undefined {
		const own = this.#account(current);
		if (own !== undefined && !this.isOut(own.id)) return own;
		return this.#options.accounts().find((one) => !this.isOut(one.id));
	}

	/** The listed account of `id`. */
	#account(id: string): ClaudeAccount | undefined {
		return this.#options.accounts().find((one) => one.id === id);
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
		agent: AccountStart & { readonly name: string },
		session: SessionId | undefined,
	): Readonly<Record<string, string>> | undefined {
		if (!this.manages(agent)) return undefined;
		const options = this.#options;
		const current = this.accountOf(agent.agentId, agent.profile);
		const target = this.#pick(current) ?? this.#account(current);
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
				const from = this.#account(current);
				const why = this.#out.get(current)?.reason;
				const until = this.#out.get(current)?.until;
				const reset =
					until === undefined ? "" : `（${resetsWords(until, options.now())}）`;
				options.log(
					`[accounts] ${agent.agentId} (${agent.name}) moved from ${current} to ${target.id}${why === undefined ? "" : `: ${current} ${why}`}`,
				);
				options.notice(
					`${agent.name} は Claude アカウント「${target.name}」で続行します: 「${from?.name ?? current}」は${why ?? "上限に達しました"}${reset}。`,
				);
				options.changed();
			}
		}
		return inClaudeConfigDir(target.configDir);
	}

	/**
	 * What a terminal for a managed Agent's CLI starts with
	 * (`shell/agentCliTerminal.ts`): the `CLAUDE_CONFIG_DIR` of the account
	 * the Agent is on now. Nothing moves. Undefined: not managed, its
	 * profile's own environment as always.
	 */
	currentEnv(
		agent: AccountStart,
	): Readonly<Record<string, string>> | undefined {
		if (!this.manages(agent)) return undefined;
		const current = this.accountOf(agent.agentId, agent.profile);
		const account = this.#account(current);
		return account === undefined
			? undefined
			: inClaudeConfigDir(account.configDir);
	}

	/**
	 * What a bare profile's one-shot run (`orchestrator/oneShot.ts`) of
	 * `profile` starts with: the `CLAUDE_CONFIG_DIR` of the profile's own
	 * account while it has room, else of the first that has. Nothing is
	 * recorded: a one-shot run is no Agent, and the next starts afresh.
	 * Undefined: not a listed profile, its own environment as always.
	 */
	oneShotEnv(
		profile: AgentProfileId,
	): Readonly<Record<string, string>> | undefined {
		if (!this.managesHere(profile)) return undefined;
		const target = this.#pick(profile) ?? this.#account(profile);
		return target === undefined
			? undefined
			: inClaudeConfigDir(target.configDir);
	}

	/**
	 * The accounts whose folders the sessions of `profile`'s Agents are in:
	 * every listed one, for each may have run on any of them. None: not
	 * managed, its sessions are in the profile's own folder.
	 */
	sharedBy(start: Omit<AccountStart, "agentId">): readonly ClaudeAccount[] {
		return this.manages(start) ? this.#options.accounts() : [];
	}

	/**
	 * Which listed account has `session` of project folder `project` as its
	 * last turn left it, of an open Agent, a closed one or none: the one with
	 * the newest copy. A start brings that copy to the account it starts on
	 * (`#bring`), so what is read here is what the CLI goes on from. The files
	 * alone say it: nothing is kept of an Agent that is gone. Undefined: no
	 * listed account has it.
	 */
	holding(session: SessionId, project: string): ClaudeAccount | undefined {
		let newest:
			| { readonly account: ClaudeAccount; readonly modified: number }
			| undefined;
		for (const account of this.#options.accounts()) {
			const modified = this.#options.files.modified(
				account.configDir,
				project,
				session,
			);
			if (
				modified !== undefined &&
				(newest === undefined || modified > newest.modified)
			)
				newest = { account, modified };
		}
		return newest?.account;
	}

	/**
	 * Copy the session into `target` from the account that holds it. In each
	 * project folder that has it: one carried to another folder
	 * (`carryClaudeSession`) is there too, and the CLI looks in its own only.
	 */
	#bring(session: SessionId, target: ClaudeAccount): void {
		const { files, accounts, log } = this.#options;
		const projects = new Set(
			accounts().flatMap((one) => files.projects(one.configDir, session)),
		);
		for (const project of projects) {
			const from = this.holding(session, project);
			if (from === undefined || from.id === target.id) continue;
			if (
				files.modified(target.configDir, project, session) ===
				files.modified(from.configDir, project, session)
			)
				continue;
			files.copy(from.configDir, target.configDir, project, session);
			log(
				`[accounts] session ${session} copied from ${from.id} to ${target.id}`,
			);
		}
	}

	/**
	 * One managed Agent, read by a round. A stop at the limit puts its account
	 * out; an idle or stopped Agent whose account is out is moved, when another
	 * has room. Answers whether the API switch should look at it: only when
	 * this did nothing for it and every account is out (or it is not managed).
	 */
	observe({ agent, machine, status, stopped, unasked }: ClaudeRound): boolean {
		const profile = agent.profile.id;
		if (!this.manages({ machine, profile })) return true;
		const account = this.accountOf(agent.id, profile);
		const stop = limitStopOf({ lastTurn: { stopped } });
		const standing = stop !== undefined && !stop.over;
		if (standing)
			this.#markOut(account, {
				until: stop.resetsAt,
				// A stop does not say its window: the week where that is read full.
				which: worst(
					windowsAtSwitch(
						this.#windows.get(account) ?? [],
						this.#options.weeklyPercent(),
						this.#options.now(),
					),
				),
				reason: "使用量の上限で停止しました",
			});
		if (unasked) return true;
		if (this.#switching.has(agent.id)) return false;
		if (!this.isOut(account)) return false;
		if (this.#pick(account) === undefined) return true;
		if (!agentTurnDone(status) && !standing) return false;
		this.#move(agent);
		return false;
	}

	#move(agent: Agent): void {
		const options = this.#options;
		this.#switching.add(agent.id);
		void (async () => {
			try {
				await options.restart(agent.id, { limitLifted: true });
			} catch (error: unknown) {
				options.log(
					`[accounts] ${agent.id} (${agent.name}) could not be moved: ${failureText(error)}`,
				);
			} finally {
				this.#switching.delete(agent.id);
			}
		})();
	}
}
